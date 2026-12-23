import { describe, expect, it } from "vitest";
import { Graph, shapeMismatch, shapeMismatches, type JsonValue, type Shape } from "./index.js";

const shape = (kind: string, rest: Record<string, unknown> = {}) => ({ kind, ...rest }) as unknown as Shape;

describe("shapeMismatch", () => {
  const cases: Array<[string, Shape, JsonValue, string | undefined]> = [
    ["a plain number for a base64 id", shape("string", { encodings: ["base64"] }), "5", "it is not base64"],
    ["base64", shape("string", { encodings: ["base64"] }), "Qm9vazo1", undefined],
    ["base64 without its padding, which the Shape allows", shape("string", { encodings: [{ encoding: "base64", settings: { padding: false } }] }), "Qm9vazox0", undefined],
    ["a pattern that is about the decoded value", shape("string", { encodings: ["hex"], pattern: "^Book:" }), "ff", undefined],
    ["an encoding that cannot be told from text", shape("string", { encodings: ["url-encode"], pattern: "^a$" }), "b", undefined],
    ["a pattern", shape("string", { pattern: "^ACC-[0-9]+$" }), "1001", "it does not match ^ACC-[0-9]+$"],
    ["a pattern JavaScript cannot read", shape("string", { pattern: "(?<" }), "x", undefined],
    ["a short string", shape("string", { minLength: 8 }), "abc", "it is shorter than 8 characters"],
    ["characters, not UTF-16 units", shape("string", { maxLength: 1 }), "😀", undefined],
    ["a UUID", shape("uuid"), "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f", undefined],
    ["not a UUID", shape("uuid"), 7, "it is not a UUID"],
    ["an integer as text", shape("integer"), "44", undefined],
    ["a fraction for an integer", shape("integer"), "4.5", "it is not an integer"],
    ["a number out of range", shape("number", { maximum: 10 }), 11, "it is above 10"],
    ["a word for a number", shape("number"), "ten", "it is not a number"],
    ["a boolean", shape("boolean"), "yes", "it is not true or false"],
    ["a value outside an enum", shape("enum", { values: [{ value: "a" }, { value: 1 }] }), "2", "it is not one of a, 1"],
    ["an enum value as text", shape("enum", { values: [{ value: "a" }, { value: 1 }] }), "1", undefined],
    ["an object for a string", shape("string"), { a: 1 }, "it is not a single string"],
    ["null", shape("string", { minLength: 1 }), null, undefined],
    ["a Kind with nothing to check", shape("opaque"), "x", undefined],
  ];
  for (const [name, s, value, reason] of cases) it(name, () => expect(shapeMismatch(s, value)).toBe(reason));
});

it("finds the parts of a value that do not fit", () => {
  const item = shape("json-object", { properties: [{ key: "sku", shape: shape("string", { pattern: "^SKU-" }) }, { key: "a/b", shape: shape("integer") }] });
  const list = shape("json-array", { items: { shape: item } });
  expect(shapeMismatches(new Graph([]), list, [{ sku: "SKU-1", "a/b": 1, other: "x" }, { sku: "1", "a/b": "x" }]).map((m) => `${m.path}: ${m.reason}`)).toEqual([
    "/1/sku: it does not match ^SKU-",
    "/1/a~1b: it is not an integer",
  ]);
});
