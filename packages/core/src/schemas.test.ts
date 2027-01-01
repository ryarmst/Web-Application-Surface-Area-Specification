import { describe, expect, it } from "vitest";
import { compileAllSchemas, validateAgainst } from "./validate.js";
import { registries } from "./generated/registries.js";

describe("schema set", () => {
  it("compiles every schema", () => {
    expect(compileAllSchemas().length).toBeGreaterThan(70);
  });

  it("validates every registry file", () => {
    for (const [name, reg] of Object.entries(registries)) {
      const schema = name === "object-types" || name === "protocols" ? `registry/${name}.json` : "registry/vocabulary.json";
      const result = validateAgainst(schema, reg);
      expect(result.errors, name).toEqual([]);
    }
  });
});
