import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import type { GraphViewModel, VNode } from "./model";

/** Drawn size of each node form (plan 5.2). Frames are sized by the layout. */
export function sizeOf(node: VNode): { width: number; height: number } {
  if (node.collapsed !== undefined) return { width: 240, height: 44 };
  switch (node.family) {
    case "operation":
      return { width: 280, height: 30 };
    case "callout":
      return { width: 190, height: 38 };
    case "root":
      return { width: 220, height: 46 };
    default:
      // Room for a third line: a chain node's note, or a lens's.
      return { width: node.note || node.sub ? 230 : 210, height: node.note ? 62 : 46 };
  }
}

export interface Positioned {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Relative to this frame when set. */
  parent?: string;
}

/** Space beside every column in a frame, wide enough for lines to pass. */
export const GUTTER = 20;
const ROW_GAP = 8;
/** A frame's title, with a lane for lines under it. */
const TITLE = 38;
export const LANE = 33;
const LABEL_CHAR = 6.5;

/** The id of the ELK edge a drawn edge follows. Labelled edges have one each, so ELK makes room for every label. */
export const elkEdgeId = (from: string, to: string, label?: string) => `${from}>${to}${label ? `:${label}` : ""}`;

/** Places a frame's contents in columns, in order, near a chosen width-to-height ratio. */
function pack(frame: ElkNode, ratio: number): void {
  const children = frame.children!;
  const arrange = (count: number) => {
    const total = children.reduce((n, c) => n + c.height! + ROW_GAP, 0);
    const columns: ElkNode[][] = [[]];
    let height = 0;
    for (const c of children) {
      if (height && height + c.height! / 2 > total / count && columns.length < count) {
        columns.push([]);
        height = 0;
      }
      columns.at(-1)!.push(c);
      height += c.height! + ROW_GAP;
    }
    const width = GUTTER + columns.reduce((n, col) => n + Math.max(...col.map((c) => c.width!)) + GUTTER, 0);
    return { columns, width, height: TITLE + Math.max(...columns.map((col) => col.reduce((n, c) => n + c.height! + ROW_GAP, 0))) + ROW_GAP };
  };
  const off = (a: { width: number; height: number }) => Math.abs(Math.log(a.width / a.height / ratio));
  let best = arrange(1);
  // More columns only make the frame wider, so stop once that no longer helps.
  for (let count = 2; count <= children.length; count++) {
    const next = arrange(count);
    if (off(next) >= off(best)) break;
    best = next;
  }
  let x = GUTTER;
  for (const column of best.columns) {
    let y = TITLE;
    for (const c of column) {
      Object.assign(c, { x, y });
      y += c.height! + ROW_GAP;
    }
    x += Math.max(...column.map((c) => c.width!)) + GUTTER;
  }
  Object.assign(frame, { width: best.width, height: best.height });
}

/**
 * The ELK input for a view. The top level is layered, left to right, with
 * lines routed around objects. A frame's contents (Interfaces in a Target
 * Scope, Interactions in an Interface, objects of one type) are placed here,
 * in columns, and ELK keeps them; edges into a frame count, for layout, as
 * edges to its outermost frame. routes.ts draws them on to the real node.
 */
export function toElk(view: GraphViewModel): ElkNode {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const top = (id: string) => {
    let n = byId.get(id);
    while (n?.parent && byId.has(n.parent)) n = byId.get(n.parent);
    return n?.id ?? id;
  };
  const elk = new Map<string, ElkNode>();
  // Focus mode places nodes in columns by hop, referrers on the left and referenced objects on the
  // right. Partitions must not be negative, so they start at the deepest hop on the left.
  // Sequence, auth chain and data flow give each node its column.
  const partitioned = view.nodes.some((n) => n.hops !== undefined || n.column !== undefined);
  const deepest = Math.max(0, ...view.nodes.map((n) => n.hops ?? 0));
  for (const n of view.nodes) {
    const partition = partitioned ? { "elk.partitioning.partition": String(n.column ?? deepest + (n.side ?? 0) * (n.hops ?? 0)) } : undefined;
    elk.set(
      n.id,
      n.frame
        ? { id: n.id, children: [], layoutOptions: { ...partition, "elk.algorithm": "fixed", "elk.nodeSize.fixedGraphSize": "true" } }
        : { id: n.id, ...sizeOf(n), layoutOptions: partition },
    );
  }
  // Edges arrive in drawing direction (the overview already points containment from parent to child).
  const edges = new Map<string, ElkExtendedEdge>();
  for (const e of view.edges) {
    const [from, to] = [top(e.source), top(e.target)];
    if (from === to) continue;
    const id = elkEdgeId(from, to, e.label);
    if (!edges.has(id)) edges.set(id, { id, sources: [from], targets: [to], ...(e.label ? { labels: [{ id: `label:${id}`, text: e.label, width: Math.round(e.label.length * LABEL_CHAR + 12), height: 18, layoutOptions: { "elk.edgeLabels.inline": "true" } }] } : {}) });
  }
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "18",
      "elk.spacing.edgeNode": "14",
      "elk.layered.spacing.nodeNodeBetweenLayers": "48",
      "elk.layered.spacing.edgeNodeBetweenLayers": "20",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      // Model order keeps the overview in document order; in focus mode it costs seconds at scale
      // (a 250-node neighbourhood took 47 s with it, 0.3 s without), so focus drops it.
      ...(partitioned ? { "elk.partitioning.activate": "true", "elk.layered.thoroughness": "1" } : { "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES" }),
    },
    children: [],
    edges: [...edges.values()],
  };
  for (const n of view.nodes) {
    const parent = n.parent ? elk.get(n.parent) : undefined;
    (parent?.children ?? root.children!).push(elk.get(n.id)!);
  }
  // Inner frames first: a frame is as large as its contents. One with nothing in it still needs a size.
  const size = (e: ElkNode) => {
    if (!e.children) return;
    e.children.forEach(size);
    if (e.children.length) pack(e, byId.get(e.id)!.group ? 0.6 : 1.6);
    else Object.assign(e, { width: 240, height: 44 });
  };
  root.children!.forEach(size);
  return root;
}

/** Flattens ELK's result into positions; child positions stay relative to their frame, as React Flow expects. */
export function fromElk(result: ElkNode): Positioned[] {
  const out: Positioned[] = [];
  const visit = (node: ElkNode, parent?: string) => {
    for (const child of node.children ?? []) {
      out.push({ id: child.id, x: child.x ?? 0, y: child.y ?? 0, width: child.width ?? 0, height: child.height ?? 0, parent });
      visit(child, child.id);
    }
  };
  visit(result);
  return out;
}
