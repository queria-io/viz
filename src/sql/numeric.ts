import type { ExprNode, SqlPrimitive, UserDefinedFunction } from "squirreling";

// Preserve the decimal digits while crossing the engine's numeric boundary.
// A successful round trip also preserves order for comparisons and joins.
function fixed(value: unknown, scale: number): bigint {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match || (!match[2] && !match[3])) throw Error("Invalid DECIMAL value");
  const shift = scale + Number(match[4] ?? 0) - (match[3]?.length ?? 0);
  if (Math.abs(shift) > 76) throw RangeError("Unsupported DECIMAL scale");
  const n = BigInt(match[1] + match[2] + (match[3] ?? ""));
  if (shift >= 0) return n * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  if (n % divisor !== 0n) throw RangeError("Inexact DECIMAL value");
  return n / divisor;
}

function numberOf(n: bigint, scale: number): number {
  if (n <= -(10n ** 38n) || n >= 10n ** 38n) throw RangeError("DECIMAL overflow");
  if (scale > 38) throw RangeError("Unsupported DECIMAL scale");
  const value = Number(n + "e-" + scale);
  if (fixed(value, scale) !== n) throw RangeError("Inexact DECIMAL value");
  return value;
}

export function decimalNumber(value: unknown, type: string) {
  const scale = scaleOf(type);
  return numberOf(fixed(value, scale), scale);
}

function scaleOf(type: unknown) {
  const scale = Number(/^DECIMAL\(\d+,\s*(\d+)\)$/i.exec(String(type))?.[1] ?? 0);
  if (scale > 38) throw RangeError("Unsupported DECIMAL scale");
  return scale;
}

function rounded(value: SqlPrimitive, scale: number, digits: number) {
  if (!Number.isInteger(digits) || Math.abs(digits) > 38) throw RangeError("Unsupported DECIMAL rounding");
  if (digits >= scale) return value;
  const n = fixed(value, scale);
  const divisor = 10n ** BigInt(scale - digits);
  const adjusted = (n + (n < 0n ? -1n : 1n) * (divisor / 2n)) / divisor;
  return numberOf(digits < 0 ? adjusted * 10n ** BigInt(-digits) : adjusted, Math.max(0, digits));
}
export const decimalType = (type?: string) => type?.startsWith("DECIMAL");

