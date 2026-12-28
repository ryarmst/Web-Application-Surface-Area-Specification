import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { authzCells } from "./describe.js";
import type { Graph } from "./graph.js";
import { loadFolder } from "./node.js";
import { scopeOf } from "./scope.js";
import type { Engagement, ScopeRule } from "./types.js";
import { validateDocument } from "./validate.js";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
let graph: Graph;
let base: Engagement;
beforeAll(async () => {
  graph = (await loadFolder(join(root, "examples/simple-spa"))).graph;
  base = graph.engagements[0]!;
});

const covered = (rules: Pick<Engagement, "inScope" | "outOfScope">) => {
  const { inScope: _in, outOfScope: _out, ...rest } = base;
  return graph.interactions.filter((i) => scopeOf(graph, { ...rest, ...rules }, i).inScope).map((i) => i.name);
};
const all = () => graph.interactions.map((i) => i.name);

describe("Engagement scope", () => {
  it("covers everything without rules, and an unfinished rule changes nothing", () => {
    expect(covered({})).toEqual(all());
    expect(covered({ inScope: [{} as ScopeRule], outOfScope: [{} as ScopeRule, { interactionRefs: [] }] })).toEqual(all());
  });

  it("selects by Target Scope, Interface, Interaction, group, URL or path", () => {
    const order = graph.interactions.find((i) => i.name === "Get order")!;
    const iface = graph.interfaceOf(order)!;
    expect(covered({ inScope: [{ interactionRefs: [order.id] }] })).toEqual(["Get order"]);
    expect(covered({ inScope: [{ groups: ["Orders"] }] }).sort()).toEqual(["Create order", "Get order"]);
    expect(covered({ inScope: [{ interfaceRefs: [iface.id] }] })).toEqual(covered({ inScope: [{ targetScopeRefs: [iface.targetScopeRef] }] }));
    expect(covered({ inScope: [{ urlPattern: "^https://api\\.acme-store\\.test/orders" }] })).toEqual(covered({ inScope: [{ urlPattern: "^/orders" }] }));
    expect(covered({ inScope: [{ urlPattern: "(" }] })).toEqual([]);
  });

  it("matches when any selector does, and outOfScope wins with its reason", () => {
    const order = graph.interactions.find((i) => i.name === "Get order")!;
    expect(covered({ inScope: [{ interactionRefs: [order.id], groups: ["Account"] }] })).toHaveLength(3);
    const both: Engagement = { ...base, inScope: [{ groups: ["Orders"] }], outOfScope: [{ interactionRefs: [order.id], reason: "Agreed." }] };
    expect(scopeOf(graph, both, order)).toMatchObject({ inScope: false, reason: "Agreed." });
  });

  it("takes excluded pairs out of the untested ones, and keeps what was observed", () => {
    const count = (kind: string, engagement?: Engagement) => authzCells(graph, engagement).flatMap((r) => [...r.cells.values()]).filter((c) => c.kind === kind).length;
    expect(count("out-of-scope")).toBe(0);
    expect(count("out-of-scope", base)).toBeGreaterThan(0);
    expect(count("untested", base) + count("out-of-scope", base)).toBe(count("untested"));
    expect(count("observed", base)).toBe(count("observed"));
  });

  it("needs a selector in every rule, and no longer accepts reviewStatus", () => {
    expect(validateDocument(base).errors).toEqual([]);
    expect(validateDocument({ ...base, outOfScope: [{ reason: "No selector." }] }).valid).toBe(false);
    expect(validateDocument({ ...graph.interactions[0]!, reviewStatus: "reviewed" } as never).valid).toBe(false);
  });
});
