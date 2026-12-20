import type { ExpressionScope, Graph, Interaction, State } from "@wasms/core";
import { materialize } from "@wasms/materialize";
import { transformHttpRequest, type JsonValue } from "@wasms/rest-transformer";
import { toCurl } from "../../actions/curl";

/** Protocols the composer can build requests for. */
export const COMPOSABLE = new Set(["rest", "document", "graphql", "soap"]);

export interface ComposeInput {
  interaction: Interaction;
  observationId?: string;
  stateId?: string;
  /** Values by parameter name; they override the Observation's. */
  values?: Record<string, JsonValue>;
  scope?: ExpressionScope;
}

export interface ComposedRequest {
  method: string;
  url: string;
  raw: string;
  curl: string;
  /** Values that still have to be supplied, as sentences. */
  unresolved: string[];
  diagnostics: string[];
  /** Parameters a value can be given for, with whether the request needs one. */
  parameters: Array<{ name: string; where: string; required: boolean; kind?: string }>;
}

/** A raw HTTP/1.1 message from a URL, headers and body. */
function rawMessage(method: string, url: string, headers: Array<{ name: string; value: string }>, body?: string): string {
  let target = url;
  let host = "";
  try {
    const u = new URL(url);
    target = `${u.pathname}${u.search}`;
    host = u.host;
  } catch {
    /* a URL with unresolved placeholders stays as it is */
  }
  const lines = [`${method} ${target} HTTP/1.1`, ...(host ? [`Host: ${host}`] : []), ...headers.map((h) => `${h.name}: ${h.value}`)];
  return `${lines.join("\r\n")}\r\n\r\n${body ?? ""}`;
}

/**
 * The request for an Interaction as an Observation and State would send it.
 * REST and document Interactions go through @wasms/rest-transformer, GraphQL
 * and SOAP through @wasms/materialize (plan 8). Nothing is sent.
 */
export function composeRequest(graph: Graph, input: ComposeInput): ComposedRequest | undefined {
  const { interaction } = input;
  if (!COMPOSABLE.has(interaction.protocol)) return undefined;
  const observation = interaction.observations?.find((o) => o.id === input.observationId);
  const stateId = input.stateId ?? observation?.stateRef;
  const state = stateId ? (graph.get(stateId) as State | undefined) : undefined;

  if (interaction.protocol === "rest" || interaction.protocol === "document") {
    const iface = graph.interfaceOf(interaction);
    const targetScope = iface && graph.targetScopeOf(iface);
    if (!targetScope) return undefined;
    const result = transformHttpRequest({ targetScope, interaction, observation, state, principals: graph.principals, values: input.values ?? {}, scope: input.scope ?? {} });
    const params = ((interaction.representation as { parameters?: Array<{ name: string; in: string; presence?: string; shape?: { kind?: string }; shapeRef?: string }> }).parameters ?? []).map((p) => ({
      name: p.name,
      where: p.in,
      required: p.presence === "required",
      kind: p.shape?.kind ?? (p.shapeRef ? (graph.get(p.shapeRef) as { kind?: string } | undefined)?.kind : undefined),
    }));
    return {
      method: result.request.method,
      url: result.request.url,
      raw: result.request.raw,
      curl: toCurl(result.request),
      unresolved: result.unresolved.map((u) => u.message),
      diagnostics: result.diagnostics.map((d) => d.message),
      parameters: params,
    };
  }

  const template = materialize(graph, {
    interactionId: interaction.id,
    ...(observation ? { observationId: observation.id } : {}),
    ...(stateId ? { stateId } : {}),
    values: input.values ?? {},
    scope: input.scope ?? {},
  });
  const { method, url, headers, body } = template.request;
  const unresolved: string[] = [];
  const parameters: ComposedRequest["parameters"] = [];
  const seen = new Set<string>();
  for (const slot of template.slots) {
    if (slot.value.kind === "missing") unresolved.push(`${slot.parameter} has no value.`);
    else if (slot.value.needs?.length) unresolved.push(`${slot.parameter} needs ${slot.value.needs.join(", ")} at run time.`);
    // State inputs and session values come from the State; a doNotFuzz parameter can still be given a value.
    if (slot.origin === "state" || slot.origin === "child" || slot.value.kind === "session" || seen.has(slot.parameter)) continue;
    seen.add(slot.parameter);
    const where = slot.locator.map((step) => ("in" in step ? step.in : step.decode)).join(" › ");
    parameters.push({ name: slot.parameter, where, required: slot.presence === "required", ...(slot.kind ? { kind: slot.kind } : {}) });
  }
  return {
    method,
    url,
    raw: rawMessage(method, url, headers, body?.text),
    curl: toCurl({ method, url, headers, body: body?.text }),
    unresolved,
    diagnostics: template.diagnostics.map((d) => d.message),
    parameters,
  };
}
