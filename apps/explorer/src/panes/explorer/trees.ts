import { typeOfId, type Graph, type Interaction, type LintFinding, type ObjectType, type TargetScope } from "@wasms/core";
import { TYPE_META } from "../../design/objectTypes";
import { interactionSummary, operationOf } from "../../model/describe";

/** A row of the Model Explorer. Leaves name an object; branches group them. */
export interface TreeNode {
  key: string;
  label: string;
  /** The object this row stands for, if any (Target Scopes and Interfaces are both branch and object). */
  id?: string;
  /** Shown for branches without an object. */
  type?: ObjectType;
  hint?: string;
  /** A Target Scope's host, always shown beside its name; the hint holds its full base URL. */
  host?: string;
  children?: TreeNode[];
}

export type Grouping = "site" | "type" | "review";

const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, undefined, { numeric: true });

const leaf = (id: string, label: string | undefined, hint = ""): TreeNode => ({ key: id, id, label: label || id, hint });

/** A Target Scope's base URL and its host, with the port where one is given. */
function address(scope: TargetScope): Pick<TreeNode, "hint" | "host"> {
  const hint = scope.baseUrl ?? "";
  return { hint, host: URL.canParse(hint) ? new URL(hint).host : undefined };
}

/** Type groups of the "By type" grouping (plan 4.2). */
const TYPE_GROUPS: Array<{ key: string; label: string; types: ObjectType[] }> = [
  { key: "surface", label: "Surface", types: ["application", "targetScope", "interface", "interaction"] },
  { key: "actors", label: "Actors", types: ["principal", "role", "state", "authScheme", "context"] },
  { key: "workflows", label: "Workflows", types: ["workflow"] },
  { key: "data", label: "Data", types: ["shape", "entity"] },
  { key: "controls", label: "Controls", types: ["control"] },
  { key: "technologies", label: "Technologies", types: ["technology"] },
  { key: "findings", label: "Findings", types: ["finding"] },
  { key: "engagements", label: "Engagements", types: ["engagement"] },
];

/** Every object, by group and type. A group of one type lists its objects directly. */
export function typeTree(graph: Graph): TreeNode[] {
  const typeNode = (type: ObjectType): TreeNode => ({
    key: `type:${type}`,
    label: TYPE_META[type].plural,
    type,
    children: graph
      .all(type)
      .map((d) => leaf(d.id, d.name, type === "interaction" ? interactionSummary(d as Interaction) : ""))
      .map((n) => (type === "targetScope" ? { ...n, ...address(graph.get(n.id!) as TargetScope) } : n))
      .sort(byName),
  });
  return TYPE_GROUPS.map((group): TreeNode => {
    const types = group.types.map(typeNode).filter((n) => n.children!.length);
    if (group.types.length === 1) return { ...(types[0] ?? { children: [] }), key: `group:${group.key}`, label: group.label };
    return { key: `group:${group.key}`, label: group.label, type: group.types[0], children: types };
  }).filter((n) => n.children?.length);
}

/**
 * Target Scope → Interface → group → path segments → Interaction (plan 4.2).
 * Operations without a path (GraphQL, SOAP, WebSocket) sit directly under their group.
 */
