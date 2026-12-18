// A Mosaic figure is a tree of flex rows and columns. Each plot, continuous legend and swatch has its
// own SVG. Swatch labels are HTML text, so copy those as SVG text too (foreignObject cannot go to canvas).
import { esc } from "../render/escape.js";

type Part = { width: number; height: number; draw: (x: number, y: number) => string };

const graphic = (svg: SVGSVGElement, width: number, height: number): Part => ({
  width, height,
  draw(x, y) {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("x", String(x));
    clone.setAttribute("y", String(y));
    clone.setAttribute("width", String(width));
    clone.setAttribute("height", String(height));
    // Plot's responsive stylesheet is relative to the page. Use the size measured for this image.
    Object.assign(clone.style, { width: width + "px", height: height + "px", maxWidth: "none" });
    return clone.outerHTML;
  },
});

const label = (text: string, size: number, width: number, height: number, fit = false): Part => ({
  width, height,
  draw: (x, y) => `<text x="${x}" y="${y + height / 2}" dominant-baseline="central" font-size="${size}" fill="currentColor"${fit && width ? ` textLength="${width}" lengthAdjust="spacingAndGlyphs"` : ""}>${esc(text)}</text>`,
});

const swatch = (svg: SVGSVGElement) => svg.parentElement?.matches("[class$='-swatch']") ? svg.parentElement : null;

// Browsers have already laid out the plots, including legends placed over an empty corner.
function measured(svgs: SVGSVGElement[]): Part {
  const items = svgs.flatMap((svg) => {
    const { left, top, width, height } = svg.getBoundingClientRect();
    const parts = [{ left, top, part: graphic(svg, width, height) }];
    const span = swatch(svg);
    if (span) {
      const size = parseFloat(getComputedStyle(span).fontSize) || 14;
      const range = svg.ownerDocument.createRange();
      const addLine = () => {
        const box = range.getBoundingClientRect();
        parts.push({ left: box.left, top: box.top, part: label(range.toString(), size, box.width, box.height, true) });
      };
      range.selectNodeContents(span);
      range.setStartAfter(svg);
      const text = svg.nextSibling;
      if (range.getClientRects().length <= 1 || text?.nodeType !== 3) {
        addLine();
      } else {
        // Plot places a text node after the icon. Preserve the browser's line breaks.
        let start = 0, offset = 0, top: number | undefined;
        for (const char of text.textContent ?? "") {
          range.setStart(text, offset);
          range.setEnd(text, offset + char.length);
          const y = range.getBoundingClientRect().top;
          if (top !== undefined && y !== top) {
            range.setStart(text, start);
            range.setEnd(text, offset);
            addLine();
            start = offset;
          }
          top = y;
          offset += char.length;
        }
        range.setStart(text, start);
        range.setEnd(text, offset);
        addLine();
      }
    }
    return parts;
  });
  const x0 = Math.min(...items.map((i) => i.left));
  const y0 = Math.min(...items.map((i) => i.top));
  return {
    width: Math.ceil(Math.max(...items.map((i) => i.left + i.part.width)) - x0),
    height: Math.ceil(Math.max(...items.map((i) => i.top + i.part.height)) - y0),
    draw: (x, y) => items.map(({ left, top, part }) => part.draw(x + (left - x0), y + (top - y0))).join(""),
  };
}

// A DOM without layout (jsdom) gives every element a zero rectangle. Use the SVG dimensions
// and Mosaic's flex direction. Stack swatches above their plot so text never hides marks.
function stack(parts: Part[], row: boolean, gap: number, center = false): Part {
  const main = row ? "width" : "height";
  const cross = row ? "height" : "width";
  const length = parts.reduce((n, p) => n + p[main], 0) + Math.max(0, parts.length - 1) * gap;
  const breadth = Math.max(0, ...parts.map((p) => p[cross]));
  return {
    width: row ? length : breadth,
    height: row ? breadth : length,
    draw(x, y) {
      let offset = 0;
      return parts.map((p) => {
        const content = p.draw(x + (row ? offset : 0), y + (row ? (center ? (breadth - p.height) / 2 : 0) : offset));
        offset += p[main] + gap;
        return content;
      }).join("");
    },
  };
}

function unmeasured(el: HTMLElement | SVGSVGElement): Part {
  if (el.localName === "svg") {
    const svg = el as SVGSVGElement;
    const icon = graphic(svg, Number(svg.getAttribute("width")), Number(svg.getAttribute("height")));
    const span = swatch(svg);
    if (!span) return icon;
    const text = span.textContent ?? "";
    const size = parseFloat(span.parentElement?.style.fontSize ?? "") || 14;
    return stack([icon, label(text, size, [...text].length * size, size + 6)], true, 6, true);
  }
  const children = [...el.children] as (HTMLElement | SVGSVGElement)[];
  children.sort((a, b) => Number(a.style.order) - Number(b.style.order));
  const parts = children.map(unmeasured).filter((p) => p.width && p.height);
  return stack(parts, el.style.flexDirection === "row", parseFloat(el.style.gap) || 0);
}

export function plotImage(el: HTMLElement): Part {
  const svgs = [...el.querySelectorAll("svg")].filter((s) => !s.parentElement?.closest("svg"));
  if (!svgs.length) throw new Error("The spec drew no plot");
  return svgs[0].getBoundingClientRect().width ? measured(svgs) : unmeasured(el);
}
