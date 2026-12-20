import { describe, expect, it, vi } from "vitest";
import { actionsFor, curlFor } from "./actions/actions";
import { rank } from "./actions/CommandPalette";
import { toCurl } from "./actions/curl";
import { ancestorsOf, countLeaves, filterTree, flatten, reviewTree, siteTree, typeTree } from "./panes/explorer/trees";
import { simpleSpa } from "./test/simpleSpa";
import { fromElk, toElk } from "./views/graph/layout";
import { describeNode, dotClass, focus, FOCUS_LIMIT, overview } from "./views/graph/model";
import { Graph } from "@wasms/core";
import { insertInOrder } from "./views/surface/SurfaceView";
import { interactionColumns, interactionRows } from "./views/surface/columns";
import { applyQuery, distinctValues, nextSort } from "./views/surface/query";

const graph = await simpleSpa();
const LOGIN = "int_01M8QEDC0S000000000000000S";
const REST = graph.interfaceOf(graph.get(LOGIN) as never)!.id;

describe("Model Explorer trees", () => {
  it("site map nests Target Scope, Interface, group and path folders", () => {
    const tree = siteTree(graph);
    expect(tree.map((n) => n.label)).toEqual(["API", "Storefront"]);
    expect(tree.reduce((n, t) => n + countLeaves(t), 0)).toBe(graph.interactions.length);
    const path = ancestorsOf(tree, LOGIN);
    expect(path.length).toBeGreaterThanOrEqual(3);
    // "/auth" is a folder under the Authentication group.
    const rest = tree[0]!.children!.find((c) => c.id === REST)!;
    const auth = rest.children!.find((c) => c.label === "Authentication")!;
    expect(auth.children!.map((c) => c.label)).toEqual(["/auth"]);
  });

  it("by type groups actors together and lists single-type groups directly", () => {
    const tree = typeTree(graph);
    const labels = tree.map((n) => n.label);
    expect(labels).toEqual(expect.arrayContaining(["Surface", "Actors", "Workflows", "Data", "Controls", "Findings"]));
    expect(tree.find((n) => n.label === "Actors")!.children!.map((c) => c.label)).toEqual(["Principals", "Roles", "States", "Auth Schemes", "Contexts"]);
    expect(tree.find((n) => n.label === "Findings")!.children!.every((c) => c.id?.startsWith("fnd_"))).toBe(true);
  });

  it("review queue lists unreviewed objects and validation results", () => {
    const findings = new Map([[LOGIN, [{ level: "error" as const, rule: "X", message: "m", path: "" } as never]]]);
    const tree = reviewTree(graph, findings);
    expect(tree.find((n) => n.key === "review:errors")!.children!.map((c) => c.id)).toEqual([LOGIN]);
  });

  it("puts an Interaction in the folder for its own path when one exists", () => {
    const rest = siteTree(graph)[0]!.children!.find((c) => c.id === REST)!;
    const orders = rest.children!.find((c) => c.label === "Orders")!;
    const folder = orders.children!.find((c) => c.label === "/orders")!;
    expect(folder.children!.map((c) => c.hint)).toEqual(expect.arrayContaining(["POST /orders", "GET /orders/{orderId}"]));
  });

  it("filters keep matching rows and the branches above them, and flatten respects expansion", () => {
    const filtered = filterTree(siteTree(graph), "logout");
    const rows = flatten(filtered, new Set(), true);
    expect(rows.filter((r) => r.node.id?.startsWith("int_")).map((r) => r.node.label)).toEqual(["Log out"]);
    expect(flatten(siteTree(graph), new Set(), false)).toHaveLength(2);
  });
});

describe("Surface Table query", () => {
  const rows = interactionRows(graph, new Map());
  const columns = interactionColumns(graph.states);

  it("filters by column value and free text, and sorts with empty values last", () => {
    expect(applyQuery(rows, columns, { text: "", columns: { method: "POST" } })).toHaveLength(3);
    expect(applyQuery(rows, columns, { text: "orders", columns: {} }).map((r) => r.target)).toEqual(["/orders/{orderId}", "/orders"]);
    const sorted = applyQuery(rows, columns, { text: "", columns: {}, sort: { column: "path", descending: false } }).map((r) => r.target);
    expect(sorted[0]).toBe("/");
    const desc = applyQuery(rows, columns, { text: "", columns: {}, sort: { column: "path", descending: true } }).map((r) => r.target);
    expect(desc).toEqual([...sorted].reverse());
  });

  it("applies column filters and sorting on hidden columns, and free text only on visible ones", () => {
    const visible = columns.filter((c) => c.id !== "method");
    expect(applyQuery(rows, columns, { text: "", columns: { method: "POST" } }, visible)).toHaveLength(3);
    expect(applyQuery(rows, columns, { text: "patch", columns: {} }, visible)).toHaveLength(0);
    expect(applyQuery(rows, columns, { text: "patch", columns: {} })).toHaveLength(1);
  });

  it("puts a re-enabled column back where it belongs without undoing a custom order", () => {
    expect(insertInOrder(["name", "method", "path"], "group", ["method", "path", "name", "interface", "group"])).toEqual(["name", "method", "path", "group"]);
    expect(insertInOrder(["path", "name"], "method", ["method", "path", "name"])).toEqual(["method", "path", "name"]);
  });

  it("offers distinct values and cycles sort ascending, descending, off", () => {
    expect(distinctValues(rows, columns.find((c) => c.id === "method")!)).toEqual(["DELETE", "GET", "PATCH", "POST"]);
    expect(nextSort(undefined, "path")).toEqual({ column: "path", descending: false });
    expect(nextSort({ column: "path", descending: false }, "path")).toEqual({ column: "path", descending: true });
    expect(nextSort({ column: "path", descending: true }, "path")).toBeUndefined();
  });

  it("counts untested States per Interaction", () => {
    const home = rows.find((r) => r.target === "/")!;
    expect(home.untested).toBe(0);
    expect(rows.some((r) => r.untested > 0)).toBe(true);
  });
});

