import { describe, expect, it } from "vitest";
import { TYPED_FIXTURES } from "./types.fixtures.js";
import { validateDocument, validateExchange } from "./validate.js";

describe("hand-written types match the schemas", () => {
  for (const [name, doc] of Object.entries(TYPED_FIXTURES)) {
    it(`${name} fixture is schema-valid`, () => {
      const result = name === "exchange" ? validateExchange(doc) : validateDocument(doc);
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
    });
  }
});