// Floating-point ties go to even. Decimal and string ties go away from zero.
function integer(value: SqlPrimitive, target: SqlPrimitive, source: SqlPrimitive, optional: SqlPrimitive) {
  if (value == null) return null;
  try {
    const big = target === "BIGINT";
    let n: bigint;
    if (typeof value === "bigint" || typeof value === "boolean") n = BigInt(value);
    else if (typeof value === "string") {
      const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(value.trim());
      if (!m || (!m[2] && !m[3])) throw Error("Invalid integer cast");
      n = (m[1] === "-" ? -1n : 1n) * (BigInt(m[2]) + (Number(m[3]?.[0]) >= 5 ? 1n : 0n));
    } else {
      if (typeof value !== "number") throw Error("Invalid integer cast");
      const abs = Math.abs(source === "FLOAT" ? Math.fround(value) : value);
      const floor = Math.floor(abs);
      const even = source === "DOUBLE" || source === "FLOAT";
      const rounded = abs - floor === 0.5 && even && floor % 2 === 0 ? floor : Math.round(abs);
      n = BigInt(value < 0 ? -rounded : rounded);
    }
    if (BigInt.asIntN(big ? 64 : 32, n) !== n) throw RangeError("Integer overflow");
    return big ? n : Number(n);
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}

export const numericFunctions: Record<string, UserDefinedFunction> = {
  __viz_integer: { arguments: { min: 4, max: 4 }, apply: integer },
  __viz_concat: { arguments: { min: 1 }, apply: (...values) => values.join("") },
  __viz_decimal_text: {
    arguments: { min: 2, max: 2 },
    apply(value, type) {
      if (value == null) return null;
      const scale = scaleOf(type);
      const n = fixed(value, scale);
      if (!scale) return String(n);
      const digits = String(n < 0n ? -n : n).padStart(scale + 1, "0");
      return (n < 0n ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
    },
  },
  __viz_round: {
    arguments: { min: 3, max: 3 },
    apply(value, type, digits) {
      return value == null || digits == null ? null : rounded(value, scaleOf(type), Number(digits));
    },
  },
  __viz_fixed: {
    arguments: { min: 5, max: 5 },
    apply(a, b, left, right, op) {
      if (a == null || b == null) return null;
      const x = scaleOf(left),
        y = scaleOf(right),
        s = Math.max(x, y);
      if (op === "*") return numberOf(fixed(a, x) * fixed(b, y), x + y);
      const m = fixed(a, s),
        n = fixed(b, s);
      switch (op) {
        case "=": return m === n;
        case "!=": case "<>": return m !== n;
        case "<": return m < n;
        case "<=": return m <= n;
        case ">": return m > n;
        case ">=": return m >= n;
      }
      if (op === "%" && !n) return null;
      return numberOf(op === "+" ? m + n : op === "-" ? m - n : m % n, s);
    },
  },
  __viz_sum: {
    arguments: { min: 3, max: 3 },
    apply(values, type, result) {
      if (!Array.isArray(values)) return null;
      const scale = scaleOf(type);
      let total = 0n,
        count = 0;
      for (const value of values)
        if (value != null) {
          total += fixed(value, scale);
          count++;
        }
      if (!count) return null;
      // DuckDB WASM scales the count for grouped AVG, but converts the sum
      // to DOUBLE first for global AVG. The last bit can differ (0.7 / 3).
      if (result === "groupedAvg") return Number(total) / Number(BigInt(count) * 10n ** BigInt(scale));
      if (result === "avg") return Number(total + "e-" + scale) / count;
      if (result === "double") return Number(total + "e-" + scale);
      return numberOf(total, scale);
    },
  },
};

export function numericExpression(e: ExprNode, types: (string | undefined)[], floating: boolean, grouped: boolean) {
  const literal = (value: SqlPrimitive): ExprNode => ({
    type: "literal",
    value,
    positionStart: e.positionStart,
    positionEnd: e.positionEnd,
  });
  const call = (funcName: string, ...args: ExprNode[]): ExprNode => ({
    type: "function",
    funcName,
    args,
    positionStart: e.positionStart,
    positionEnd: e.positionEnd,
  });
  if (e.type === "cast" && ["INT", "INTEGER", "BIGINT"].includes(e.toType)) {
    return call("__viz_integer", e.expr, literal(e.toType), literal(types[0] ?? null), literal(!!e.tryCast));
  }
  const asText = (arg: ExprNode, index: number) => {
    const type = types[index];
    return type && decimalType(type) ? call("__viz_decimal_text", arg, literal(type)) : arg;
  };
  if (e.type === "function" && e.funcName.toUpperCase() === "CONCAT") return call("__viz_concat", ...e.args.map(asText));
  if (!types.some(decimalType)) return;
  if (e.type === "cast" && ["VARCHAR", "STRING", "TEXT"].includes(e.toType)) return asText(e.expr, 0);
  if (e.type === "binary") {
    // Leave NULL propagation to the original operator.
    if (e.op === "||") return { ...e, left: asText(e.left, 0), right: asText(e.right, 1) };
    if (types.includes("VARCHAR")) throw Error("Unsupported DECIMAL coercion");
    if (types.includes("DOUBLE") || types.includes("FLOAT")) return;
    if (["+", "-", "*", "%", "=", "!=", "<>", "<", "<=", ">", ">="].includes(e.op))
      return call("__viz_fixed", e.left, e.right, literal(types[0] ?? null), literal(types[1] ?? null), literal(e.op));
  }
  if (e.type === "function") {
    if (e.funcName.toUpperCase() === "ROUND" && decimalType(types[0]))
      return call("__viz_round", e.args[0], literal(types[0]!), e.args[1] ?? literal(0));
    const fn = e.funcName.toUpperCase();
    if (fn === "SUM" || fn === "AVG") {
      const result = fn === "AVG" ? (grouped ? "groupedAvg" : "avg") : floating ? "double" : "decimal";
      return call("__viz_sum", { ...e, funcName: "LIST" }, literal(types[0] ?? null), literal(result));
    }
  }
}
