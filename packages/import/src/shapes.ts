// Inline Shapes from JSON samples (ADR 0013: inline by default). Single values
// use core's inferShape; this adds what an importer needs across many samples:
// every array item is read, and Shapes of the same thing seen twice are merged.
import { inferShape, type ChildEntry, type Shape } from "@wasms/core";

const MAX_ITEMS = 50;

/** The Shape of a JSON value, with array items merged rather than taken from the first one. */
export function shapeOfValue(value: unknown): Shape {
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map(shapeOfValue);
    return { kind: "json-array", items: { shape: items.length ? items.reduce(mergeShapes) : { kind: "opaque" } } };
  }
  if (value && typeof value === "object") {
    return { kind: "json-object", properties: Object.entries(value as Record<string, unknown>).map(([key, v]) => ({ key, shape: shapeOfValue(v) })) };
  }
  return inferShape(value);
}

const NUMERIC = new Set(["integer", "number"]);

/**
 * One Shape that covers both: members missing from one side become optional,
 * members that are null on one side become nullable, integer and number make
 * number, and different string formats make a plain string. Kinds that do not
 * combine make an opaque Shape, which the linter reports for a person to fix.
 */
export function mergeShapes(a: Shape, b: Shape): Shape {
  if (a.kind === "null" && b.kind !== "null") return b;
  if (b.kind === "null" && a.kind !== "null") return a;
  if (a.kind !== b.kind) {
    if (NUMERIC.has(a.kind) && NUMERIC.has(b.kind)) return { kind: "number" };
    const stringy = new Set(["string", "datetime", "uuid", "integer"]);
    if (stringy.has(a.kind) && stringy.has(b.kind) && (a.kind === "string" || b.kind === "string")) return { kind: "string" };
    if (a.kind === "opaque") return b;
    if (b.kind === "opaque") return a;
    return { kind: "opaque" };
  }
  if (a.kind === "json-object") return { ...a, properties: mergeMembers(a.properties ?? [], b.properties ?? []) };
  if (a.kind === "json-array") {
    const x = a.items?.shape;
    const y = b.items?.shape;
    return { ...a, items: { shape: x && y ? mergeShapes(x, y) : (x ?? y ?? { kind: "opaque" }) } };
  }
  if (a.kind === "xml-element") {
    const members = (key: "attributes" | "children") => (a[key] || b[key] ? { [key]: mergeMembers(a[key] ?? [], b[key] ?? []) } : {});
    const [x, y] = [a.textContent?.shape, b.textContent?.shape];
    return { ...a, ...members("attributes"), ...members("children"), ...(x || y ? { textContent: { shape: x && y ? mergeShapes(x, y) : (x ?? y)! } } : {}) };
  }
  if (a.kind === "string" && a.format !== b.format) {
    const { format: _f, ...rest } = a;
    return rest;
  }
  return a;
}

function mergeMembers(a: ChildEntry[], b: ChildEntry[]): ChildEntry[] {
  const out: ChildEntry[] = [];
  const keys = [...new Set([...a.map((e) => e.key), ...b.map((e) => e.key)])];
  for (const key of keys) {
    const x = a.find((e) => e.key === key);
    const y = b.find((e) => e.key === key);
    const nullable = x?.shape?.kind === "null" || y?.shape?.kind === "null" || x?.presence === "nullable" || y?.presence === "nullable";
    const shape = x?.shape && y?.shape ? mergeShapes(x.shape, y.shape) : (x?.shape ?? y?.shape);
    const entry: ChildEntry = { ...(x ?? y)!, ...(shape ? { shape } : {}) };
    if (x?.repeatable || y?.repeatable) entry.repeatable = true;
    if (!x || !y || x.presence === "optional" || y.presence === "optional") entry.presence = "optional";
    else if (nullable && shape?.kind !== "null") entry.presence = "nullable";
    out.push(entry);
  }
  return out;
}
