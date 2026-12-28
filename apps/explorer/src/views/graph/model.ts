import { typeOfId, type Disposition, type Engagement, type Graph, type Interaction, type ObjectType, type Reference } from "@wasms/core";
import { TYPE_META, type Family } from "../../design/objectTypes";
import { authzMatrix, operationOf, type Cell } from "../../model/describe";

/**
 * What the graph shows, before layout (plan 5.2 and 5.3). Pure, so the
 * selection of nodes and edges is tested without a browser.
 */
export interface VNode {
  id: string;
  type: ObjectType;
  family: Family;
  label: string;
  /** One secondary line: scheme type, Principal, base URL… */
  sub?: string;
  /** Frames (Target Scopes, expanded Interfaces) contain other nodes. */
  parent?: string;
  frame?: boolean;
  /** A frame that gathers objects of one type; it is not an object itself. */
  group?: boolean;
  /** A collapsed Interface: its Interaction count. */
  collapsed?: number;
  unverified?: boolean;
  /** Operation bars. */
  verb?: string;
  target?: string;
  dots?: Array<{ state: string; cell: Cell }>;
  risky?: boolean;
  severity?: string;
  /** Focus mode: hops from the focus. */
  hops?: number;
  /** Focus mode: -1 for objects that refer towards the focus (drawn left), 1 for those it refers to (right). */
  side?: -1 | 0 | 1;
  /** Focus mode: a hub's neighbours that were not followed. */
  more?: number;
  /** Sequence, auth chain and data flow: the column the node is placed in, left to right. */
  column?: number;
  /** A node that is not a document (a Workflow step, a `$session` value): the object it belongs to. */
  ref?: string;
  /** A short tag before the name, such as a step number. */
  badge?: string;
  /** A link in a chain that is missing or does not resolve, or that needs a look. */
  status?: "missing" | "warn";
  /** Why, or a second fact: shown under the name. */
  note?: string;
}

export interface VEdge {
  id: string;
  source: string;
  target: string;
  /** References, plus the order of Workflow steps and values passed between objects. */
  kind: Reference["kind"] | "order" | "flow";
  /** Field names on the source that make this edge. */
  fields: string[];
  /** Always drawn on the edge (the value a step passes on). */
  label?: string;
}

export interface GraphViewModel {
  nodes: VNode[];
  edges: VEdge[];
  /** Objects within the focus depth that were left out to keep the drawing readable. */
  omitted: number;
}

export interface ViewOptions {
  /** Focus mode when set; overview otherwise. */
  focus?: string;
  depth?: number;
  /** Interfaces shown open in the overview. */
  expanded?: ReadonlySet<string>;
  /** Show Controls and Findings (callouts). */
  callouts?: boolean;
  /** Cells this Engagement leaves out are not drawn as untested. */
  engagement?: Engagement;
  /** Show States and the other actors in the overview. */
  actors?: boolean;
}

/** Focus mode draws at most this many nodes, nearest first. */
export const FOCUS_LIMIT = 250;

/**
 * Focus does not walk on through an object with more links than this (an
 * Interface with hundreds of Interactions, the Application). The hub is drawn
 * with a count of what lies beyond; focusing on it shows those.
 */
export const HUB_LIMIT = 30;

/** Interaction `safety` values that get a warning glyph (schemas/core/interaction.json). */
const RISKY = new Set(["destructive", "external-side-effect"]);

export function describeNode(graph: Graph, id: string, cells?: Map<string, Cell>): VNode | undefined {
  const type = typeOfId(id);
  const doc = graph.get(id);
  if (!type || !doc) return undefined;
  const base: VNode = {
    id,
    type,
    family: TYPE_META[type].family,
    label: doc.name,
    unverified: (doc as { provenance?: { verified?: boolean } }).provenance?.verified === false,
  };
  const d = doc as unknown as Record<string, unknown>;
  switch (type) {
    case "targetScope":
      return { ...base, sub: String(d.baseUrl ?? d.urlRegex ?? "") };
    case "interface":
      return { ...base, sub: String(d.protocol ?? "").toUpperCase() };
    case "interaction": {
      const { verb, target } = operationOf(doc as Interaction);
      return { ...base, verb, target, risky: RISKY.has(String(d.safety)), dots: cells && graph.states.map((s) => ({ state: s.id, cell: cells.get(s.id)! })) };
    }
    case "state":
      return { ...base, sub: d.principalRef ? `as ${graph.get(String(d.principalRef))?.name ?? "?"}` : "no Principal" };
    case "principal":
      return { ...base, sub: ((d.roleRefs as string[] | undefined) ?? []).map((r) => graph.get(r)?.name ?? r).join(", ") || "Principal" };
    case "authScheme":
      return { ...base, sub: String(d.type ?? "") };
    case "shape":
      return { ...base, sub: d.kind ? `Shape · ${String(d.kind)}` : "Shape" };
    case "entity":
      return { ...base, sub: "Entity" };
    case "workflow":
      return { ...base, sub: `Workflow · ${((d.steps as unknown[]) ?? []).length} steps` };
    case "control":
      return { ...base, sub: String(d.type ?? "Control") };
    case "technology":
      return { ...base, sub: [d.version, d.category].filter(Boolean).join(" · ") || "Technology" };
    case "engagement":
      return { ...base, sub: "Engagement" };
    case "finding":
      return { ...base, severity: String(d.severity ?? "info"), sub: String(d.status ?? "") };
    default:
      return base;
  }
}

