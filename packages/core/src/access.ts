// Intended access (docs/roles-and-principals.md#intended-access, ADR 0034): what the
// rules of an Interaction say a State should get, and where Observations say otherwise.
import type { Graph } from "./graph.js";
import { declaredParameters } from "./protocols.js";
import { canonicalJson } from "./signature.js";
import type { AccessRule, Input, Interaction, JsonValue, Observation, State } from "./types.js";

export interface IntendedAccess {
  access: "allowed" | "denied";
  /** For allowed: whether only the acting Principal's own objects are meant. */
  objects: "own" | "any";
  basis: "stated" | "assumed";
  /** Indexes into `intendedAccess` of the rules that decided. */
  rules: number[];
}

/** A State without a Principal and without Roles: nobody is signed in. */
export const isAnonymous = (state: Pick<State, "principalRef" | "roleRefs">): boolean => !state.principalRef && !state.roleRefs?.length;

const whoKey = (rule: AccessRule): string => (rule.who.roleRef ? rule.who.roleRef : rule.who.authenticated ? "authenticated" : "anyone");

/**
 * What an Interaction's rules mean for a State; undefined when no rule covers it.
 * Rules for the State's Roles decide first, and one Role that is allowed is enough. Without any,
 * an `authenticated` rule decides for a State that is signed in, and then an `anyone` rule.
 */
export function intendedAccess(interaction: Pick<Interaction, "intendedAccess">, state: Pick<State, "principalRef" | "roleRefs">): IntendedAccess | undefined {
  const rules = (interaction.intendedAccess ?? []).map((rule, index) => ({ rule, index })).filter(({ rule }) => rule && typeof rule.who === "object" && rule.who !== null);
  const roles = new Set(state.roleRefs ?? []);
  const levels = [
    rules.filter(({ rule }) => rule.who.roleRef !== undefined && roles.has(rule.who.roleRef)),
    isAnonymous(state) ? [] : rules.filter(({ rule }) => rule.who.authenticated === true),
    rules.filter(({ rule }) => rule.who.anyone === true),
  ];
  const level = levels.find((l) => l.length);
  if (!level) return undefined;
  const allowed = level.filter(({ rule }) => rule.access === "allowed");
  const deciding = allowed.length ? allowed : level;
  return {
    access: allowed.length ? "allowed" : "denied",
    objects: allowed.length && allowed.every(({ rule }) => rule.objects === "own") ? "own" : "any",
    basis: deciding.every(({ rule }) => rule.basis === "stated") ? "stated" : "assumed",
    rules: deciding.map(({ index }) => index),
  };
}

/** Pairs of rules with the same `who` that say different things (WASMS-L109). */
export function contradictoryAccessRules(interaction: Pick<Interaction, "intendedAccess">): Array<[number, number]> {
  const seen = new Map<string, number>();
  const out: Array<[number, number]> = [];
  (interaction.intendedAccess ?? []).forEach((rule, index) => {
    if (!rule || typeof rule.who !== "object" || rule.who === null) return;
    const key = whoKey(rule);
    const first = seen.get(key);
    if (first === undefined) return void seen.set(key, index);
    const other = interaction.intendedAccess![first]!;
    if (other.access !== rule.access || (rule.access === "allowed" && (other.objects ?? "any") !== (rule.objects ?? "any"))) out.push([first, index]);
  });
  return out;
}

/**
 * Whose object an Observation's request names, as far as its inputs say: `other` when an input
 * is `roleRelative` with ownership `other`, or a literal that `Principal.owns` gives to another
 * Principal and not to the acting one; `self` the same way; undefined when the inputs do not say.
 */
export function objectOwnership(graph: Graph, interaction: Interaction, observation: Observation): "self" | "other" | undefined {
  const self = (graph.get(observation.stateRef) as State | undefined)?.principalRef;
  const params = new Map(declaredParameters<{ name: string; entityRef?: string }>(interaction).map((p) => [p.name, p]));
  let found: "self" | "other" | undefined;
  for (const input of observation.inputs ?? []) {
    const source: Pick<Input, "literal" | "roleRelative"> = (input.variable !== undefined ? observation.variables?.find((v) => v.name === input.variable) : input) ?? {};
    const ownership = source.roleRelative?.ownership;
    if (ownership === "other") return "other";
    if (ownership === "self") found = "self";
    const entityRef = input.entityRef ?? (input.parameter ? params.get(input.parameter)?.entityRef : undefined);
    if (source.literal === undefined || !entityRef) continue;
    const value = valueKey(source.literal);
    const owners = graph.principals.filter((p) => (p.owns ?? []).some((o) => o.entityRef === entityRef && o.literal !== undefined && valueKey(o.literal) === value));
    if (!owners.length) continue;
    if (self && owners.some((p) => p.id === self)) found = "self";
    else return "other";
  }
  return found;
}

/** A path or query value is text, so 1001 and "1001" are the same object. */
const valueKey = (value: JsonValue): string => (value !== null && typeof value === "object" ? canonicalJson(value) : String(value));

export interface AccessMismatch {
  /** `not-intended`: observed allowed where the rules deny it. `not-own`: allowed on another Principal's object where only own objects are meant. `not-granted`: denied where the rules allow it. */
  kind: "not-intended" | "not-own" | "not-granted";
  observation: Observation;
  stateRef: string;
  intended: IntendedAccess;
}

/** Where the Observations of an Interaction contradict its intended access. */
export function accessMismatches(graph: Graph, interaction: Interaction): AccessMismatch[] {
  if (!interaction.intendedAccess?.length) return [];
  const out: AccessMismatch[] = [];
  const observations = interaction.observations ?? [];
  for (const o of observations) {
    const state = graph.get(o.stateRef) as State | undefined;
    if (!state) continue;
    const intended = intendedAccess(interaction, state);
    if (!intended) continue;
    const add = (kind: AccessMismatch["kind"]) => out.push({ kind, observation: o, stateRef: state.id, intended });
    if (o.disposition === "allowed") {
      if (intended.access === "denied") add("not-intended");
      else if (intended.objects === "own" && objectOwnership(graph, interaction, o) === "other") add("not-own");
    } else if (o.disposition === "denied" && intended.access === "allowed") {
      // A denial with other inputs may be about the inputs, and one for another user's object is what `own` means.
      const gotIn = observations.some((x) => x.stateRef === state.id && x.disposition === "allowed");
      const ownership = intended.objects === "own" ? objectOwnership(graph, interaction, o) : "self";
      if (!gotIn && ownership === "self") add("not-granted");
    }
  }
  return out;
}
