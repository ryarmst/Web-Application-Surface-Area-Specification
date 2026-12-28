import { ANALYSIS_RULES, Graph, LINT_RULES, OBJECT_TYPES, type AnalysisResult, type WasmsDocument } from "@wasms/core";
import { act, renderHook } from "@testing-library/react";
import ELK from "elkjs/lib/elk.bundled.js";
import { TYPE_META } from "./design/objectTypes";
import { activeAnalysis } from "./validation/active";
import { matchingInteractions, useInteractionFilter } from "./views/surface/shared";
import { describe, expect, it } from "vitest";
import { BundledBackend } from "./backends/bundled";
import { authzMatrix } from "./model/describe";
import { drawingToSvg } from "./views/graph/export";
import { layoutStore } from "./store/layout";
import { fromElk, toElk } from "./views/graph/layout";
import { routeEdges } from "./views/graph/routes";
import { interactionsOfWorkflow, lensMarks } from "./views/graph/lenses";
import { overview } from "./views/graph/model";
import { definitionOf, glossaryEntries, ruleDetails } from "./views/glossary/entries";
import analysisDoc from "../../../docs/analysis-rules.md?raw";
import lintDoc from "../../../docs/lint-rules.md?raw";
import dispositionSchema from "../../../schemas/primitives/disposition.json";
import provenanceSchema from "../../../schemas/meta/provenance.json";
import { authChain, dataFlow, sequence } from "./views/graph/views";

