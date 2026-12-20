import { ANALYSIS_RULES, Graph, LINT_RULES, OBJECT_TYPES, type WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
import { BundledBackend } from "./backends/bundled";
import { authzMatrix } from "./model/describe";
import { drawingToSvg } from "./views/graph/export";
import { toElk } from "./views/graph/layout";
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
    expect(view.edges).toContainEqual(expect.objectContaining({ source: steps[0], target: steps[1], kind: "order" }));
    expect(view.edges).toContainEqual(expect.objectContaining({ source: steps[0], target: steps[1], kind: "flow", label: "orderId" }));
    // Clicking a step selects its Observation, or else its Interaction.
    expect(view.nodes[1]!.ref).toBe(graph.workflows.find((w) => w.id === PLACE_ORDER)!.steps[0]!.observationRef ?? CREATE_ORDER);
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
    expect(view.edges).toContainEqual(expect.objectContaining({ source: ORDER_ID, target: GET_ORDER, label: "orderId" }));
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
    const marks = lensMarks(graph, view.nodes, { lens: "review" });
    const api = view.nodes.find((n) => n.type === "interface" && (n.collapsed ?? 0) > 1)!;
    expect(marks.get(api.id)?.note).toMatch(/\d+ (unreviewed|reviewed)/);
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
    const positions = view.nodes.map((n, i) => ({ id: n.id, x: i * 260, y: 0, width: 230, height: 46 }));
    const { svg, width, height } = drawingToSvg({ nodes: view.nodes, edges: view.edges, positions }, (name) => (name === "--bg-0" ? "#000000" : "#cccccc"));
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(width).toBe(3 * 260 + 230 + 48);
    expect(height).toBe(46 + 48);
    expect(svg).toContain("Place and view an order");
    expect(svg).toContain(">orderId<");
    expect(svg.match(/<path /g)).toHaveLength(view.edges.length);
    expect(svg).toContain('fill="#000000"');
    // Text is escaped.
    expect(svg).toContain("GET /orders/{orderId}");
    expect(svg).not.toMatch(/<[^/!a-z]/);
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
