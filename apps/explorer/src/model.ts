import {
  Graph,
  lintGraph,
  type GraphqlRepresentation,
  type Interaction,
  type LintFinding,
  type SoapRepresentation,
  type WebsocketRepresentation,
} from "@wasms/core";

export interface LoadedModel {
  label: string;
  graph: Graph;
  lint: LintFinding[];
}

export interface GraphNode {
  id: string;
  label: string;
  kind: "application" | "target" | "interface" | "interaction" | "state" | "control";
  subtitle: string;
  x: number;
  y: number;
  data: unknown;
}

export interface GraphEdge {
  from: string;
  to: string;
}

export class GraphLoadError extends Error {}

/** Build a model from parsed JSON files. Evidence exchanges and non-WASMS files are skipped. */
export function modelFrom(label: string, documents: unknown[]): LoadedModel {
  const docs = documents.filter((d): d is { id: string } => !!d && typeof d === "object" && typeof (d as { id?: unknown }).id === "string");
  const graph = new Graph(docs as never);
  if (!graph.application) throw new GraphLoadError("No Application document (app_…) among the loaded files.");
  return { label, graph, lint: lintGraph(graph) };
}

/** One-line summary of what an Interaction is, per protocol. */
export function interactionSummary(interaction: Interaction): string {
  const rep = interaction.representation as unknown as Record<string, unknown>;
  switch (interaction.protocol) {
    case "rest":
    case "document":
      return `${rep.method} ${rep.path}`;
    case "graphql": {
      const g = rep as unknown as GraphqlRepresentation;
      return `${g.operationType} ${g.operationName ?? "(persisted)"}`;
    }
    case "soap":
      return `SOAP ${(rep as unknown as SoapRepresentation).operation}`;
    case "websocket": {
      const w = rep as unknown as WebsocketRepresentation;
      return `WS ${w.direction} ${w.messageName}`;
    }
    default:
      return interaction.protocol;
  }
}

export function buildDiagram(graph: Graph): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const app = graph.application!;
  const nodes: GraphNode[] = [{ id: app.id, label: app.name, kind: "application", subtitle: "Application", x: 40, y: 220, data: app }];
  const edges: GraphEdge[] = [];
  let left = 0;
  for (const scope of graph.targetScopes) {
    nodes.push({ id: scope.id, label: scope.name, kind: "target", subtitle: scope.baseUrl ?? scope.urlRegex, x: 300, y: 30 + left++ * 96, data: scope });
    edges.push({ from: app.id, to: scope.id });
  }
  for (const control of graph.controls) {
    nodes.push({ id: control.id, label: control.name, kind: "control", subtitle: `${control.type}${control.technology ? ` · ${control.technology}` : ""}`, x: 300, y: 30 + left++ * 96, data: control });
    edges.push({ from: app.id, to: control.id });
  }
  let row = 0;
  graph.interfaces.forEach((iface, index) => {
    nodes.push({ id: iface.id, label: iface.name, kind: "interface", subtitle: iface.protocol.toUpperCase(), x: 620, y: 30 + index * 110, data: iface });
    edges.push({ from: iface.targetScopeRef, to: iface.id });
    for (const interaction of graph.interactionsOf(iface.id)) {
      nodes.push({ id: interaction.id, label: interaction.name, kind: "interaction", subtitle: interactionSummary(interaction), x: 900, y: 30 + row++ * 84, data: interaction });
      edges.push({ from: iface.id, to: interaction.id });
    }
  });
  graph.states.forEach((state, index) => {
    nodes.push({ id: state.id, label: state.name, kind: "state", subtitle: state.principalRef ? "Signed-in State" : "No Principal", x: 1180, y: 30 + index * 96, data: state });
  });
  return { nodes, edges };
}

export type Cell = { kind: "observed"; dispositions: string[]; observationIds: string[] } | { kind: "untested" } | { kind: "not-applicable" };

/** Authorization matrix: Interaction rows x State columns. */
export function authzMatrix(graph: Graph): Array<{ interaction: Interaction; cells: Map<string, Cell> }> {
  return graph.interactions.map((interaction) => {
    const iface = graph.interfaceOf(interaction);
    const applicable = new Set(iface ? graph.applicableStates(iface).map((s) => s.id) : []);
    const cells = new Map<string, Cell>();
    for (const state of graph.states) {
      const obs = (interaction.observations ?? []).filter((o) => o.stateRef === state.id);
      if (obs.length) cells.set(state.id, { kind: "observed", dispositions: obs.map((o) => o.disposition ?? "?"), observationIds: obs.map((o) => o.id) });
      else cells.set(state.id, applicable.has(state.id) ? { kind: "untested" } : { kind: "not-applicable" });
    }
    return { interaction, cells };
  });
}
