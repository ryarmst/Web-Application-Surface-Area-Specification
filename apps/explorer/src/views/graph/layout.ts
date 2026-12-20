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

const FRAME_PADDING = "[top=36,left=12,bottom=12,right=12]";

/**
 * The ELK input for a view. The top level is layered, left to right. A
 * frame's contents (Interfaces in a Target Scope, Interactions in an
 * Interface) do not link to each other, so they are packed into a roughly
 * square grid; edges into a frame count, for layout, as edges to its
 * outermost frame. React Flow still draws them to the real node.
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
        ? { id: n.id, children: [], layoutOptions: { "elk.algorithm": "rectpacking", "elk.padding": FRAME_PADDING, "elk.spacing.nodeNode": "8", "elk.aspectRatio": "1.6" } }
        : { id: n.id, ...sizeOf(n), layoutOptions: partition },
    );
  }
  // Edges arrive in drawing direction (the overview already points containment from parent to child).
  const edges = new Map<string, ElkExtendedEdge>();
  for (const e of view.edges) {
    const [from, to] = [top(e.source), top(e.target)];
    if (from === to) continue;
    const id = `${from}>${to}`;
    if (!edges.has(id)) edges.set(id, { id, sources: [from], targets: [to] });
  }
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.spacing.nodeNode": "14",
      // Views of one object label their edges: the columns leave room for the longest label (about 6.5 px a character).
      "elk.layered.spacing.nodeNodeBetweenLayers": view.nodes.some((n) => n.column !== undefined) ? String(Math.round(Math.min(260, Math.max(90, Math.max(0, ...view.edges.map((e) => e.label?.length ?? 0)) * 6.5 + 40)))) : "56",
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
  // A frame with nothing in it still needs a size.
  for (const n of view.nodes) {
    const e = elk.get(n.id)!;
    if (n.frame && !e.children!.length) Object.assign(e, { width: 240, height: 44 });
  }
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
