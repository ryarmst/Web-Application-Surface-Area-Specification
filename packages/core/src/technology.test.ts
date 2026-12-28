import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { Graph } from "./graph.js";
import { lintGraph } from "./lint.js";
import { loadFolder } from "./node.js";
import { technologyUse, technologiesOf } from "./technology.js";
import type { Interaction, Technology } from "./types.js";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
let graph: Graph;
let base: Technology;
let order: Interaction;
beforeAll(async () => {
  graph = (await loadFolder(join(root, "examples/simple-spa"))).graph;
  base = graph.technologies.find((t) => t.product === "body-parser")!;
  order = graph.interactions.find((i) => i.name === "Create order")!;
});

const withFields = (fields: Partial<Technology>): Technology => {
  const { appliesTo: _a, indicators: _i, ...rest } = base;
  return { ...rest, ...fields };
};
const using = (fields: Partial<Technology>) => graph.interactions.filter((i) => technologyUse(graph, withFields(fields), i)?.basis === "applies").map((i) => i.name);

describe("where a Technology is used", () => {
  it("covers what any selector names", () => {
    const iface = graph.interfaceOf(order)!;
    const onApi = graph.interactionsOf(iface.id).map((i) => i.name);
    expect(using({ appliesTo: { interactionRefs: [order.id] } })).toEqual(["Create order"]);
    expect(using({ appliesTo: { interfaceRefs: [iface.id] } })).toEqual(onApi);
    expect(using({ appliesTo: { targetScopeRefs: [iface.targetScopeRef], interactionRefs: [order.id] } })).toEqual(onApi);
    const items = withFields({ appliesTo: { parameters: [{ interactionRef: order.id, parameter: "items" }] } });
    expect(technologyUse(graph, items, order)).toMatchObject({ basis: "applies", parameters: ["items"] });
  });

  it("does not take a sighting, or an unknown reach, for use", () => {
    expect(using({})).toEqual([]);
    const observation = order.observations![0]!.id;
    for (const seenAtRef of [order.id, observation]) {
      const seen = withFields({ indicators: [{ description: "Stack trace", seenAtRef }] });
      expect(technologyUse(graph, seen, order)).toMatchObject({ basis: "seen" });
      expect(graph.interactions.filter((i) => technologyUse(graph, seen, i))).toHaveLength(1);
    }
  });

  it("lists what concerns an Interaction", () => {
    expect(technologiesOf(graph, order).map((u) => u.technology.product).sort()).toEqual(["body-parser", "cloudflare", "express"]);
  });
});

describe("linting Technologies", () => {
  const lint = (technology: Technology) => lintGraph(new Graph(graph.all().map((d) => (d.id === technology.id ? technology : d)))).filter((f) => f.id === technology.id);

  it("reports a parameter the Interaction does not have, and unknown terms", () => {
    expect(lint(withFields({ appliesTo: { parameters: [{ interactionRef: order.id, parameter: "nope" }] }, provenance: { ...base.provenance, origin: "manual" } })).map((f) => [f.rule, f.path])).toEqual([["WASMS-L007", "/appliesTo/parameters/0/parameter"]]);
    expect(lint({ ...base, product: "fasterxml", category: "thing" }).map((f) => [f.rule, f.path, f.suggestion])).toEqual([
      ["WASMS-L102", "/product", "use 'jackson'"],
      ["WASMS-L102", "/category", undefined],
    ]);
  });

  it("counts an indicator's exchange as evidence", () => {
    expect(lint(base)).toEqual([]);
    expect(lint(withFields({ indicators: [{ description: "Stack trace" }] })).map((f) => f.rule)).toEqual(["WASMS-L206"]);
  });
});
