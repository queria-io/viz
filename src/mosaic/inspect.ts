/** Coordinates in CSS pixels from the inspected element's top left. Index is in SVG text DOM order. */
export type LabelBox = {
  index: number;
  text: string;
  group: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type LabelIssue =
  | { kind: "overlap"; a: LabelBox; b: LabelBox; width: number; height: number }
  | { kind: "overflow"; label: LabelBox; left: number; right: number; top: number; bottom: number };

export type LabelReport = {
  width: number;
  height: number;
  checked: number;
  issues: LabelIssue[];
  truncated: boolean;
};

const TOLERANCE = 1;
const LIMIT = 100;

function hidden(node: Element): boolean {
  for (let el: Element | null = node; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.opacity === "0") return true;
  }
  return getComputedStyle(node).visibility !== "visible";
}

/**
 * Check a mounted plot or SVG after layout. Axis-aligned boxes are a warning, not a pixel test.
 * The root is the intended frame. Nested SVG viewports may clip labels before that frame does.
 */
export function inspectLabels(root: HTMLElement | SVGSVGElement): LabelReport {
  const frame = root.getBoundingClientRect();
  if (!root.isConnected || !frame.width || !frame.height || hidden(root)) {
    throw new Error("Label inspection needs a visible element in a browser with layout");
  }
  const issues: LabelIssue[] = [];
  const report = { width: frame.width, height: frame.height, checked: 0, issues, truncated: false };
  const labels: LabelBox[] = [];
  const nodes = root.querySelectorAll<SVGTextElement>("svg text");
  const frames = new Map<SVGSVGElement, DOMRect>();
  for (const [index, node] of nodes.entries()) {
    const text = node.textContent ?? "";
    if (!text.trim() || node.closest("defs, clipPath, mask, symbol, marker") || hidden(node)) continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const label = {
      index, text, group: node.closest("[aria-label]")?.getAttribute("aria-label") ?? null,
      x: rect.left - frame.left, y: rect.top - frame.top, width: rect.width, height: rect.height,
    };
    labels.push(label);
    report.checked++;
    let { left, right, top, bottom } = frame;
    for (let svg = node.ownerSVGElement; svg && svg !== root; svg = svg.ownerSVGElement) {
      if (getComputedStyle(svg).overflow === "visible") continue;
      const box = frames.get(svg) ?? svg.getBoundingClientRect();
      frames.set(svg, box);
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    const excess = {
      left: Math.max(0, left - rect.left), right: Math.max(0, rect.right - right),
      top: Math.max(0, top - rect.top), bottom: Math.max(0, rect.bottom - bottom),
    };
    if (Math.max(...Object.values(excess)) > TOLERANCE) {
      if (issues.length === LIMIT) return { ...report, truncated: true };
      issues.push({ kind: "overflow", label, ...excess });
    }
  }
  // Stop at the next row rather than comparing every pair in a long table.
  labels.sort((a, b) => a.y - b.y);
  for (const [i, a] of labels.entries()) {
    for (let j = i + 1; j < labels.length; j++) {
      const b = labels[j];
      if (b.y >= a.y + a.height - TOLERANCE) break;
      const height = Math.min(a.y + a.height, b.y + b.height) - b.y;
      const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      if (height <= TOLERANCE || width <= TOLERANCE) continue;
      if (issues.length === LIMIT) return { ...report, truncated: true };
      issues.push({ kind: "overlap", a, b, width, height });
    }
  }
  return report;
}
