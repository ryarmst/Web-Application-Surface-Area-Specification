import type { ElkNode } from "elkjs/lib/elk-api";
import { elkEdgeId, GUTTER, LANE, type Positioned } from "./layout";
import type { GraphViewModel } from "./model";

export interface Point {
  x: number;
  y: number;
}
export interface Route {
  points: Point[];
  /** Centre of the edge's label. */
  label: Point;
}
interface Box extends Point {
  width: number;
  height: number;
}
type Side = "left" | "right";

/** Absolute boxes of every placed node. */
export function absoluteBoxes(positions: Positioned[]): Map<string, Box> {
  const byId = new Map(positions.map((p) => [p.id, p]));
  const out = new Map<string, Box>();
  const place = (p: Positioned): Box => {
    const known = out.get(p.id);
    if (known) return known;
    const parent = p.parent ? byId.get(p.parent) : undefined;
    const at = parent ? place(parent) : { x: 0, y: 0 };
    const box = { x: at.x + p.x, y: at.y + p.y, width: p.width, height: p.height };
    out.set(p.id, box);
    return box;
  };
  for (const p of positions) place(p);
  return out;
}

const centre = (b: Box) => b.y + b.height / 2;
const edgeX = (b: Box, side: Side) => (side === "left" ? b.x : b.x + b.width);

/** Drops repeated points and points on a straight line between their neighbours. */
function simplify(points: Point[]): Point[] {
  const same = (a: number, b: number) => Math.abs(a - b) < 0.5;
  const out: Point[] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && same(last.x, p.x) && same(last.y, p.y)) continue;
    const before = out.at(-2);
    if (last && before && ((same(before.x, last.x) && same(last.x, p.x)) || (same(before.y, last.y) && same(last.y, p.y)))) out.pop();
    out.push(p);
  }
  return out;
}

/** The middle of the longest horizontal stretch: where a label has most room. */
function middle(points: Point[]): Point {
  let best = { length: -1, at: points[0] ?? { x: 0, y: 0 } };
  points.slice(1).forEach((p, i) => {
    const from = points[i]!;
    const length = Math.abs(p.x - from.x);
    if (length > best.length) best = { length, at: { x: (p.x + from.x) / 2, y: (p.y + from.y) / 2 } };
  });
  return best.at;
}

/**
 * The line of every edge, drawn so that it never crosses an object it does not
 * join. Between the outermost objects ELK's own routes are used. Inside a frame
 * the contents stand in columns, which leaves clear ways between them: a lane
 * under the frame's title and a gutter on each side of every column.
 */
