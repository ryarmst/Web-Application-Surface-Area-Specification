// What an Interaction does, where the model already says enough (docs/protocols.md#operation,
// ADR 0035 and its amendment). The importers derive `safety` from the method alone, which is a
// guardrail. An `operation` is read as a fact, so it is written only where three things agree:
// the method, the shape of the path, and an Entity that somebody gave to a path parameter.
import { isOutbound, type Graph, type HttpParameter, type Interaction, type Operation } from "@wasms/core";

type RestRepresentation = { method?: string; path?: string; parameters?: HttpParameter[]; discriminator?: unknown };

const INSTANCE: Record<string, Operation["action"]> = { GET: "read", PUT: "update", PATCH: "update", DELETE: "delete" };
// A GET on the collection is `read`: a list reads the set. `search` means that criteria choose the
// objects, and a method and a path do not show that.
const COLLECTION: Record<string, Operation["action"]> = { GET: "read", POST: "create" };

const rest = (i: Interaction): RestRepresentation | undefined => (i.protocol === "rest" && !isOutbound(i) ? (i.representation as RestRepresentation) : undefined);
const segmentsOf = (path: string | undefined): string[] => (path ?? "").split("/").filter(Boolean);
const parameterIn = (segment: string | undefined): string | undefined => /^\{([^{}]+)\}$/.exec(segment ?? "")?.[1];

/** The Entity of the path parameter that a path ends in, when the model has that Entity. */
function instanceEntity(graph: Graph, rep: RestRepresentation): string | undefined {
  const name = parameterIn(segmentsOf(rep.path).at(-1));
  const entityRef = name === undefined ? undefined : rep.parameters?.find((p) => p.in === "path" && p.name === name)?.entityRef;
  return entityRef && graph.get(entityRef) ? entityRef : undefined;
}

/**
 * The operation of a REST Interaction, or undefined where the evidence is not strong:
 * - the path ends in a path parameter that has an `entityRef`: GET reads, PUT and PATCH update
 *   and DELETE deletes one instance of that Entity;
 * - the path is the one such an instance path continues, on the same Interface: GET reads and
 *   POST creates in the collection of that Entity. Two instance paths with different Entities
 *   give nothing.
 * Nothing for an Interaction that has a discriminator, because its method does not say what it does.
 */
export function inferOperation(graph: Graph, interaction: Interaction): Operation | undefined {
  const rep = rest(interaction);
  if (!rep?.path || !rep.method || rep.discriminator !== undefined) return undefined;
  const method = rep.method.toUpperCase();
  const segments = segmentsOf(rep.path);
  if (parameterIn(segments.at(-1)) !== undefined) {
    const entityRef = instanceEntity(graph, rep);
    const action = INSTANCE[method];
    return entityRef && action ? { action, entityRef, scope: "instance" } : undefined;
  }
  const action = COLLECTION[method];
  if (!action || !segments.length) return undefined;
  const entities = new Set<string>();
  for (const other of graph.interactionsOf(interaction.interfaceRef)) {
    const o = rest(other);
    const theirs = segmentsOf(o?.path);
    if (!o || theirs.length !== segments.length + 1 || !segments.every((s, n) => s === theirs[n])) continue;
    const entityRef = instanceEntity(graph, o);
    if (entityRef) entities.add(entityRef);
  }
  return entities.size === 1 ? { action, entityRef: [...entities][0]!, scope: "collection" } : undefined;
}

/**
 * Gives an operation to the Interactions that have none and whose evidence is strong, in place.
 * One that has an operation keeps it, whoever wrote it. One that a person verified or accepted is
 * left as it is, like everything else about it. Returns the Interactions it changed.
 */
export function inferOperations(graph: Graph): Interaction[] {
  const changed: Interaction[] = [];
  for (const interaction of graph.interactions) {
    if (interaction.operation || interaction.provenance?.verified || interaction.provenance?.review?.state === "accepted") continue;
    const operation = inferOperation(graph, interaction);
    if (!operation) continue;
    interaction.operation = operation;
    changed.push(interaction);
  }
  return changed;
}

/** The note an import's report gets for the operations it set. */
export function operationsNote(changed: Interaction[]): string | undefined {
  if (!changed.length) return undefined;
  const names = changed.map((i) => i.name ?? i.id).sort();
  return `Set what ${changed.length} ${changed.length === 1 ? "Interaction does" : "Interactions do"} (operation) from the method, the path and the Entity of a path parameter: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}. Correct one that is wrong; an operation that is there is never replaced.`;
}
