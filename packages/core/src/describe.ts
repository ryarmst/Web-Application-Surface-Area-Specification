// How objects are named and summarised for people and language models: the
// explorer and the MCP server both use these.
import { effectiveMethod, type Graph } from "./graph.js";
import { scopeOf, type ScopeVerdict } from "./scope.js";
import { isCompleteDiscriminator } from "./signature.js";
import type { Disposition, Engagement, GraphqlRepresentation, Interaction, SoapRepresentation, WebsocketRepresentation } from "./types.js";

/** Display name of any object, falling back to its id. Observations are named inside their Interaction. */
export function nameOf(graph: Graph, id: string): string {
  const doc = graph.get(id) as { name?: string } | undefined;
  if (doc?.name) return doc.name;
  const obs = graph.observation(id);
  if (obs) return obs.observation.name ?? `Observation on ${obs.interaction.name}`;
  return id;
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
  const { discriminator: d } = interaction.representation as { discriminator?: unknown };
  // Two Interactions can share a method and a path, and only this tells them apart.
  const by = isCompleteDiscriminator(d) ? ` (${d.nameOrPath}=${d.value})` : "";
  return target ? `${verb} ${target}${by}` : verb;
}

/** One State and Interaction of the authorization matrix. */
export type AuthzCell =
  | { kind: "observed"; dispositions: Array<Disposition | undefined>; observationIds: string[] }
  | { kind: "untested" }
  /** Never tried, and the Engagement leaves it out. */
  | { kind: "out-of-scope"; reason?: string }
  | { kind: "not-applicable" };

/**
 * Authorization matrix: Interaction rows × State columns, with untested applicable cells.
 * With an Engagement, cells it does not cover are out of scope instead of untested.
 */
export function authzCells(graph: Graph, engagement?: Engagement): Array<{ interaction: Interaction; cells: Map<string, AuthzCell>; scope?: ScopeVerdict }> {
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
    const scope = engagement && scopeOf(graph, engagement, interaction);
    const missing: AuthzCell = scope && !scope.inScope ? { kind: "out-of-scope", ...(scope.reason ? { reason: scope.reason } : {}) } : { kind: "untested" };
    const cells = new Map<string, AuthzCell>();
    for (const state of states) {
      const seen = byState.get(state.id);
      cells.set(state.id, seen ? { kind: "observed", ...seen } : applicable.has(state.id) ? missing : { kind: "not-applicable" });
    }
    return { interaction, cells, ...(scope ? { scope } : {}) };
  });
}