export function siteTree(graph: Graph): TreeNode[] {
  const interfaceNode = (ifaceId: string, name: string, interactions: Interaction[]): TreeNode => {
    const groups = new Map<string, Interaction[]>();
    for (const i of interactions) (groups.get(i.group ?? "") ?? groups.set(i.group ?? "", []).get(i.group ?? "")!).push(i);
    const children: TreeNode[] = [];
    for (const [group, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const paths = pathTree(`${ifaceId}:${group}`, list);
      if (group) children.push({ key: `${ifaceId}:g:${group}`, label: group, children: paths });
      else children.push(...paths);
    }
    return { key: ifaceId, id: ifaceId, label: name, children };
  };
  const scopes: TreeNode[] = graph.targetScopes
    .map((scope) => ({
      key: scope.id,
      id: scope.id,
      label: scope.name,
      ...address(scope),
      children: graph
        .interfacesOn(scope.id)
        .map((iface) => interfaceNode(iface.id, iface.name, graph.interactionsOf(iface.id)))
        .sort(byName),
    }))
    .sort(byName);
  // Interfaces whose Target Scope is missing still appear.
  const placed = new Set(scopes.flatMap((s) => s.children!.map((c) => c.id)));
  const orphans = graph.interfaces.filter((i) => !placed.has(i.id));
  if (orphans.length) scopes.push({ key: "orphans", label: "No Target Scope", type: "interface", children: orphans.map((i) => interfaceNode(i.id, i.name, graph.interactionsOf(i.id))) });
  return scopes;
}

/**
 * Folders for path segments, Interactions as leaves. An Interaction sits in
 * the folder for its own path when other Interactions live below that path,
 * so `POST /orders` and `GET /orders/{orderId}` share the `/orders` folder.
 */
function pathTree(prefix: string, interactions: Interaction[]): TreeNode[] {
  const root: TreeNode = { key: prefix, label: "", children: [] };
  const ops = interactions.map((interaction) => {
    const { verb, target } = operationOf(interaction);
    return { interaction, verb, target, segments: target.startsWith("/") ? target.split("/").filter(Boolean) : [] };
  });
  const folder = (segments: string[]) => {
    let node = root;
    for (const segment of segments) {
      const key = `${node.key}/${segment}`;
      let next = node.children!.find((c) => c.key === key && !c.id);
      if (!next) node.children!.push((next = { key, label: `/${segment}`, children: [] }));
      node = next;
    }
    return node;
  };
  // Folders first, for every path's parent segments; then each leaf goes into its own path's folder if one exists.
  for (const op of ops) folder(op.segments.slice(0, -1));
  const exists = (segments: string[]) => {
    let node: TreeNode | undefined = root;
    for (const segment of segments) node = node?.children!.find((c) => c.key === `${node!.key}/${segment}` && !c.id);
    return !!node && segments.length > 0;
  };
  for (const { interaction, verb, target, segments } of ops) {
    const home = exists(segments) ? folder(segments) : folder(segments.slice(0, -1));
    home.children!.push(leaf(interaction.id, interaction.name, `${verb} ${target}`));
  }
  const sort = (n: TreeNode) => {
    n.children?.sort((a, b) => Number(!!a.id) - Number(!!b.id) || byName(a, b));
    n.children?.forEach(sort);
  };
  sort(root);
  return collapse(root).children!;
}

/** Folds single-child folder chains into one row ("/api/v1" rather than "/api" → "/v1"). */
function collapse(node: TreeNode): TreeNode {
  if (!node.children) return node;
  node.children = node.children.map(collapse);
  if (node.label && !node.id && node.children.length === 1 && !node.children[0]!.id) {
    const only = node.children[0]!;
    return { ...only, label: node.label + only.label };
  }
  return node;
}

/** What still needs attention: unverified provenance and validation results. */
export function reviewTree(graph: Graph, validation: Map<string, LintFinding[]>): TreeNode[] {
  const sections: TreeNode[] = [];
  const add = (key: string, label: string, children: TreeNode[]) => children.length && sections.push({ key, label, children: children.sort(byName) });
  const unverified: TreeNode[] = [];
  for (const [id, { doc }] of graph.documents) {
    const type = typeOfId(id);
    if ((doc as { provenance?: { verified?: boolean } }).provenance?.verified === false) unverified.push(leaf(id, doc.name ?? id, type ? TYPE_META[type].label : ""));
  }
  add("review:unverified", "Unverified provenance", unverified);
  const errors: TreeNode[] = [];
  const warnings: TreeNode[] = [];
  for (const [id, findings] of validation) {
    if (!graph.has(id)) continue;
    const doc = graph.get(id);
    const node = leaf(id, doc?.name ?? id, `${findings.length} result${findings.length === 1 ? "" : "s"}`);
    (findings.some((f) => f.level === "error") ? errors : warnings).push(node);
  }
  add("review:errors", "Validation errors", errors);
  add("review:warnings", "Validation warnings", warnings);
  return sections;
}

/** Number of object rows under a node. */
export function countLeaves(node: TreeNode): number {
  if (!node.children) return node.id ? 1 : 0;
  return node.children.reduce((n, c) => n + countLeaves(c), 0);
}

/** Keeps rows whose label, hint or id contains the text, and the branches leading to them. */
export function filterTree(nodes: TreeNode[], text: string): TreeNode[] {
  const q = text.trim().toLowerCase();
  if (!q) return nodes;
  const matches = (n: TreeNode) => n.label.toLowerCase().includes(q) || !!n.hint?.toLowerCase().includes(q) || !!n.id?.toLowerCase().includes(q);
  const out: TreeNode[] = [];
  for (const n of nodes) {
    if (matches(n)) out.push(n);
    else if (n.children) {
      const children = filterTree(n.children, q);
      if (children.length) out.push({ ...n, children });
    }
  }
  return out;
}

/** Keys of the branches above every row for an object, so the selection can be revealed. */
export function ancestorsOf(nodes: TreeNode[], id: string): string[] {
  const path: string[] = [];
  const visit = (list: TreeNode[], trail: string[]): boolean => {
    for (const n of list) {
      if (n.id === id) {
        path.push(...trail);
        return true;
      }
      if (n.children && visit(n.children, [...trail, n.key])) return true;
    }
    return false;
  };
  visit(nodes, []);
  return path;
}

export interface FlatRow {
  node: TreeNode;
  depth: number;
  expanded: boolean;
  count: number;
}

/** The visible rows, in order, for a virtualised list. */
export function flatten(nodes: TreeNode[], expanded: Set<string>, forceOpen: boolean, depth = 0, out: FlatRow[] = []): FlatRow[] {
  for (const node of nodes) {
    const open = !!node.children && (forceOpen || expanded.has(node.key));
    out.push({ node, depth, expanded: open, count: node.children ? countLeaves(node) : 0 });
    if (open) flatten(node.children!, expanded, forceOpen, depth + 1, out);
  }
  return out;
}
