// @vitest-environment node
// Plan F7 targets, checked against the generated scale fixture.
import { Graph, validateDocument, type WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module without types
import { SCALE, scaleFixture } from "../fixtures/scale.mjs";
import { reviewTree, siteTree, typeTree } from "./panes/explorer/trees";
import { ValidationEngine } from "./validation/engine";
import { fromElk, toElk } from "./views/graph/layout";
import { focus, overview } from "./views/graph/model";
import { interactionColumns, interactionRows } from "./views/surface/columns";
import { applyQuery } from "./views/surface/query";

const fixture = (await scaleFixture()) as { documents: WasmsDocument[]; exchanges: Array<{ hash: string }> };
const docs = fixture.documents;
const evidence = fixture.exchanges.map((e) => e.hash);

const time = <T>(work: () => T): [T, number] => {
  const start = performance.now();
  const result = work();
  return [result, performance.now() - start];
};

describe("scale fixture", () => {
  it("has the planned size and no structural errors", () => {
    const graph = new Graph(docs);
    expect(graph.interactions.length).toBeGreaterThanOrEqual(SCALE.interactions);
    expect(graph.documents.size + graph.observations.size).toBeGreaterThan(4800);
    expect(graph.problems).toEqual([]);
  });

  it("loads and validates in under 2 seconds", () => {
    const engine = new ValidationEngine();
    const [result, ms] = time(() => engine.handle({ type: "load", generation: 1, documents: docs, evidence }));
    expect(result.type).toBe("result");
    expect(result.type === "result" && result.findings.filter((f) => f.level === "error").length).toBe(0);
    expect(ms).toBeLessThan(2000);
  });

  it("re-validates after an edit in under 1 second", () => {
    const engine = new ValidationEngine();
    engine.handle({ type: "load", generation: 1, documents: docs, evidence });
    const interaction = docs.find((d) => d.id.startsWith("int_"))!;
    const [, ms] = time(() => engine.handle({ type: "delta", generation: 2, upsert: [{ ...interaction, name: "edited" } as WasmsDocument], remove: [] }));
    expect(ms).toBeLessThan(1000);
  });

  it("shows an edit's field errors within 50 ms", () => {
    // What the store does on the main thread for each edit: rebuild the graph with the
    // changed document and check that document against its schema (the worker does the rest).
    const graph = new Graph(docs);
    const interaction = docs.find((d) => d.id.startsWith("int_"))!;
    const edited = { ...interaction, safety: "sometimes" } as unknown as WasmsDocument;
    validateDocument(edited); // compile the schema once, as the first edit of a session does
    const [errors, ms] = time(() => {
      const next = new Graph([...graph.documents.values()].map((e) => (e.doc.id === edited.id ? { doc: edited, source: e.source } : e)));
      return validateDocument(next.get(edited.id)!).errors;
    });
    console.log(`scale edit: graph rebuilt and field errors found in ${ms.toFixed(1)} ms`);
    expect(errors.some((e) => e.path === "/safety")).toBe(true);
    expect(ms).toBeLessThan(50);
  });

  it("builds the reference index in under 500 ms", () => {
    const graph = new Graph(docs);
    const [refs, ms] = time(() => graph.references());
    expect(refs.length).toBeGreaterThan(10_000);
    expect(ms).toBeLessThan(500);
  });

  it("builds the Model Explorer trees and the Surface Table rows quickly", () => {
    const graph = new Graph(docs);
    graph.references();
    const [, trees] = time(() => [siteTree(graph), typeTree(graph), reviewTree(graph, new Map())]);
    const [rows, build] = time(() => interactionRows(graph, new Map()));
    const columns = interactionColumns(graph.states);
    const [sorted, sort] = time(() => applyQuery(rows, columns, { text: "orders", columns: { method: "GET" }, sort: { column: "path", descending: true } }));
    expect(sorted.length).toBeGreaterThan(0);
    console.log(`scale: trees ${trees.toFixed(0)} ms, table rows ${build.toFixed(0)} ms, filter and sort ${sort.toFixed(0)} ms`);
    expect(trees).toBeLessThan(500);
    expect(build).toBeLessThan(500);
    expect(sort).toBeLessThan(100);
  });

  it("lays out the graph overview, an opened Interface and a focus quickly", async () => {
    const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
    const elk = new ELK();
    const graph = new Graph(docs);
    graph.references();
    const layout = async (view: ReturnType<typeof overview>) => {
      const start = performance.now();
      const placed = fromElk(await elk.layout(toElk(view)));
      return [placed, performance.now() - start] as const;
    };
    const [closed, closedMs] = await layout(overview(graph));
    const biggest = graph.interfaces.reduce((a, b) => (graph.interactionsOf(a.id).length >= graph.interactionsOf(b.id).length ? a : b));
    const [opened, openedMs] = await layout(overview(graph, { expanded: new Set([biggest.id]) }));
    // Every Interface open: frames pack into a grid instead of one tall column.
    const [all, allMs] = await layout(overview(graph, { expanded: new Set(graph.interfaces.map((i) => i.id)) }));
    const largest = graph.targetScopes.reduce((a, b) => (graph.interfacesOn(a.id).length >= graph.interfacesOn(b.id).length ? a : b));
    const scope = all.find((p) => p.id === largest.id)!;
    console.log(`scale graph: every Interface open, ${all.length} nodes in ${allMs.toFixed(0)} ms; the Target Scope frame is ${scope.width.toFixed(0)} × ${scope.height.toFixed(0)}`);
    expect(scope.width / scope.height).toBeGreaterThan(0.5);
    expect(allMs).toBeLessThan(3000);
    const interaction = graph.interactionsOf(biggest.id)[0]!;
    const [focusView, focusBuild] = time(() => focus(graph, interaction.id, 2));
    const [, focusMs] = await layout(focusView);
    console.log(
      `scale graph: overview ${closed.length} nodes in ${closedMs.toFixed(0)} ms; one Interface open, ${opened.length} nodes in ${openedMs.toFixed(0)} ms; ` +
        `2-hop focus ${focusView.nodes.length} nodes (${focusView.omitted} omitted), built in ${focusBuild.toFixed(0)} ms, laid out in ${focusMs.toFixed(0)} ms`,
    );
    expect(closedMs).toBeLessThan(1000);
    expect(openedMs).toBeLessThan(2000);
    expect(focusBuild + focusMs).toBeLessThan(2000);
    // The Interface is a hub: the focus shows it with a count instead of its hundreds of Interactions.
    expect(focusView.nodes.find((n) => n.id === biggest.id)?.more).toBeGreaterThan(20);
    expect(focusView.nodes.length).toBeLessThan(100);
    // Focusing on the hub itself is the largest case.
    const [hubView, hubBuild] = time(() => focus(graph, biggest.id, 2));
    const [, hubMs] = await layout(hubView);
    console.log(`scale graph: 2-hop focus on an Interface, ${hubView.nodes.length} nodes and ${hubView.edges.length} edges, built in ${hubBuild.toFixed(0)} ms, laid out in ${hubMs.toFixed(0)} ms`);
    expect(hubBuild + hubMs).toBeLessThan(3000);
  });
});