const bundled = new BundledBackend();
const load = async (slug: string) => (await bundled.loadApp(slug)).documents.map((d) => structuredClone(d.doc));
const graphOf = async (slug: string, change?: (docs: WasmsDocument[]) => void) => {
  const docs = await load(slug);
  change?.(docs);
  return new Graph(docs);
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (docs: WasmsDocument[], id: string) => docs.find((d) => d.id === id) as any;

const PLACE_ORDER = "wf_01M8QEDC120000000000000012";
const CUSTOMER_A = "st_01M8QEDC0C000000000000000C";
const ANONYMOUS = "st_01M8QEDC0B000000000000000B";
const ORDER_ID = "shp_01M8QEDC0N000000000000000N";
const CREATE_ORDER = "int_01M8QEDC0X000000000000000X";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";

describe("Workflow sequence (plan 5.5)", () => {
  it("draws the steps in order, with the outputs passed between them", async () => {
    const graph = await graphOf("simple-spa");
    const view = sequence(graph, PLACE_ORDER);
    expect(view.nodes.map((n) => [n.column, n.badge ?? "", n.label, n.sub ?? ""])).toEqual([
      [0, "", "Place and view an order", "Workflow · 2 steps"],
      [1, "1", "create", "POST /orders"],
      [2, "2", "view", "GET /orders/{orderId}"],
      [3, "", "Outputs", "orderId"],
    ]);
    const steps = view.nodes.slice(1, 3).map((n) => n.id);
    // The value passed between neighbours stands for their order: one edge, not two drawn on top of each other.
    expect(view.edges.filter((e) => e.source === steps[0] && e.target === steps[1])).toEqual([expect.objectContaining({ kind: "flow", label: "orderId" })]);
    expect(view.edges).toContainEqual(expect.objectContaining({ source: PLACE_ORDER, target: steps[0], kind: "order" }));
    // Clicking a step selects its Observation, or else its Interaction.
    expect(view.nodes[1]!.ref).toBe(graph.workflows.find((w) => w.id === PLACE_ORDER)!.steps[0]!.observationRef ?? CREATE_ORDER);
  });

  it("names every value one step passes to another on one edge", async () => {
    const graph = await graphOf("simple-spa", (docs) => {
      const wf = doc(docs, PLACE_ORDER);
      wf.steps[1].bindings = [...(wf.steps[1].bindings ?? []), { target: "total", expression: "$steps.create.outputs.total" }];
    });
    const view = sequence(graph, PLACE_ORDER);
    const pairs = view.edges.map((e) => `${e.source}>${e.target}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(view.edges.find((e) => e.target === view.nodes[2]!.id)?.label).toBe("orderId, total");
  });

  it("draws nothing for an id that is not a Workflow", async () => {
    expect(sequence(await graphOf("simple-spa"), CUSTOMER_A).nodes).toEqual([]);
  });
});

describe("auth chain (plan 5.5)", () => {
  it("follows a session from the Principal to the Auth Scheme", async () => {
    const view = authChain(await graphOf("simple-spa"), CUSTOMER_A);
    expect(view.nodes.map((n) => [n.column, n.label, n.status ?? ""])).toEqual([
      [4, "Customer A", ""],
      [0, "Alice (customer A)", ""],
      [1, "Log in", ""],
      [2, "$session.accessToken", ""],
      [3, "header Authorization", ""],
      [5, "Bearer token", ""],
      [6, "Session check", ""],
    ]);
    expect(view.nodes[1]!.sub).toBe("secret acme-store/customer-a");
    expect(view.edges.map((e) => e.kind)).toContain("flow");
  });

  it("marks a $session value the login Workflow does not output, and an expiring session nothing renews", async () => {
    const graph = await graphOf("simple-spa", (docs) => {
      const state = doc(docs, CUSTOMER_A);
      state.request.inputs.push({ location: "header", name: "X-Tenant", expression: "$session.tenant" });
      state.session = { expiresAfterSeconds: 900 };
      delete state.establishedBy;
    });
    const view = authChain(graph, CUSTOMER_A);
    const byLabel = (label: string) => view.nodes.find((n) => n.label === label);
    expect(byLabel("No login Workflow")).toMatchObject({ status: "missing" });
    expect(byLabel("$session.tenant")).toMatchObject({ status: "missing" });
    expect(byLabel("No refresh")).toMatchObject({ status: "warn" });
  });

  it("draws a login that is also the refresh Workflow twice, and joins every missing link to the chain", async () => {
    const graph = await graphOf("simple-spa", (docs) => {
      const state = doc(docs, CUSTOMER_A);
      state.session = { ...(state.session ?? {}), refreshWorkflowRef: state.establishedBy.workflowRef };
      state.principalRef = "pri_00000000000000000000000000";
    });
    const view = authChain(graph, CUSTOMER_A);
    const ids = view.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    const login = doc((await load("simple-spa")) as WasmsDocument[], CUSTOMER_A).establishedBy.workflowRef;
    expect(view.nodes.find((n) => n.note === "refresh")).toMatchObject({ ref: login });
    for (const n of view.nodes.filter((n) => n.status)) expect(view.edges.some((e) => e.source === n.id || e.target === n.id), n.id).toBe(true);
    // ELK takes the drawing (it refuses duplicate ids).
    await expect(new ELK().layout(toElk(view))).resolves.toBeDefined();
  });

  it("marks a refresh Workflow that does not resolve", async () => {
    const graph = await graphOf("simple-spa", (docs) => {
      doc(docs, CUSTOMER_A).session = { refreshWorkflowRef: "wf_00000000000000000000000000" };
    });
    expect(authChain(graph, CUSTOMER_A).nodes.find((n) => n.label === "Refresh Workflow")).toMatchObject({ status: "missing" });
  });

  it("says when a State has no session at all", async () => {
    const view = authChain(await graphOf("simple-spa"), ANONYMOUS);
    expect(view.nodes).toHaveLength(1);
    expect(view.nodes[0]!.note).toMatch(/No Auth Scheme/);
  });

  it("links a static credential to the Principal's secret", async () => {
    const graph = await graphOf("graphql-api");
    const state = graph.states.find((s) => s.name === "Reader")!;
    const view = authChain(graph, state.id);
    expect(view.edges).toContainEqual(expect.objectContaining({ source: state.principalRef, label: "secret" }));
  });
});

describe("data flow (plan 5.3)", () => {
  it("puts the Interactions that return a Shape on the left and those that send it on the right", async () => {
    const view = dataFlow(await graphOf("simple-spa"), ORDER_ID);
    expect(view.nodes.find((n) => n.id === ORDER_ID)!.column).toBe(1);
    expect(view.nodes.find((n) => n.id === CREATE_ORDER)!.column).toBe(0);
    expect(view.edges).toContainEqual(expect.objectContaining({ source: CREATE_ORDER, target: ORDER_ID, label: "response, output orderId" }));
    // Get order both returns an order id and sends one: it is drawn on both sides, so no edge runs backwards.
    expect(view.edges).toContainEqual(expect.objectContaining({ source: ORDER_ID, target: `consume:${GET_ORDER}`, label: "orderId" }));
    expect(view.nodes.find((n) => n.id === `consume:${GET_ORDER}`)).toMatchObject({ column: 2, ref: GET_ORDER });
    const column = new Map(view.nodes.map((n) => [n.id, n.column!]));
    for (const e of view.edges) expect(column.get(e.source)!).toBeLessThan(column.get(e.target)!);
  });

  it("places columns through ELK partitions", async () => {
    const elk = toElk(dataFlow(await graphOf("simple-spa"), ORDER_ID));
    expect(elk.layoutOptions?.["elk.partitioning.activate"]).toBe("true");
    expect(elk.children!.find((c) => c.id === ORDER_ID)!.layoutOptions?.["elk.partitioning.partition"]).toBe("1");
  });
});

describe("lenses (plan 5.3)", () => {
  it("colours Interactions by one State's result, untested included", async () => {
    const graph = await graphOf("simple-spa");
    const view = overview(graph, { expanded: new Set(graph.interfaces.map((i) => i.id)) });
    const cells = new Map(authzMatrix(graph).map((r) => [r.interaction.id, r.cells]));
    const marks = lensMarks(graph, view.nodes, { lens: "authorization", stateId: ANONYMOUS, cells });
    const classes = new Set([...marks.values()].map((m) => m.cls).filter(Boolean));
    expect(classes).toContain("lk-d-unauthenticated");
    expect(classes).toContain("lk-d-untested");
    // The States it is not about fade.
    expect(marks.get(CUSTOMER_A)?.dim).toBeUndefined();
  });

  it("summarises a collapsed Interface", async () => {
    const graph = await graphOf("simple-spa");
    const view = overview(graph);
    const marks = lensMarks(graph, view.nodes, { lens: "scope", engagement: graph.engagements[0] });
    const api = view.nodes.find((n) => n.type === "interface" && (n.collapsed ?? 0) > 1)!;
    expect(marks.get(api.id)?.note).toMatch(/\d+ in scope · \d+ out of scope|\d+ out of scope · \d+ in scope/);
  });

  it("picks out a Workflow's Interactions", async () => {
    const graph = await graphOf("simple-spa");
    expect([...interactionsOfWorkflow(graph, PLACE_ORDER)].sort()).toEqual([CREATE_ORDER, GET_ORDER].sort());
    const view = overview(graph, { expanded: new Set(graph.interfaces.map((i) => i.id)) });
    const marks = lensMarks(graph, view.nodes, { lens: "workflow", workflowId: PLACE_ORDER });
    expect(marks.get(CREATE_ORDER)?.cls).toBe("lk-lw-hit");
    expect(marks.get("int_01M8QEDC0S000000000000000S")?.dim).toBe(true);
  });

  it("colours by validation level", async () => {
    const graph = await graphOf("simple-spa");
    const view = overview(graph, { expanded: new Set(graph.interfaces.map((i) => i.id)) });
    const findings = new Map([[GET_ORDER, [{ rule: "WASMS-L101", level: "mapped" as const, message: "x", id: GET_ORDER }]]]);
    const marks = lensMarks(graph, view.nodes, { lens: "validation", findings, analysis: [{ rule: "WASMS-A006", confidence: "medium", message: "y", id: CREATE_ORDER, key: "k" }] });
    expect(marks.get(GET_ORDER)?.cls).toBe("lk-lv-mapped");
    expect(marks.get(CREATE_ORDER)?.cls).toBe("lk-lv-analysis");
  });
});

describe("export (plan 5.3)", () => {
  it("draws every node and edge of the laid-out view as a standalone SVG", async () => {
    const view = sequence(await graphOf("simple-spa"), PLACE_ORDER);
    const result = await new ELK().layout(toElk(view));
    const positions = fromElk(result);
    const { svg, width, height } = drawingToSvg({ nodes: view.nodes, edges: view.edges, positions, routes: routeEdges(view, positions, result) }, (name) => (name === "--bg-0" ? "#000000" : "#cccccc"));
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(width).toBe(Math.ceil(Math.max(...positions.map((p) => p.x + p.width))) + 48);
    expect(height).toBe(Math.ceil(Math.max(...positions.map((p) => p.y + p.height))) + 48);
    expect(svg).toContain("Place and view an order");
    expect(svg).toContain(">orderId<");
    expect(svg.match(/<path /g)).toHaveLength(view.edges.length);
    expect(svg).toContain('fill="#000000"');
    // Text is escaped.
    expect(svg).toContain("GET /orders/{orderId}");
    expect(svg).not.toMatch(/<[^/!a-z]/);
  });
});

describe("Composer list", () => {
  it("numbers items saved before they had numbers, and never reuses a number", async () => {
    const migrated = (await layoutStore.persist.getOptions().migrate!({ composerItems: [{ slug: "a", id: "x" }, { slug: "b", id: "y" }, { slug: "a", id: "z" }] }, 2)) as ReturnType<typeof layoutStore.getState>;
    expect(migrated.composerItems.map((i) => i.n)).toEqual([1, 1, 2]);
    expect(migrated.composerCount).toEqual({ a: 2, b: 1 });
    act(() => layoutStore.setState({ composerItems: migrated.composerItems, composerCount: migrated.composerCount }));
    act(() => layoutStore.getState().removeComposerItem("a", 2));
    expect(layoutStore.getState().saveComposerItem("a", "x")).toBe(3);
  });
});

describe("glossary", () => {
  it("has the details of every rule from the docs tables", () => {
    const lint = ruleDetails(lintDoc);
    const analysis = ruleDetails(analysisDoc);
    expect([...lint.keys()].sort()).toEqual(Object.keys(LINT_RULES).sort());
    expect([...analysis.keys()].sort()).toEqual(Object.keys(ANALYSIS_RULES).sort());
    // A cell with an escaped pipe stays whole.
    for (const details of [...lint.values(), ...analysis.values()]) expect(details.length).toBeGreaterThan(10);
  });

  it("describes every object type with its fields and references", () => {
    const entries = glossaryEntries();
    for (const t of OBJECT_TYPES) {
      const entry = entries.find((e) => e.key === `type.${t.type}`)!;
      expect(entry.description, t.type).not.toBe("");
      expect(entry.fields?.length, t.type).toBeGreaterThan(0);
    }
    const state = entries.find((e) => e.key === "type.state")!;
    // Fields come through allOf (document and navigation metadata) as well as the type's own.
    expect(state.fields?.map((f) => f.name)).toEqual(expect.arrayContaining(["id", "name", "provenance", "authSchemeRef", "establishedBy"]));
    expect(state.fields?.find((f) => f.name === "authSchemeRef")?.type).toBe("Auth Scheme id");
    expect(state.refersTo).toEqual(expect.arrayContaining([{ field: "establishedBy.workflowRef", type: "workflow" }]));
    const workflow = entries.find((e) => e.key === "type.workflow")!;
    expect(workflow.referredBy).toEqual(expect.arrayContaining([{ field: "establishedBy.workflowRef", type: "state" }]));
    // Every document names its Application; that reference is left out.
    expect(state.refersTo?.some((r) => r.field === "applicationRef")).toBe(false);
  });

  it("follows references into other schema files, and names a Finding's targets as any object", () => {
    const entries = glossaryEntries();
    const entry = (type: string) => entries.find((e) => e.key === `type.${type}`)!;
    for (const e of entries.filter((x) => x.kind === "Object type")) {
      for (const r of e.refersTo ?? []) expect(r.type === "any" || r.type in TYPE_META, `${e.key} ${r.field}`).toBe(true);
      for (const r of e.referredBy ?? []) expect(r.type in TYPE_META, `${e.key} ${r.field}`).toBe(true);
    }
    expect(entry("finding").refersTo).toContainEqual({ field: "targetRefs", type: "any" });
    expect(entry("interaction").refersTo).toContainEqual({ field: "observations.stateRef", type: "state" });
    expect(entry("interaction").referredBy).toContainEqual({ field: "steps.interactionRef", type: "workflow" });
    // A Shape's shared fields come from shape-base.json, past the per-kind if/then.
    expect(entry("shape").fields?.map((f) => f.name)).toEqual(expect.arrayContaining(["id", "name", "kind", "semantic", "tracking", "group"]));
    // An undocumented reference says what it points at.
    expect(definitionOf("field.state.principalRef")?.field?.description).toBe("A reference to a Principal.");
    expect(definitionOf("field.state.roleRefs")?.field?.description).toBe("References to Roles.");
  });

  it("keeps the concepts in step with the schemas", () => {
    const concept = (id: string) => glossaryEntries().find((e) => e.key === `concept.${id}`)!;
    expect(concept("disposition").values?.map((v) => v.term).sort()).toEqual([...dispositionSchema.enum].sort());
    expect(concept("provenance").values?.map((v) => v.term).sort()).toEqual([...provenanceSchema.properties.origin.enum].sort());
    expect(concept("readiness-level").values?.map((v) => v.term)).toEqual(["error", "mapped", "scan-ready"]);
    // Every related link resolves.
    for (const e of glossaryEntries()) for (const key of e.related ?? []) expect(definitionOf(key), `${e.key} → ${key}`).toBeDefined();
  });

  it("resolves hover terms", () => {
    expect(definitionOf("concept.disposition#denied")?.value?.description).toMatch(/authorization/);
    const field = definitionOf("field.state.authSchemeRef");
    expect(field?.entry.key).toBe("type.state");
    expect(field?.field?.name).toBe("authSchemeRef");
    expect(definitionOf("rule.WASMS-A004")?.entry.description).toMatch(/other/);
    expect(definitionOf("field.state.nothing")).toBeUndefined();
    expect(definitionOf("concept.nothing")).toBeUndefined();
  });
});

describe("active analysis results", () => {
  it("adds evidence-check results for objects that exist and leaves out suppressed ones", async () => {
    const graph = await graphOf("simple-spa");
    const result = (rule: string, id: string): AnalysisResult => ({ rule, id, key: `${rule}:${id}`, message: "", confidence: "high" }) as AnalysisResult;
    const live = [result("WASMS-A006", CREATE_ORDER), result("WASMS-A006", GET_ORDER)];
    const evidence = [result("WASMS-A001", CREATE_ORDER), result("WASMS-A001", "int_00000000000000000000000000")];
    const active = activeAnalysis(graph, live, evidence, [{ key: `WASMS-A006:${GET_ORDER}`, reason: "accepted" }] as never);
    expect(active.map((r) => r.key)).toEqual([`WASMS-A006:${CREATE_ORDER}`, `WASMS-A001:${CREATE_ORDER}`]);
  });

  it("says nothing about scope without an Engagement, and dims a clean collapsed Interface in the validation lens", async () => {
    const graph = await graphOf("simple-spa");
    const view = overview(graph);
    expect(lensMarks(graph, view.nodes, { lens: "scope" }).size).toBe(0);
    const validation = lensMarks(graph, view.nodes, { lens: "validation", findings: new Map(), analysis: [] });
    const collapsed = view.nodes.find((n) => n.type === "interface" && n.collapsed !== undefined)!;
    expect(validation.get(collapsed.id)).toEqual({ dim: true });
  });
});

describe("the Interaction filter shared by the table and the graph (plan 5.3)", () => {
  it("keeps the Interactions the table would show, and nothing when empty", async () => {
    const graph = await graphOf("simple-spa");
    const none = new Map();
    expect(matchingInteractions(graph, none, { text: "", columns: {} }, undefined)).toBeUndefined();
    expect([...matchingInteractions(graph, none, { text: "orders", columns: {} }, undefined)!].sort()).toEqual([GET_ORDER, CREATE_ORDER].sort());
    expect([...matchingInteractions(graph, none, { text: "orders", columns: { method: "POST" } }, undefined)!]).toEqual([CREATE_ORDER]);
    // Free text looks only at the columns the table shows, as the table does.
    expect(matchingInteractions(graph, none, { text: "orders", columns: {} }, { columns: ["method"], widths: {} })!.size).toBe(0);
  });

  it("belongs to one application", () => {
    const spa = renderHook(() => useInteractionFilter("simple-spa")).result;
    const other = renderHook(() => useInteractionFilter("graphql-api")).result;
    act(() => spa.current[1]({ text: "orders", columns: {} }));
    expect(spa.current[0].text).toBe("orders");
    expect(other.current[0]).toEqual({ text: "", columns: {} });
  });
});
