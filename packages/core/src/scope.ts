// What an Engagement covers (docs/engagements.md). Scope is worked out from the
// Engagement's rules and never stored on the Interactions themselves.
import type { Graph } from "./graph.js";
import type { Engagement, Interaction, ScopeRule, TargetScope } from "./types.js";

export interface ScopeVerdict {
  inScope: boolean;
  /** The rule that decided, if one did. */
  rule?: ScopeRule;
  /** Why the Interaction is out of scope. */
  reason?: string;
}

/** An Interaction's URL on its Target Scope, when the scope gives a base. */
export function urlOf(scope: TargetScope | undefined, path: string | undefined): string | undefined {
  if (!path) return undefined;
  let base = scope?.baseUrl;
  if (!base && scope?.hostname) base = `${scope.scheme ?? (scope.tls === false ? "http" : "https")}://${scope.hostname}${scope.port ? `:${scope.port}` : ""}`;
  return base ? `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}` : undefined;
}

/** True when a rule selects something. An unfinished rule selects nothing, rather than everything. */
export const hasSelector = (rule: ScopeRule): boolean =>
  !!(rule.targetScopeRefs?.length || rule.interfaceRefs?.length || rule.interactionRefs?.length || rule.groups?.length || rule.urlPattern);

function matches(graph: Graph, rule: ScopeRule, interaction: Interaction): boolean {
  const iface = graph.interfaceOf(interaction);
  if (rule.interactionRefs?.includes(interaction.id) || rule.interfaceRefs?.includes(interaction.interfaceRef)) return true;
  if (iface && rule.targetScopeRefs?.includes(iface.targetScopeRef)) return true;
  if (interaction.group && rule.groups?.includes(interaction.group)) return true;
  if (!rule.urlPattern) return false;
  const path = (interaction.representation as { path?: string }).path;
  const target = iface && graph.targetScopeOf(iface);
  // GraphQL and SOAP Interactions may have no path: their URL is the Target Scope's.
  const url = urlOf(target, path) ?? target?.baseUrl;
  try {
    const pattern = new RegExp(rule.urlPattern);
    return (!!url && pattern.test(url)) || (!!path && pattern.test(path));
  } catch {
    return false;
  }
}

/** Whether an Engagement covers an Interaction. `outOfScope` wins; with no `inScope` rules, the rest is covered. */
export function scopeOf(graph: Graph, engagement: Engagement, interaction: Interaction): ScopeVerdict {
  const excluded = engagement.outOfScope?.find((r) => matches(graph, r, interaction));
  if (excluded) return { inScope: false, rule: excluded, ...(excluded.reason ? { reason: excluded.reason } : {}) };
  const covers = (engagement.inScope ?? []).filter(hasSelector);
  if (!covers.length) return { inScope: true };
  const included = covers.find((r) => matches(graph, r, interaction));
  return included ? { inScope: true, rule: included } : { inScope: false, reason: "No in-scope rule covers it." };
}
