import { SENDABLE_PROTOCOLS, type ExpressionScope, type Graph, type HttpParameter, type Interaction, type JsonValue } from "@wasms/core";
import { hasBrokenLines, materialize, openSlots, toCurl, toRawRequest, type RequestTemplate, type Slot } from "@wasms/materialize";

/** The protocols a request is rendered for (`sendable` in registry/protocols.json). */
export const COMPOSABLE = new Set<string>(SENDABLE_PROTOCOLS);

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
  /** Parameters a value can be given for, with whether the request needs one, and the value the Interaction itself gives it. */
  parameters: Array<{ name: string; where: string; required: boolean; kind?: string; value?: string }>;
}

/** What a value still needs, as a sentence. */
function need({ parameter, value }: Slot): string {
  switch (value.kind) {
    case "computed":
      return `${parameter} is computed by ${value.computed!.fn} at run time.`;
    case "generated":
      return `${parameter} needs a generated value${value.generated?.strategy ? ` (${value.generated.strategy})` : ""}.`;
    case "external":
      return `${parameter} is supplied by the tester${value.external?.prompt ? `: ${value.external.prompt}` : "."}`;
    case "fuzz":
      return `${parameter} is an insertion point${value.fuzz?.payloadSet ? ` (${value.fuzz.payloadSet})` : ""}.`;
    default:
      return value.needs?.length ? `${parameter} needs ${value.needs.join(", ")} at run time.` : (value.reason ?? `${parameter} has no value.`);
  }
}

/** A JSON body over several lines, as it is easier to read and edit. */
function indented(template: RequestTemplate): RequestTemplate {
  const { body } = template.request;
  if (!body || !/json/.test(body.contentType ?? "")) return template;
  try {
    return { ...template, request: { ...template.request, body: { ...body, text: JSON.stringify(JSON.parse(body.text), null, 2) } } };
  } catch {
    return template; // a placeholder for the whole body
  }
}

/** The request for an Interaction as an Observation and State would send it, built by @wasms/materialize. Nothing is sent. */
export function composeRequest(graph: Graph, input: ComposeInput): ComposedRequest | undefined {
  const { interaction } = input;
  // A request that the Application sends is not one to compose.
  if (!COMPOSABLE.has(interaction.protocol) || interaction.direction === "outbound") return undefined;
  const http = interaction.protocol === "rest" || interaction.protocol === "document";
  const iface = graph.interfaceOf(interaction);
  if (http && !(iface && graph.targetScopeOf(iface))) return undefined;
  const observation = interaction.observations?.find((o) => o.id === input.observationId);
  const built = materialize(graph, {
    interactionId: interaction.id,
    ...(observation ? { observationId: observation.id } : {}),
    ...(input.stateId ? { stateId: input.stateId } : {}),
    values: input.values ?? {},
    scope: input.scope ?? {},
    children: false,
    // As Burp Intruder marks a payload position.
    placeholder: (slot) => (slot.value.kind === "fuzz" ? `§${slot.parameter}§` : undefined),
  });
  const template = http ? indented(built) : built;

  const parameters: ComposedRequest["parameters"] = [];
  const seen = new Set<string>();
  for (const slot of template.slots) {
    // State inputs and session values come from the State; a doNotFuzz parameter can still be given a value.
    if (slot.origin === "state" || slot.value.kind === "session" || seen.has(slot.parameter)) continue;
    seen.add(slot.parameter);
    const where = slot.locator.map((step) => ("in" in step ? step.in : step.decode)).join(" › ");
    // Only a discriminator gives a parameter a value of its own.
    const own = slot.origin === "parameter" && slot.value.kind === "literal" ? String(slot.value.value) : undefined;
    parameters.push({ name: slot.parameter, where, required: slot.presence === "required", ...(slot.kind ? { kind: slot.kind } : {}), ...(own !== undefined ? { value: own } : {}) });
  }
  if (http) {
    // In the Interaction's order, so that fields stay in place when another Observation is chosen.
    const order = ((interaction.representation as { parameters?: HttpParameter[] }).parameters ?? []).map((p) => p.name);
    const at = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
    parameters.sort((a, b) => at(a.name) - at(b.name));
  }
  return {
    method: template.request.method,
    url: template.request.url,
    raw: toRawRequest(template),
    curl: toCurl(template),
    unresolved: openSlots(template).map(need),
    diagnostics: [...template.diagnostics.map((d) => d.message), ...(hasBrokenLines(template) ? ["A line break in the URL or a header is written as a space."] : [])],
    parameters,
  };
}
