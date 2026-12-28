// Where a Technology is used (docs/technologies.md). What was seen and what is
// believed stay apart: an indicator is an observation, `appliesTo` a conclusion.
import type { Graph } from "./graph.js";
import type { Interaction, Technology } from "./types.js";

export interface TechnologyUse {
  technology: Technology;
  /** `applies`: `appliesTo` covers the Interaction. `seen`: it was only seen there. */
  basis: "applies" | "seen";
  /** The parameters it handles, when `appliesTo` names only those. */
  parameters?: string[];
}

/** How a Technology concerns one Interaction, if it does. */
export function technologyUse(graph: Graph, technology: Technology, interaction: Interaction): TechnologyUse | undefined {
  const a = technology.appliesTo;
  const scope = graph.interfaceOf(interaction)?.targetScopeRef;
  if (a?.interactionRefs?.includes(interaction.id) || a?.interfaceRefs?.includes(interaction.interfaceRef) || (scope && a?.targetScopeRefs?.includes(scope))) return { technology, basis: "applies" };
  const parameters = a?.parameters?.filter((p) => p.interactionRef === interaction.id).map((p) => p.parameter);
  if (parameters?.length) return { technology, basis: "applies", parameters };
  const seen = technology.indicators?.some((i) => i.seenAtRef && (i.seenAtRef === interaction.id || graph.observation(i.seenAtRef)?.interaction.id === interaction.id));
  return seen ? { technology, basis: "seen" } : undefined;
}

/** The Technologies that concern an Interaction. */
export function technologiesOf(graph: Graph, interaction: Interaction): TechnologyUse[] {
  return graph.technologies.map((t) => technologyUse(graph, t, interaction)).filter((u): u is TechnologyUse => !!u);
}
