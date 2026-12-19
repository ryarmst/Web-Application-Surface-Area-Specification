import {
  effectiveMethod,
  typeOfId,
  type Disposition,
  type Graph,
  type GraphqlRepresentation,
  type Interaction,
  type ObjectType,
  type SoapRepresentation,
  type WebsocketRepresentation,
} from "@wasms/core";

/** Display name of any object, falling back to its id. Observations are named inside their Interaction. */
export function nameOf(graph: Graph, id: string): string {
  const doc = graph.get(id) as { name?: string } | undefined;
  if (doc?.name) return doc.name;
  const obs = graph.observation(id);
  if (obs) return obs.observation.name ?? `Observation on ${obs.interaction.name}`;
  return id;
}

/** The object behind an id, including Observations nested in Interactions. */
export function objectOf(graph: Graph, id: string): Record<string, unknown> | undefined {
  return (graph.get(id) ?? graph.observation(id)?.observation) as Record<string, unknown> | undefined;
}

export function typeOf(id: string): ObjectType | undefined {
  return typeOfId(id);
}

/** Method (or operation kind) and target for an Interaction, per protocol. */
export function operationOf(interaction: Interaction): { verb: string; target: string } {
  const rep = interaction.representation as unknown as Record<string, unknown>;
  switch (interaction.protocol) {
    case "rest":
    case "document":
      return { verb: String(rep.method ?? effectiveMethod(interaction) ?? ""), target: String(rep.path ?? "") };
    case "graphql": {
      const g = rep as unknown as GraphqlRepresentation;
      return { verb: g.operationType ?? "graphql", target: g.operationName ?? "(persisted)" };
    }
    case "soap":
      return { verb: "SOAP", target: (rep as unknown as SoapRepresentation).operation };
    case "websocket": {
      const w = rep as unknown as WebsocketRepresentation;
      return { verb: `WS ${w.direction}`, target: w.messageName };
    }
    default:
      return { verb: interaction.protocol, target: "" };
  }
}

/** One-line summary of what an Interaction is, per protocol. */
export function interactionSummary(interaction: Interaction): string {
  const { verb, target } = operationOf(interaction);
  return target ? `${verb} ${target}` : verb;
}

export type Cell =
  | { kind: "observed"; dispositions: Array<Disposition | undefined>; observationIds: string[] }
  | { kind: "untested" }
  | { kind: "not-applicable" };

/** Authorization matrix: Interaction rows × State columns, with untested applicable cells. */
export function authzMatrix(graph: Graph): Array<{ interaction: Interaction; cells: Map<string, Cell> }> {
  const states = graph.states;
  const applicableByInterface = new Map<string, Set<string>>();
  for (const iface of graph.interfaces) applicableByInterface.set(iface.id, new Set(graph.applicableStates(iface).map((s) => s.id)));
  return graph.interactions.map((interaction) => {
    const applicable = applicableByInterface.get(interaction.interfaceRef) ?? new Set<string>();
    const byState = new Map<string, { dispositions: Array<Disposition | undefined>; observationIds: string[] }>();
    for (const o of interaction.observations ?? []) {
      const entry = byState.get(o.stateRef) ?? { dispositions: [], observationIds: [] };
      entry.dispositions.push(o.disposition);
      entry.observationIds.push(o.id);
      byState.set(o.stateRef, entry);
    }
    const cells = new Map<string, Cell>();
    for (const state of states) {
      const seen = byState.get(state.id);
      cells.set(state.id, seen ? { kind: "observed", ...seen } : applicable.has(state.id) ? { kind: "untested" } : { kind: "not-applicable" });
    }
    return { interaction, cells };
  });
}

export const DISPOSITION_GLYPH: Record<Disposition, string> = {
  allowed: "✓",
  partial: "◐",
  unauthenticated: "⊘",
  denied: "✕",
  "not-found": "∅",
  invalid: "!",
  error: "‼",
  "rate-limited": "⧖",
  redirected: "↪",
  blocked: "▣",
  other: "?",
};
