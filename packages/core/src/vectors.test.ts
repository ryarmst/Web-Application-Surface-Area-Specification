// Runs the shared, language-neutral test vectors in test-vectors/.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeValue } from "./computed.js";
import { CriterionError, evaluateCriterion } from "./criteria.js";
import { canonicalEntry, hashEntry, hashText, isStaticContentType, truncateUtf8 } from "./evidence.js";
import { renderTemplate, type ExpressionScope } from "./expressions.js";
import { loadFolder } from "./node.js";
import { canonicalJson, interactionSignature } from "./signature.js";
import type { ComputedValue, Criterion, HarEntry, Interaction } from "./types.js";

const load = (name: string) => JSON.parse(readFileSync(join(__dirname, "../../../test-vectors", name), "utf8"));

describe("test-vectors/canonical-json.json", () => {
  for (const v of load("canonical-json.json").vectors) {
    it(v.name, async () => {
      const canonical = canonicalJson(JSON.parse(v.input));
      expect(canonical).toBe(v.canonical);
      expect(await hashText(canonical)).toBe(v.sha256);
    });
  }
});

describe("test-vectors/evidence.json", () => {
  const file = load("evidence.json");
  for (const v of file.hash) {
    it(v.name, async () => {
      if (v.canonical) expect(canonicalEntry(v.entry as HarEntry)).toBe(v.canonical);
      expect(await hashEntry(v.entry as HarEntry)).toBe(v.hash);
    });
  }
  for (const v of file.truncation) {
    it(v.name, async () => {
      expect(truncateUtf8(v.text, v.maxBytes)).toBe(v.result);
      if (v.originalHash) expect(await hashText(v.text)).toBe(v.originalHash);
      if (v.originalSize) expect(new TextEncoder().encode(v.text).length).toBe(v.originalSize);
    });
  }
  it("static content types", () => {
    for (const t of file.staticContentTypes.static) expect(isStaticContentType(t), t).toBe(true);
    for (const t of file.staticContentTypes.notStatic) expect(isStaticContentType(t), t).toBe(false);
  });
});

describe("test-vectors/expressions.json", () => {
  const file = load("expressions.json");
  for (const v of file.vectors) {
    it(v.name, () => {
      if (v.error) {
        expect(() => renderTemplate(v.template, file.scope)).toThrow();
        return;
      }
      const r = renderTemplate(v.template, file.scope);
      expect(r.unresolved.map((e) => e.source)).toEqual(v.unresolved ?? []);
      if ("value" in v) expect(r.value).toEqual(v.value);
    });
  }
});

describe("test-vectors/computed-functions.json", () => {
  const file = load("computed-functions.json");
  const bytes: number[] = file.randomBytes;
  for (const v of file.vectors) {
    it(v.name, async () => {
      let next = 0;
      const randomBytes = (n: number) => Uint8Array.from({ length: n }, () => bytes[next++ % bytes.length]!);
      const r = await computeValue(v.computed as ComputedValue, file.scope as ExpressionScope, { now: () => new Date(file.now), randomBytes });
      if (v.error) return expect(r.error).toBeTruthy();
      expect(r.error).toBeUndefined();
      expect(r.unresolved.map((e) => e.source)).toEqual(v.unresolved ?? []);
      if ("value" in v) expect(r.value).toEqual(v.value);
    });
  }
});

describe("test-vectors/criteria.json", () => {
  const file = load("criteria.json");
  for (const v of file.vectors) {
    it(v.name, () => {
      if (v.error) {
        expect(() => evaluateCriterion(v.criterion as Criterion, file.scope)).toThrow(CriterionError);
        return;
      }
      expect(evaluateCriterion(v.criterion as Criterion, file.scope).matched).toBe(v.matched);
    });
  }
});

describe("test-vectors/signatures.json", () => {
  const file = load("signatures.json");
  for (const v of file.vectors) {
    it(v.name, () => {
      expect(interactionSignature(v as Pick<Interaction, "protocol" | "representation">)).toBe(v.signature);
    });
  }
  for (const [name, expected] of Object.entries(file.examples as Record<string, Record<string, string>>)) {
    it(`examples/${name}: every Interaction keeps its signature`, async () => {
      const { graph } = await loadFolder(join(__dirname, "../../../examples", name));
      expect(Object.fromEntries(graph.interactions.map((i) => [i.id, interactionSignature(i)]))).toEqual(expected);
    });
  }
});
