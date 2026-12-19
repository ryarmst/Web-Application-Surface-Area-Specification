/**
 * Keys whose values are recorded data, not model structure. Walks of the model
 * never look inside them, so an id-like string or an `expression` key in a
 * literal payload is left alone. `x-` extension keys are skipped as well.
 */
export const MODEL_DATA_KEYS: ReadonlySet<string> = new Set(["literal", "examples", "attributes", "extensions"]);

/** True when a key holds recorded data or an extension rather than model structure. */
export function isDataKey(key: string | undefined): boolean {
  return key !== undefined && (MODEL_DATA_KEYS.has(key) || key.startsWith("x-"));
}

/** Visit every value of a document's model structure, depth first, with its path. */
export function walkModel(value: unknown, path: string[], visit: (value: unknown, path: string[]) => void): void {
  if (isDataKey(path.at(-1))) return;
  visit(value, path);
  if (Array.isArray(value)) value.forEach((v, i) => walkModel(v, [...path, String(i)], visit));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walkModel(v, [...path, k], visit);
}

/** JSON Pointer (RFC 6901) for a path. */
export function pointer(path: string[]): string {
  return path.length ? "/" + path.map((p) => p.replace(/~/g, "~0").replace(/\//g, "~1")).join("/") : "";
}
