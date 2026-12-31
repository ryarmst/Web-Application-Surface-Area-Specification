// The values a captured request carries for the parameters of an Interaction, whatever its protocol.
import { headerValue, requestInputs, type CapturedRequest } from "./capture.js";
import { readGraphql } from "./graphql.js";
import { readSoap } from "./soap.js";
import type { GraphqlRepresentation, HttpParameter, Input, Interaction, JsonValue, SoapRepresentation } from "./types.js";

/** Inputs as literals. `path` is the request's path relative to the Target Scope's base URL. */
export function readInputs(interaction: Pick<Interaction, "protocol" | "representation">, request: CapturedRequest, path: string): Input[] {
  const inputs: Input[] = [];
  const add = (parameter: string, value: JsonValue | undefined) => void (value !== undefined && inputs.push({ parameter, literal: value }));
  if (interaction.protocol === "graphql") {
    const rep = interaction.representation as GraphqlRepresentation;
    const call = readGraphql(request);
    const variables = Object.fromEntries((call?.variables ?? []).flatMap((v) => (v.value === undefined ? [] : [[v.name, v.value]])));
    for (const v of rep.variables ?? []) {
      const pointer = v.path ?? `/${v.name.replace(/~/g, "~0").replace(/\//g, "~1")}`;
      add(v.name, at(variables, pointer));
    }
    for (const a of rep.arguments ?? []) add(a.name, call?.arguments.find((x) => x.fieldPath === a.fieldPath && x.argument === a.argument && (x.valuePath || "") === (a.valuePath || ""))?.value);
    inputs.push(...requestInputs(rep.headers ?? [], "", request, ""));
    return inputs;
  }
  if (interaction.protocol === "soap") {
    const rep = interaction.representation as SoapRepresentation;
    const call = readSoap(request, rep.namespaces);
    for (const p of rep.parameters ?? []) {
      if (p.in === "http-header") add(p.name, headerValue(request.headers, p.elementPath ?? p.name));
      else {
        const values = call?.valuesAt(p.in, p.elementPath ?? p.name, p.repeatable) ?? [];
        add(p.name, p.repeatable && values.length ? values : values[0]);
      }
    }
    return inputs;
  }
  const rep = interaction.representation as { path?: string; parameters?: HttpParameter[] };
  return requestInputs(rep.parameters ?? [], rep.path ?? path, request, path);
}

const at = (value: JsonValue, pointer: string): JsonValue | undefined =>
  pointer
    .split("/")
    .slice(1)
    .reduce<JsonValue | undefined>((v, k) => (v && typeof v === "object" && Object.hasOwn(v, k.replace(/~1/g, "/").replace(/~0/g, "~")) ? (v as Record<string, JsonValue>)[k.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), value);