describe("graph model", () => {
  it("overview shows zones with counts until an Interface is opened", () => {
    const closed = overview(graph);
    expect(closed.nodes.filter((n) => n.type === "interaction")).toHaveLength(0);
    expect(closed.nodes.find((n) => n.id === REST)!.collapsed).toBe(7);
    const open = overview(graph, { expanded: new Set([REST]) });
    expect(open.nodes.filter((n) => n.parent === REST)).toHaveLength(7);
    // Containment shown by nesting is not also drawn as an edge.
    expect(open.edges.some((e) => e.source === LOGIN && e.target === REST)).toBe(false);
  });

  it("overview leaves out Observation → State edges and adds actors and callouts on request", () => {
    const view = overview(graph, { expanded: new Set(graph.interfaces.map((i) => i.id)), actors: true, callouts: true });
    expect(view.nodes.some((n) => n.type === "state")).toBe(true);
    expect(view.nodes.some((n) => n.type === "finding")).toBe(true);
    expect(view.edges.some((e) => e.fields.includes("stateRef") && e.source.startsWith("int_"))).toBe(false);
  });

  it("focus finds neighbours on both sides within the chosen hops", () => {
    const one = focus(graph, LOGIN, 1);
    expect(one.nodes.find((n) => n.id === LOGIN)!.hops).toBe(0);
    expect(one.nodes.find((n) => n.id === REST)).toMatchObject({ hops: 1, side: 1 });
    // Findings refer to the Interaction, so they sit on the referring side.
    expect(one.nodes.filter((n) => n.type === "finding").every((n) => n.side === -1)).toBe(true);
    const two = focus(graph, LOGIN, 2);
    expect(two.nodes.length).toBeGreaterThan(one.nodes.length);
    expect(two.omitted).toBe(0);
    expect(FOCUS_LIMIT).toBeGreaterThan(two.nodes.length);
  });

  it("focus does not walk through hubs, but counts what lies beyond them", () => {
    const two = focus(graph, LOGIN, 2);
    // simple-spa has no hub above the limit: nothing is counted as beyond.
    expect(two.nodes.every((n) => !n.more)).toBe(true);
  });

  it("focus on an Observation draws its Interaction", () => {
    const obs = (graph.get(LOGIN) as { observations: Array<{ id: string }> }).observations[0]!.id;
    expect(focus(graph, obs, 1).nodes.find((n) => n.hops === 0)!.id).toBe(LOGIN);
  });

  it("draws one edge per pair of objects, merging references in both directions", () => {
    const view = focus(graph, LOGIN, 2);
    const pairs = view.edges.map((e) => [e.source, e.target].sort().join("|"));
    expect(new Set(pairs).size).toBe(pairs.length);
    const both = view.edges.find((e) => e.fields.includes("controlRef") || e.fields.length > 1);
    expect(both).toBeDefined();
  });

  it("draws overview containment from parent to child, matching the layout", () => {
    const view = overview(graph);
    const scopeEdge = view.edges.find((e) => e.kind === "containment" && e.source === graph.application!.id);
    expect(scopeEdge && graph.targetScopes.some((s) => s.id === scopeEdge.target)).toBe(true);
    expect(view.edges.some((e) => e.kind === "containment" && e.target === graph.application!.id)).toBe(false);
  });

  it("names Shape kinds and flags both risky safety values", () => {
    const shape = graph.shapes.find((s) => (s as { kind?: string }).kind)!;
    expect(describeNode(graph, shape.id)!.sub).toBe(`Shape · ${(shape as { kind: string }).kind}`);
    const risky = (safety: string) => {
      const docs = [...graph.documents.values()].map((d) => (d.doc.id === LOGIN ? { ...d.doc, safety } : d.doc));
      return describeNode(new Graph(docs as never), LOGIN)!.risky;
    };
    expect(risky("external-side-effect")).toBe(true);
    expect(risky("destructive")).toBe(true);
    expect(risky("read-only")).toBe(false);
  });

  it("never gives ELK a negative partition, even three hops out", () => {
    const elk = toElk(focus(graph, LOGIN, 3));
    const partitions = elk.children!.map((c) => Number(c.layoutOptions?.["elk.partitioning.partition"]));
    expect(Math.min(...partitions)).toBeGreaterThanOrEqual(0);
  });

  it("dots show the most permissive result for a State", () => {
    expect(dotClass({ kind: "observed", dispositions: ["denied", "allowed"], observationIds: [] })).toBe("d-allowed");
    expect(dotClass({ kind: "untested" })).toBe("d-untested");
  });

  it("lays out with ELK, children relative to their frame and focus in hop columns", async () => {
    const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
    const elk = new ELK();
    const open = overview(graph, { expanded: new Set([REST]) });
    const placed = fromElk(await elk.layout(toElk(open)));
    const login = placed.find((p) => p.id === LOGIN)!;
    expect(login.parent).toBe(REST);
    expect(placed.find((p) => p.id === REST)!.width).toBeGreaterThan(login.width);
    const view = focus(graph, LOGIN, 1);
    const positions = new Map(fromElk(await elk.layout(toElk(view))).map((p) => [p.id, p]));
    const x = (id: string) => positions.get(id)!.x;
    const finding = view.nodes.find((n) => n.side === -1)!;
    expect(x(finding.id)).toBeLessThan(x(LOGIN));
    expect(x(REST)).toBeGreaterThan(x(LOGIN));
  });
});

