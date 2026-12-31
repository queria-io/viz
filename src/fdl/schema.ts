const primitives = new Map(Object.entries({
  string: "VARCHAR", int: "INTEGER", long: "BIGINT", boolean: "BOOLEAN", float: "FLOAT",
  double: "DOUBLE", date: "DATE", timestamp: "TIMESTAMP", timestamptz: "TIMESTAMPTZ",
}));

export function icebergType(type: string): string {
  const decimal = /^decimal\((\d+),\s*(\d+)\)$/i.exec(type);
  if (decimal) {
    const p = Number(decimal[1]), s = Number(decimal[2]);
    if (p >= 1 && p <= 38 && s <= p) return `DECIMAL(${p},${s})`;
  }
  const sql = primitives.get(type);
  if (!sql) throw new TypeError("Unsupported Iceberg type: " + type);
  return sql;
}