/** The object an id is drawn as: Observations are drawn as their Interaction. */
const drawnAs = (graph: Graph, id: string) => graph.observation(id)?.interaction.id ?? id;

const KIND_RANK: Record<VEdge["kind"], number> = { containment: 0, reference: 1, derived: 2, order: 3, flow: 4 };

interface EdgeOptions {
  /** Draw containment from parent to child (the overview, where containers sit on the left). */
  parentFirst?: boolean;
  skip?(r: Reference): boolean;
}

/**
 * Edges between drawn nodes, one per pair of nodes: references in both
 * directions (a Control naming an Interaction that names the Control) merge
 * into one edge listing every field. Containment shown by nesting is left out.
 */
function edgesBetween(graph: Graph, rep: (id: string) => string | undefined, nested: (child: string, parent: string) => boolean, options: EdgeOptions = {}): VEdge[] {
  const out = new Map<string, VEdge>();
  for (const r of graph.references()) {
    if (!r.resolved || options.skip?.(r)) continue;
    let source = rep(r.from);
    let target = rep(r.to);
    if (!source || !target || source === target) continue;
    if (nested(source, target) || nested(target, source)) continue;
    if (options.parentFirst && r.kind === "containment") [source, target] = [target, source];
    const key = source < target ? `${source}|${target}` : `${target}|${source}`;
    const edge = out.get(key) ?? { id: key, source, target, kind: r.kind, fields: [] };
    if (!edge.fields.includes(r.field)) edge.fields.push(r.field);
    if (KIND_RANK[r.kind] < KIND_RANK[edge.kind]) edge.kind = r.kind;
    out.set(key, edge);
  }
  return [...out.values()];
}

/** Gathers objects of one type into a titled frame: all of them, or in focus mode those in the same column. */
function groupByType(nodes: VNode[], least: number): VNode[] {
  const groups = new Map<string, VNode[]>();
  const keyOf = (n: VNode) => (n.parent || n.frame || n.family === "root" || n.hops === 0 ? undefined : `group:${n.type}${n.hops === undefined ? "" : `:${(n.side ?? 0) * n.hops}`}`);
  for (const n of nodes) {
    const key = keyOf(n);
    if (key) (groups.get(key) ?? groups.set(key, []).get(key)!).push(n);
  }
  const out: VNode[] = [];
  const opened = new Set<string>();
  for (const n of nodes) {
    const key = keyOf(n);
    const members = key ? groups.get(key)! : [];
    if (!key || members.length < least) {
      out.push(n);
      continue;
    }
    if (!opened.has(key)) out.push({ id: key, type: n.type, family: "zone", label: `${TYPE_META[n.type][members.length === 1 ? "label" : "plural"]}`, frame: true, group: true, ...(n.hops === undefined ? {} : { hops: n.hops, side: n.side }) });
    opened.add(key);
    out.push({ ...n, parent: key });
  }
  return out;
}