describe("actions", () => {
  const select = vi.fn();
  const ctx = { graph, slug: "simple-spa", select, copy: vi.fn() };

  it("lists the read-only actions for each type", () => {
    expect(actionsFor(LOGIN, ctx).map((a) => a.id)).toEqual(["inspect", "compose", "curl", "focus", "matrix", "expand", "validator", "glossary", "copy-id", "copy-json"]);
    expect(actionsFor(REST, ctx).map((a) => a.id)).toContain("surface");
    expect(actionsFor("int_00000000000000000000000000", ctx)).toEqual([]);
  });

  it("opens the graph's views of one object (plan E5)", () => {
    const ids = (id: string) => actionsFor(id, ctx).map((a) => a.id);
    const state = graph.all("state").find((s) => (s as { authSchemeRef?: string }).authSchemeRef)!;
    expect(ids(state.id)).toEqual(expect.arrayContaining(["auth-chain", "authz-lens"]));
    expect(ids((state as { authSchemeRef: string }).authSchemeRef)).toContain("auth-chain");
    const workflow = graph.all("workflow")[0]!;
    expect(ids(workflow.id)).toEqual(expect.arrayContaining(["sequence", "workflow-lens"]));
    expect(ids(graph.all("shape")[0]!.id)).toContain("data-flow");
    actionsFor(workflow.id, ctx).find((a) => a.id === "sequence")!.run();
    expect(window.location.hash).toBe(`#/app/simple-spa/graph?sel=${workflow.id}&seq=${workflow.id}`);
    actionsFor(state.id, ctx).find((a) => a.id === "glossary")!.run();
    expect(window.location.hash).toBe(`#/glossary/type.state?sel=${state.id}`);
  });

  it("navigates and copies", async () => {
    actionsFor(LOGIN, ctx).find((a) => a.id === "focus")!.run();
    expect(window.location.hash).toBe(`#/app/simple-spa/graph?sel=${LOGIN}&focus=${LOGIN}`);
    await actionsFor(LOGIN, ctx).find((a) => a.id === "copy-id")!.run();
    expect(ctx.copy).toHaveBeenCalledWith(LOGIN);
  });

  it("offers Copy as cURL only when the request can be built", () => {
    const scopes = new Set(graph.targetScopes.map((s) => s.id));
    const docs = [...graph.documents.values()].map((d) => d.doc).filter((d) => !scopes.has(d.id));
    const broken = new Graph(docs as never);
    expect(actionsFor(LOGIN, { ...ctx, graph: broken }).map((a) => a.id)).not.toContain("curl");
  });

  it("builds a cURL command with shell quoting", () => {
    expect(curlFor(graph, graph.get(LOGIN) as never)).toMatch(/^curl -X POST 'https:\/\/api\.acme-store\.test\/auth\/login' -H 'Content-Type: application\/json'/);
    expect(toCurl({ method: "POST", url: "https://x.test/a", headers: [{ name: "Host", value: "x.test" }, { name: "X", value: "it's" }], body: "{}" })).toBe(
      "curl -X POST 'https://x.test/a' -H 'X: it'\\''s' --data-raw '{}'",
    );
    // Unresolved placeholders would be read as URL globs without -g.
    expect(toCurl({ method: "GET", url: "https://x.test/orders/{orderId}", headers: [] })).toBe("curl -g -X GET 'https://x.test/orders/{orderId}'");
  });
});

describe("command palette ranking", () => {
  it("prefers prefixes, then word starts, then substrings", () => {
    expect(rank("Log in", "log")).toBe(0);
    expect(rank("POST /auth/login", "login")).toBe(1);
    expect(rank("Catalogue", "log")).toBe(2);
    expect(rank("Orders", "zzz")).toBe(-1);
  });
});
