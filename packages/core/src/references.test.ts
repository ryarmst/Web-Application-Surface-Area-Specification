// Graph.references() and Graph.edgesOf(): the reference index the explorer, the
// future MCP server and delete warnings use.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { exportPathFor, evidencePathFor } from "./export.js";
import { Graph } from "./graph.js";
import { newId } from "./ids.js";
import { lintGraph } from "./lint.js";
import { loadFolder } from "./node.js";
import { schemaUrl } from "./validate.js";

const example = (name: string) => fileURLToPath(new URL(`../../../examples/${name}/`, import.meta.url));
const prov = { origin: "manual", verified: true, confidence: 1 } as const;

const ids = {
  anonymous: "st_01M8QEDC0B000000000000000B",
  customerA: "st_01M8QEDC0C000000000000000C",
  login: "int_01M8QEDC0S000000000000000S",
  loginObservation: "obs_01M8QEDC150000000000000015",
  authInterface: "ifc_01M8QEDC040000000000000004",
  waf: "ctl_01M8QEDC130000000000000013",
  rateLimit: "ctl_01M8QEDC140000000000000014",
};

describe("Graph.references", async () => {
  const { graph } = await loadFolder(example("simple-spa"));

  it("resolves every reference in a lint-clean example", () => {
    expect(lintGraph(graph).filter((f) => f.rule === "WASMS-L002")).toEqual([]);
    expect(graph.references().filter((r) => !r.resolved)).toEqual([]);
  });

  it("marks parent fields as containment", () => {
    const out = graph.edgesOf(ids.login).outgoing;
    expect(out).toContainEqual({ from: ids.login, owner: ids.login, to: ids.authInterface, field: "interfaceRef", path: "/interfaceRef", kind: "containment", resolved: true });
  });

  it("attributes references inside an Observation to the Observation", () => {
    const incoming = graph.edgesOf(ids.anonymous).incoming;
    const fromObservation = incoming.find((r) => r.from === ids.loginObservation);
    expect(fromObservation).toMatchObject({ owner: ids.login, field: "stateRef", path: "/observations/0/stateRef", kind: "reference" });
    // The Observation is contained by its Interaction.
    expect(graph.edgesOf(ids.loginObservation).outgoing).toContainEqual(
      expect.objectContaining({ to: ids.login, kind: "containment", field: "observations", path: "/observations/0" }),
    );
  });

  it("names the array field for ids inside arrays", () => {
    const fromRateLimit = graph.edgesOf(ids.rateLimit).outgoing.find((r) => r.to === ids.login);
    expect(fromRateLimit).toMatchObject({ field: "interactionRefs", path: "/appliesTo/interactionRefs/0", kind: "reference" });
  });

  it("derives Control coverage from selectors without duplicating explicit references", () => {
    // The WAF selects by Target Scope, so its edges to Interactions are derived.
    const waf = graph.edgesOf(ids.waf).outgoing.filter((r) => r.kind === "derived");
    expect(waf.length).toBe(graph.interactions.length);
    // The rate limit names the login Interaction explicitly: no second, derived edge.
    const rate = graph.edgesOf(ids.rateLimit).outgoing.filter((r) => r.to === ids.login);
    expect(rate.map((r) => r.kind)).toEqual(["reference"]);
  });
});

