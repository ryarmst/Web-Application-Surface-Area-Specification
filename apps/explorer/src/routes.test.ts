// @vitest-environment node
import type { ElkNode } from "elkjs/lib/elk-api";
import { Graph } from "@wasms/core";
import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module without types
import { scaleFixture } from "../fixtures/scale.mjs";
import { BundledBackend } from "./backends/bundled";
import { fromElk, toElk } from "./views/graph/layout";
import { focus, overview, type GraphViewModel } from "./views/graph/model";
import { absoluteBoxes, routeEdges } from "./views/graph/routes";
import { authChain, dataFlow, sequence } from "./views/graph/views";

const elk = new ELK();
const bundled = new BundledBackend();

/** Every place a line crosses an object it does not join, and every edge without a line. */
async function faults(view: GraphViewModel): Promise<string[]> {
  const result = (await elk.layout(toElk(view))) as ElkNode;
  const positions = fromElk(result);
  const boxes = absoluteBoxes(positions);
  const parent = new Map(positions.map((p) => [p.id, p.parent]));
  const routes = routeEdges(view, positions, result);
  const label = (id: string) => view.nodes.find((n) => n.id === id)?.label ?? id;
  const out: string[] = [];
  for (const e of view.edges) {
    const route = routes.get(e.id);
    if (!route) {
      out.push(`${label(e.source)} → ${label(e.target)} has no line`);
      continue;
    }
    // The frames an end is in are crossed on the way to it.
    const allowed = new Set<string>();
    for (const end of [e.source, e.target]) for (let p = parent.get(end); p; p = parent.get(p)) allowed.add(p);
    route.points.slice(1).forEach((b, i) => {
      const a = route.points[i]!;
      if (Math.abs(a.x - b.x) > 0.5 && Math.abs(a.y - b.y) > 0.5) out.push(`${label(e.source)} → ${label(e.target)} runs at an angle`);
      for (const [id, box] of boxes) {
        if (allowed.has(id)) continue;
        const hit = Math.max(a.x, b.x) > box.x + 1 && Math.min(a.x, b.x) < box.x + box.width - 1 && Math.max(a.y, b.y) > box.y + 1 && Math.min(a.y, b.y) < box.y + box.height - 1;
        if (hit) out.push(`${label(e.source)} → ${label(e.target)} crosses ${label(id)}`);
      }
    });
    // A line ends on the borders of the two objects it joins.
    for (const [p, id] of [[route.points[0]!, e.source], [route.points.at(-1)!, e.target]] as const) {
      const box = boxes.get(id)!;
      const on = (Math.abs(p.x - box.x) < 1 || Math.abs(p.x - box.x - box.width) < 1) && p.y >= box.y - 1 && p.y <= box.y + box.height + 1;
      if (!on) out.push(`${label(e.source)} → ${label(e.target)} does not reach ${label(id)}`);
    }
  }
  return [...new Set(out)];
}

describe("graph lines", () => {
  for (const slug of ["simple-spa", "graphql-api", "oauth-flow", "soap-service"]) {
    it(`never cross an object they do not join (${slug})`, async () => {
      const graph = new Graph((await bundled.loadApp(slug)).documents.map((d) => d.doc));
      const all = new Set(graph.interfaces.map((i) => i.id));
      const views: Array<[string, GraphViewModel]> = [
        ["overview", overview(graph)],
        ["overview, open", overview(graph, { expanded: all, actors: true, callouts: true })],
        ...graph.workflows.map((w): [string, GraphViewModel] => [`sequence of ${w.name}`, sequence(graph, w.id)]),
        ...graph.states.map((s): [string, GraphViewModel] => [`auth chain of ${s.name}`, authChain(graph, s.id)]),
        ...graph.shapes.map((s): [string, GraphViewModel] => [`data flow of ${s.name}`, dataFlow(graph, s.id)]),
      ];
      for (const id of graph.documents.keys()) for (const depth of [1, 2]) views.push([`focus on ${graph.get(id)?.name}, ${depth}`, focus(graph, id, depth)]);
      const found: string[] = [];
      for (const [name, view] of views) for (const f of await faults(view)) found.push(`${name}: ${f}`);
      expect(found).toEqual([]);
      // Lays out every object's neighbourhood, which takes seconds on a busy machine.
    }, 30_000);
  }

  it("never cross one in frames of several columns, from either side or within a frame", async () => {
    const node = (id: string, parent?: string, frame?: boolean) => ({ id, type: "interaction" as const, family: frame ? ("zone" as const) : ("operation" as const), label: id, parent, frame });
    const inner = Array.from({ length: 30 }, (_, i) => node(`a${i}`, "A"));
    const nodes = [node("left"), node("F", undefined, true), node("A", "F", true), ...inner, node("B", "F", true), ...Array.from({ length: 8 }, (_, i) => node(`b${i}`, "B")), node("c", "F"), node("right")];
    const pairs = [...inner.flatMap((n) => [["left", n.id], [n.id, "right"], [n.id, "b5"]]), ["a0", "a1"], ["a0", "a29"], ["a29", "a0"], ["a3", "a12"], ["c", "a7"], ["b0", "c"], ["left", "B"]];
    const edges = pairs.map(([source, target]) => ({ id: `${source}|${target}`, source: source!, target: target!, kind: "reference" as const, fields: [] }));
    expect(await faults({ nodes, edges, omitted: 0 })).toEqual([]);
  });

  it("never cross one at scale", async () => {
    const graph = new Graph((await scaleFixture()).documents);
    const all = new Set(graph.interfaces.map((i) => i.id));
    expect(await faults(overview(graph, { expanded: all, actors: true, callouts: true }))).toEqual([]);
    expect(await faults(focus(graph, graph.interfaces[0]!.id, 2))).toEqual([]);
  });
});
