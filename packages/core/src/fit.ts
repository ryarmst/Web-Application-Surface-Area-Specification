// Whether a value could be one a Shape describes. It checks what the Shape states
// about a single value (Kind, limits, pattern, outer encoding) and stays silent
// about the rest, so an answer means "this is wrong", never "this is right".
import type { Graph } from "./graph.js";
import type { JsonValue, Shape } from "./types.js";

const ENCODED: Record<string, RegExp> = {
  base64: /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
  base64url: /^[A-Za-z0-9_-]*={0,2}$/,
  hex: /^(?:[0-9A-Fa-f]{2})*$/,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Why a value, as it is written on the wire, does not fit; undefined when nothing speaks against it. */
export function shapeMismatch(shape: Shape, value: JsonValue): string | undefined {
  if (value === null) return undefined;
  const structured = typeof value === "object";
  const encoding = shape.encodings?.[0];
  if (encoding) {
    const name = typeof encoding === "string" ? encoding : encoding.encoding;
    const unpadded = typeof encoding === "object" && encoding.settings?.padding === false;
    if (structured || !Object.hasOwn(ENCODED, name) || unpadded) return undefined;
    // The other limits describe the decoded value.
    return ENCODED[name]!.test(String(value)) ? undefined : `it is not ${name}`;
  }
  const s = shape as unknown as { pattern?: string; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; values?: Array<{ value: JsonValue }> };
  if (structured) return ["string", "integer", "number", "boolean", "uuid", "enum"].includes(shape.kind) ? `it is not a single ${shape.kind}` : undefined;
  // In a path, query or form a number is text, so what is compared is the text.
  const text = String(value);
  switch (shape.kind) {
    case "string": {
      const length = [...text].length;
      if (s.minLength !== undefined && length < s.minLength) return `it is shorter than ${s.minLength} characters`;
      if (s.maxLength !== undefined && length > s.maxLength) return `it is longer than ${s.maxLength} characters`;
      if (s.pattern !== undefined) {
        try {
          if (!new RegExp(s.pattern).test(text)) return `it does not match ${s.pattern}`;
        } catch {
          return undefined;
        }
      }
      return undefined;
    }
    case "uuid":
      return UUID.test(text) ? undefined : "it is not a UUID";
    case "integer":
    case "number": {
      if (!NUMBER.test(text) || (shape.kind === "integer" && !Number.isInteger(Number(text)))) return `it is not ${shape.kind === "integer" ? "an integer" : "a number"}`;
      if (s.minimum !== undefined && Number(text) < s.minimum) return `it is below ${s.minimum}`;
      if (s.maximum !== undefined && Number(text) > s.maximum) return `it is above ${s.maximum}`;
      return undefined;
    }
    case "boolean":
      return /^(?:true|false)$/.test(text) ? undefined : "it is not true or false";
    case "enum":
      return !s.values || s.values.some((v) => String(v.value) === text) ? undefined : `it is not one of ${s.values.map((v) => String(v.value)).join(", ")}`;
    default:
      return undefined;
  }
}

/** Every part of a value that does not fit, by JSON Pointer ("" for the value itself). Members the Shape does not name are not reported. */
export function shapeMismatches(graph: Graph, shape: Shape, value: JsonValue, path = "", depth = 0): Array<{ path: string; shape: Shape; reason: string }> {
  const reason = shapeMismatch(shape, value);
  if (reason) return [{ path, shape, reason }];
  if (depth > 6 || shape.encodings?.length || value === null || typeof value !== "object") return [];
  const s = shape as unknown as { properties?: Array<{ key: string; shapeRef?: string; shape?: Shape }>; items?: { shapeRef?: string; shape?: Shape } };
  const inner = (entry: { shapeRef?: string; shape?: Shape }, v: JsonValue, key: string) => {
    const child = entry.shape ?? (entry.shapeRef ? (graph.get(entry.shapeRef) as Shape | undefined) : undefined);
    return child ? shapeMismatches(graph, child, v, `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1) : [];
  };
  if (shape.kind === "json-array" && Array.isArray(value)) return s.items ? value.flatMap((v, n) => inner(s.items!, v, String(n))) : [];
  if (shape.kind === "json-object" && !Array.isArray(value)) return (s.properties ?? []).flatMap((p) => (Object.hasOwn(value, p.key) ? inner(p, value[p.key]!, p.key) : []));
  return [];
}