describe("Graph.references on hand-built graphs", () => {
  const app = newId("application");
  const tgt = newId("targetScope");
  const ifc = newId("interface");
  const st = newId("state");
  const base = [
    { $schema: schemaUrl("core/application.json"), id: app, name: "A", description: "d", provenance: prov },
    { $schema: schemaUrl("core/target-scope.json"), id: tgt, applicationRef: app, name: "t", description: "d", urlRegex: "^https://x", provenance: prov },
    { $schema: schemaUrl("core/interface.json"), id: ifc, applicationRef: app, targetScopeRef: tgt, name: "i", description: "d", protocol: "rest", provenance: prov },
    { $schema: schemaUrl("core/state.json"), id: st, applicationRef: app, name: "s", description: "d", provenance: prov },
  ];

  it("reports unresolved references and skips ids inside recorded data", () => {
    const missing = newId("shape");
    const literalId = newId("principal");
    const int = newId("interaction");
    const graph = new Graph([
      ...base,
      {
        $schema: schemaUrl("core/interaction.json"),
        id: int,
        interfaceRef: ifc,
        name: "x",
        description: "d",
        protocol: "rest",
        representation: { method: "GET", path: "/x", parameters: [{ name: "q", in: "query", presence: "optional", shapeRef: missing }] },
        observations: [{ id: newId("observation"), stateRef: st, inputs: [{ parameter: "q", literal: literalId }] }],
        provenance: prov,
      },
    ] as never);
    const refs = graph.references();
    expect(refs.filter((r) => !r.resolved)).toEqual([expect.objectContaining({ from: int, to: missing, field: "shapeRef" })]);
    expect(refs.some((r) => r.to === literalId)).toBe(false);
  });

  it("keeps a derived appliesTo edge when the Control also names the Interaction elsewhere", () => {
    const int = newId("interaction");
    const ctl = newId("control");
    const graph = new Graph([
      ...base,
      { $schema: schemaUrl("core/interaction.json"), id: int, interfaceRef: ifc, name: "x", description: "d", protocol: "rest", representation: { method: "GET", path: "/x" }, provenance: prov },
      { $schema: schemaUrl("core/control.json"), id: ctl, applicationRef: app, name: "c", description: "d", type: "waf", appliesTo: { targetScopeRefs: [tgt] }, bypasses: [{ description: "b", interactionRef: int }], provenance: prov },
    ] as never);
    const edges = graph.edgesOf(ctl).outgoing.filter((r) => r.to === int);
    expect(edges.map((r) => [r.kind, r.field]).sort()).toEqual([
      ["derived", "appliesTo"],
      ["reference", "interactionRef"],
    ]);
  });

  it("does not count Shape references inside recorded data as usages", () => {
    const shp = newId("shape");
    const int = newId("interaction");
    const graph = new Graph([
      ...base,
      { $schema: schemaUrl("core/shape.json"), id: shp, applicationRef: app, name: "s", description: "d", kind: "string", provenance: prov },
      {
        $schema: schemaUrl("core/interaction.json"),
        id: int,
        interfaceRef: ifc,
        name: "x",
        description: "d",
        protocol: "rest",
        representation: { method: "GET", path: "/x", parameters: [{ name: "q", in: "query", presence: "optional", shapeRef: shp }] },
        observations: [{ id: newId("observation"), stateRef: st, inputs: [{ parameter: "q", literal: { shapeRef: shp } }] }],
        provenance: prov,
      },
    ] as never);
    expect(graph.shapeUsages(shp)).toEqual([{ id: int, where: "/representation/parameters/0" }]);
  });

  it("derives Interface → State edges only when applicableStateRefs is absent", () => {
    const graph = new Graph(base as never);
    expect(graph.edgesOf(ifc).outgoing.filter((r) => r.kind === "derived").map((r) => r.to)).toEqual([st]);
  });

  it("rebuilds the index after add", () => {
    const graph = new Graph(base as never);
    expect(graph.edgesOf(st).incoming.filter((r) => r.kind !== "derived")).toEqual([]);
    const ctx = newId("context");
    graph.add({ $schema: schemaUrl("core/state.json"), id: newId("state"), applicationRef: app, name: "s2", description: "d", contextRefs: [ctx], provenance: prov } as never);
    expect(graph.references().some((r) => r.to === ctx && !r.resolved)).toBe(true);
  });
});

describe("export paths", () => {
  it("are available without node:fs", () => {
    expect(exportPathFor("app_01M8QEDC000000000000000000")).toBe("application.json");
    expect(exportPathFor(ids.login)).toBe(`interactions/${ids.login}.json`);
    expect(evidencePathFor({ hash: "sha256:abc" })).toBe("evidence/abc.json");
  });
});

describe("Graph reuse", async () => {
  const { graph: loaded } = await loadFolder(example("simple-spa"));
  const docs = [...loaded.documents.values()].map((d) => d.doc);

  it("a graph built with reuse has the same index as one built from scratch, after edits and removals", () => {
    const first = new Graph(docs);
    first.references();
    // Customer A's State is removed and Log in edited: references to the State become unresolved,
    // and Log in's new reference appears.
    const edited = docs
      .filter((d) => d.id !== ids.customerA)
      .map((d) => (d.id === ids.login ? { ...d, controlRefs: undefined, producesStates: [ids.anonymous] } : d));
    const reused = new Graph(edited, { reuse: first });
    const fresh = new Graph(edited);
    const key = (r: { from: string; to: string; path: string; kind: string; resolved: boolean }) => `${r.from} ${r.to} ${r.path} ${r.kind} ${r.resolved}`;
    expect(reused.references().map(key).sort()).toEqual(fresh.references().map(key).sort());
    expect(reused.references().some((r) => r.to === ids.customerA && !r.resolved)).toBe(true);
    expect(reused.edgesOf(ids.login).outgoing.filter((r) => r.field === "producesStates").map((r) => r.to)).toEqual([ids.anonymous]);
  });

  it("keeps reusing across edits whose graphs were never indexed", () => {
    // Review E2-B3: each graph kept the previous one alive, and an unindexed graph passed nothing on.
    const first = new Graph(docs);
    first.references();
    const login = docs.find((d) => d.id === ids.login)!;
    const second = new Graph(docs.map((d) => (d === login ? ({ ...d, name: "Sign in" } as typeof d) : d)), { reuse: first });
    const third = new Graph([...second.documents.values()].map((e) => e.doc), { reuse: second });
    const key = (r: { from: string; to: string; path: string; resolved: boolean }) => `${r.from} ${r.to} ${r.path} ${r.resolved}`;
    expect(third.references().map(key).sort()).toEqual(new Graph(docs).references().map(key).sort());
  });

  it("lists documents of one type from a cache that a later add clears", () => {
    const graph = new Graph(docs);
    const states = graph.states.length;
    graph.states.pop();
    expect(graph.states).toHaveLength(states);
    graph.add({ ...(graph.states[0] as object), id: newId("state") } as never);
    expect(graph.states).toHaveLength(states + 1);
  });
});