/** Overview: the Application, Target Scopes as frames, Interfaces collapsed with counts unless opened. */
export function overview(graph: Graph, options: ViewOptions = {}): GraphViewModel {
  const expanded = options.expanded ?? new Set<string>();
  const nodes = new Map<string, VNode>();
  const add = (n: VNode | undefined) => n && nodes.set(n.id, n);
  const cells = new Map(authzMatrix(graph, options.engagement).map((r) => [r.interaction.id, r.cells]));
  if (graph.application) add(describeNode(graph, graph.application.id));
  for (const scope of graph.targetScopes) add({ ...describeNode(graph, scope.id)!, frame: true });
  for (const iface of graph.interfaces) {
    const interactions = graph.interactionsOf(iface.id);
    const open = expanded.has(iface.id) && interactions.length > 0;
    const parent = nodes.has(iface.targetScopeRef) ? iface.targetScopeRef : undefined;
    add({ ...describeNode(graph, iface.id)!, parent, frame: open, collapsed: open ? undefined : interactions.length });
    if (open) for (const i of interactions) add({ ...describeNode(graph, i.id, cells.get(i.id))!, parent: iface.id });
  }
  if (options.actors) for (const t of ["state", "principal", "role", "authScheme", "context"] as const) for (const d of graph.all(t)) add(describeNode(graph, d.id));
  if (options.callouts) for (const t of ["control", "finding"] as const) for (const d of graph.all(t)) add(describeNode(graph, d.id));
  // A hidden Interaction is drawn as its collapsed Interface.
  const rep = (id: string): string | undefined => {
    const drawn = drawnAs(graph, id);
    if (nodes.has(drawn)) return drawn;
    if (typeOfId(drawn) === "interaction") {
      const iface = (graph.get(drawn) as Interaction).interfaceRef;
      return nodes.has(iface) ? iface : undefined;
    }
    return undefined;
  };
  const nested = (child: string, parent: string) => {
    for (let n = nodes.get(child)?.parent; n; n = nodes.get(n)?.parent) if (n === parent) return true;
    return false;
  };
  // The overview stays readable without two kinds of edge: Observation → State (each operation bar's
  // dots show those) and "belongs to this Application" from everything but Target Scopes.
  const appId = graph.application?.id;
  const skip = (r: Reference) => (r.field === "stateRef" && typeOfId(r.from) === "observation") || (r.to === appId && r.kind === "containment" && typeOfId(r.from) !== "targetScope");
  return { nodes: groupByType([...nodes.values()], 1), edges: edgesBetween(graph, rep, nested, { parentFirst: true, skip }), omitted: 0 };
}

/** Focus: an object and everything within `depth` hops, over every edge kind, in both directions. */
export function focus(graph: Graph, id: string, depth = 1, engagement?: Engagement): GraphViewModel {
  const start = drawnAs(graph, id);
  if (!graph.has(start)) return { nodes: [], edges: [], omitted: 0 };
  const hops = new Map<string, number>([[start, 0]]);
  const side = new Map<string, -1 | 0 | 1>([[start, 0]]);
  const more = new Map<string, number>();
  let frontier = [start];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    for (const current of frontier) {
      // An Interaction's Observations are part of it: follow their edges too.
      const ids = [current, ...(typeOfId(current) === "interaction" ? ((graph.get(current) as Interaction).observations ?? []).map((o) => o.id) : [])];
      for (const from of ids) {
        const { incoming, outgoing } = graph.edgesOf(from);
        const reached: Array<[string, -1 | 1]> = [...incoming.map((e): [string, -1] => [e.from, -1]), ...outgoing.filter((e) => e.resolved).map((e): [string, 1] => [e.to, 1])];
        if (current !== start && reached.length > HUB_LIMIT) {
          const beyond = new Set(reached.map(([r]) => drawnAs(graph, r)).filter((r) => !hops.has(r)));
          if (beyond.size) more.set(current, (more.get(current) ?? 0) + beyond.size);
          continue;
        }
        for (const [r, direction] of reached) {
          const other = drawnAs(graph, r);
          if (!hops.has(other) && graph.has(other)) {
            hops.set(other, d);
            // Further hops stay on the side of the first hop that reached them.
            side.set(other, d === 1 ? direction : (side.get(current) ?? direction));
            next.push(other);
          }
        }
      }
    }
    frontier = next;
  }
  const ordered = [...hops].sort((a, b) => a[1] - b[1]);
  const kept = ordered.slice(0, FOCUS_LIMIT);
  const cells = new Map(authzMatrix(graph, engagement).map((r) => [r.interaction.id, r.cells]));
  const nodes = kept.map(([n, h]) => ({ ...describeNode(graph, n, cells.get(n))!, hops: h, side: side.get(n), more: more.get(n) }));
  const drawn = new Set(nodes.map((n) => n.id));
  const rep = (x: string) => {
    const d = drawnAs(graph, x);
    return drawn.has(d) ? d : undefined;
  };
  return { nodes: groupByType(nodes, 2), edges: edgesBetween(graph, rep, () => false), omitted: ordered.length - kept.length };
}

/** The disposition colour class of a dot: the most permissive result when a State saw several (an allowed request matters most). */
const ORDER: Disposition[] = ["allowed", "partial", "redirected", "other", "error", "rate-limited", "blocked", "invalid", "not-found", "unauthenticated", "denied"];
export function dotClass(cell: Cell): string {
  if (cell.kind === "untested") return "d-untested";
  if (cell.kind === "not-applicable" || cell.kind === "out-of-scope") return "d-na";
  const known = cell.dispositions.filter((d): d is Disposition => !!d);
  if (!known.length) return "d-none";
  return `d-${known.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))[0]}`;
}