export function routeEdges(view: GraphViewModel, positions: Positioned[], result: ElkNode): Map<string, Route> {
  const boxes = absoluteBoxes(positions);
  const parentOf = new Map(positions.map((p) => [p.id, p.parent]));
  const columns = new Map<string, number[]>();
  for (const p of positions) {
    if (!p.parent) continue;
    const x = boxes.get(p.id)!.x;
    const xs = columns.get(p.parent) ?? columns.set(p.parent, []).get(p.parent)!;
    if (!xs.includes(x)) xs.push(x);
  }
  for (const xs of columns.values()) xs.sort((a, b) => a - b);
  const elkEdges = new Map((result.edges ?? []).map((e) => [e.id, e]));

  /** From the outermost frame down to the node itself. */
  const chainOf = (id: string): string[] => {
    const out = [id];
    for (let p = parentOf.get(id); p; p = parentOf.get(p)) out.unshift(p);
    return out;
  };
  const columnOf = (id: string) => columns.get(parentOf.get(id)!)!.indexOf(boxes.get(id)!.x);
  const outermost = (id: string, side: Side) => columnOf(id) === (side === "left" ? 0 : columns.get(parentOf.get(id)!)!.length - 1);
  /** The gutter beside a node, in its frame. */
  const gutter = (id: string, side: Side) => {
    const frame = boxes.get(parentOf.get(id)!)!;
    const xs = columns.get(parentOf.get(id)!)!;
    const at = columnOf(id);
    if (side === "left") return xs[at]! - GUTTER / 2;
    return at === xs.length - 1 ? frame.x + frame.width - GUTTER / 2 : xs[at + 1]! - GUTTER / 2;
  };
  const lane = (frame: string) => boxes.get(frame)!.y + LANE;
  /** The height at which a line should enter `chain[0]` to go on to the last of the chain with fewest bends. */
  const entry = (chain: string[], side: Side): number => {
    for (const id of chain.slice(1)) if (!outermost(id, side)) return lane(parentOf.get(id)!);
    return centre(boxes.get(chain.at(-1)!)!);
  };
  /** From the border of `chain[0]`, at height `y`, to the last of the chain. */
  const enter = (chain: string[], side: Side, y: number): Point[] => {
    const out = [{ x: edgeX(boxes.get(chain[0]!)!, side), y }];
    let at = y;
    for (let i = 1; i < chain.length; i++) {
      const id = chain[i]!;
      const frame = parentOf.get(id)!;
      const border = boxes.get(frame)!;
      const next = entry(chain.slice(i), side);
      const margin = side === "left" ? border.x + GUTTER / 2 : border.x + border.width - GUTTER / 2;
      const beside = gutter(id, side);
      out.push({ x: margin, y: at });
      if (!outermost(id, side)) out.push({ x: margin, y: lane(frame) }, { x: beside, y: lane(frame) });
      out.push({ x: beside, y: next }, { x: edgeX(boxes.get(id)!, side), y: next });
      at = next;
    }
    return out;
  };

  const out = new Map<string, Route>();
  for (const e of view.edges) {
    if (!boxes.has(e.source) || !boxes.has(e.target)) continue;
    const from = chainOf(e.source);
    const to = chainOf(e.target);
    let points: Point[];
    let label: Point | undefined;
    if (from[0] !== to[0]) {
      const edge = elkEdges.get(elkEdgeId(from[0]!, to[0]!, e.label));
      const section = edge?.sections?.[0];
      if (!section) continue;
      const path = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint];
      const sideOf = (id: string, p: Point): Side => (p.x <= boxes.get(id)!.x + boxes.get(id)!.width / 2 ? "left" : "right");
      const start = path[0]!;
      const end = path.at(-1)!;
      points = [...enter(from, sideOf(from[0]!, start), start.y).reverse(), ...path, ...enter(to, sideOf(to[0]!, end), end.y)];
      const l = edge!.labels?.[0];
      if (l?.x !== undefined && l.y !== undefined) label = { x: l.x + (l.width ?? 0) / 2, y: l.y + (l.height ?? 0) / 2 };
    } else {
      // Both ends are in one frame: leave each through the gutter beside it.
      let shared = 0;
      while (from[shared + 1] !== undefined && from[shared + 1] === to[shared + 1]) shared++;
      const a = from.slice(shared + 1);
      const b = to.slice(shared + 1);
      if (!a.length || !b.length) continue;
      const step = columnOf(b[0]!) - columnOf(a[0]!);
      const sides: [Side, Side] = step === 1 ? ["right", "left"] : step === -1 ? ["left", "right"] : ["left", "left"];
      const [ya, yb] = [entry(a, sides[0]), entry(b, sides[1])];
      const [xa, xb] = [gutter(a[0]!, sides[0]), gutter(b[0]!, sides[1])];
      const across = xa === xb ? [] : [{ x: xa, y: lane(from[shared]!) }, { x: xb, y: lane(from[shared]!) }];
      points = [...enter(a, sides[0], ya).reverse(), { x: xa, y: ya }, ...across, { x: xb, y: yb }, ...enter(b, sides[1], yb)];
    }
    points = simplify(points);
    out.set(e.id, { points, label: label ?? middle(points) });
  }
  return out;
}

/** SVG path of a route, with rounded corners. */
export function routePath(points: Point[], radius = 6): string {
  if (!points.length) return "";
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const before = Math.hypot(b.x - a.x, b.y - a.y);
    const after = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, before / 2, after / 2);
    d += ` L ${b.x + ((a.x - b.x) / before) * r} ${b.y + ((a.y - b.y) / before) * r} Q ${b.x} ${b.y} ${b.x + ((c.x - b.x) / after) * r} ${b.y + ((c.y - b.y) / after) * r}`;
  }
  const last = points.at(-1)!;
  return `${d} L ${last.x} ${last.y}`;
}
