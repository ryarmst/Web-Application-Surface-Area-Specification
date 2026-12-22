import { typeOfId, type Disposition, type Graph, type ObjectType } from "@wasms/core";

export { authzCells as authzMatrix, interactionSummary, nameOf, operationOf, type AuthzCell as Cell } from "@wasms/core";

/** The object behind an id, including Observations nested in Interactions. */
export function objectOf(graph: Graph, id: string): Record<string, unknown> | undefined {
  return (graph.get(id) ?? graph.observation(id)?.observation) as Record<string, unknown> | undefined;
}

export function typeOf(id: string): ObjectType | undefined {
  return typeOfId(id);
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
