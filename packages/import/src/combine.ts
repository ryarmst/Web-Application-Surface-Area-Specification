// Combines Interactions that an earlier import made for one page each of several things, such as
// /projects/shop/issues and /projects/vault/issues, once it is known that "shop" and "vault" are values.
import { inferPathTemplate, inferShape, interactionSignature, type HttpParameter, type Interaction, type Observation } from "@wasms/core";
import { mergeShapes } from "./shapes.js";
import { prefixOf, wordsIn, type PathWords } from "./words.js";

type PathRepresentation = { path?: string; parameters?: HttpParameter[] };

/** What an import writes to an Interaction. One with more has been worked on. */
const IMPORTED = new Set(["$schema", "id", "interfaceRef", "name", "protocol", "representation", "safety", "provenance", "observations"]);

/** Whether an import made this Interaction from traffic. */
export const fromTraffic = (i: Interaction) => /^wasms import (har|burp)$/.test(i.provenance?.source ?? "");

/** Whether it is still as an import made it, apart from its Observations. The name says so, because it has the path. */
export const untouched = (i: Interaction) => fromTraffic(i) && !i.provenance?.verified && Object.keys(i).every((k) => IMPORTED.has(k)) && nameHasPath(i);
const nameHasPath = (i: Interaction) => {
  const path = (i.representation as PathRepresentation).path ?? "";
  const named = (i.name ?? "").replace(/^\S+ /, "").replace(/ \([^()]*\)$/, "");
  return named.endsWith(path.replace(/(.)\/$/, "$1")) || path === "/";
};

/**
 * Gives the Interactions their path parameters for the words, and combines those that are then the same.
 * Changes the Interactions in place, and returns which one replaces each that is gone.
 */
export function combineInteractions(interactions: Interaction[], words: PathWords): { replaced: Map<string, string>; kept: number } {
  const replaced = new Map<string, string>();
  const changed: Interaction[] = [];
  let kept = 0;
  for (const i of interactions) {
    const rep = i.representation as PathRepresentation;
    const found = rep.path ? wordsIn(rep.path, words) : [];
    if (!found.length) continue;
    if (!untouched(i)) {
      kept++;
      continue;
    }
    generalise(i, found, words);
    changed.push(i);
  }
  // Those that had the parameter before come first, so that their ids stay.
  const bySignature = new Map<string, Interaction>();
  const key = (i: Interaction) => `${i.interfaceRef} ${interactionSignature(i)}`;
  for (const i of interactions) if (!changed.includes(i) && !bySignature.has(key(i))) bySignature.set(key(i), i);
  for (const i of changed) {
    const into = bySignature.get(key(i));
    if (!into) bySignature.set(key(i), i);
    else {
      merge(into, i);
      replaced.set(i.id, into.id);
    }
  }
  return { replaced, kept };
}

function generalise(i: Interaction, found: Array<[number, string]>, words: PathWords): void {
  const rep = i.representation as PathRepresentation;
  const before = rep.path!;
  const segments = before.split("/");
  const used = new Set(segments.flatMap((s) => [...s.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!)));
  // Names as for a new Interaction, but one that is taken gets a number.
  const names = new Map<number, string>();
  const inferred = inferPathTemplate(before, found.map(([n]) => n)).template.split("/");
  for (const [n] of found) {
    const base = inferred[n]!.slice(1, -1).replace(/\d+$/, "");
    let name = base;
    for (let k = 2; used.has(name); k++) name = `${base}${k}`;
    used.add(name);
    names.set(n, name);
    segments[n] = `{${name}}`;
  }
  rep.path = segments.join("/");
  const added: HttpParameter[] = found.map(([n, word]) => ({ name: names.get(n)!, in: "path", presence: "required", shape: inferShape(word) }));
  const order = (p: HttpParameter) => (p.in === "path" ? segments.findIndex((s) => s.includes(`{${p.name}}`)) : segments.length);
  rep.parameters = [...added, ...(rep.parameters ?? [])].sort((a, b) => order(a) - order(b));
  if (i.name) i.name = i.name.replace(before.replace(/(.)\/$/, "$1"), () => rep.path!.replace(/(.)\/$/, "$1"));
  for (const o of i.observations ?? []) {
    const had = wordValues(o, rep.path, words).map(([, word]) => word);
    o.inputs = [...found.map(([n, word]) => ({ parameter: names.get(n)!, literal: word })), ...(o.inputs ?? [])];
    nameWords(o, wordValues(o, rep.path, words).map(([, word]) => word), had);
  }
}

/** The words as the end of an Observation's name, so that a list of them says which thing each is about. */
const ending = (words: string[]) => (words.length ? ` (${words.join(", ")})` : "");

/** Names an Observation after its words. `had` are those that its name ends with already. */
export function nameWords(o: Observation, words: string[], had: string[] = []): void {
  if (o.name) o.name = `${had.length && o.name.endsWith(ending(had)) ? o.name.slice(0, -ending(had).length) : o.name}${ending(words)}`;
}

/** The parameters of a template whose values in this Observation are known words, in the order of the path. */
export function wordValues(o: Pick<Observation, "inputs">, template: string, words: PathWords): Array<[string, string]> {
  return template.split("/").flatMap((segment, n): Array<[string, string]> => {
    const name = /^\{([^{}]+)\}$/.exec(segment)?.[1];
    const value = name && o.inputs?.find((x) => x.parameter === name)?.literal;
    return name && typeof value === "string" && words.get(prefixOf(template, n, words))?.has(value) ? [[name, value]] : [];
  });
}

function merge(into: Interaction, from: Interaction): void {
  const [a, b] = [into.representation as PathRepresentation, from.representation as PathRepresentation];
  // As for any later request: what somebody wrote or verified gets the parameters it lacks, and keeps the others as they are.
  const own = fromTraffic(into) && !into.provenance?.verified;
  const params = (a.parameters ??= []);
  // A path parameter is the same one when it is at the same place, whatever its name.
  const names = (path: string) => [...path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!);
  const [mine, theirs] = [names(a.path!), names(b.path!)];
  const renamed = new Map(theirs.map((name, n) => [name, mine[n] ?? name]));
  const nameOf = (p: HttpParameter) => (p.in === "path" ? (renamed.get(p.name) ?? p.name) : p.name);
  const same = (p: HttpParameter, q: HttpParameter) => p.in === q.in && p.name.toLowerCase() === nameOf(q).toLowerCase();
  for (const p of params) if (own && p.in !== "path" && !(b.parameters ?? []).some((q) => same(p, q))) p.presence ??= "optional";
  for (const q of b.parameters ?? []) {
    const have = params.find((p) => same(p, q));
    if (!have) params.push({ ...q, name: nameOf(q), ...(q.in === "path" ? {} : { presence: q.presence ?? "optional" }) });
    else if (own && have.shape && q.shape) have.shape = mergeShapes(have.shape, q.shape);
  }
  if (!params.length) delete a.parameters;
  const inPath = new Set(theirs);
  for (const o of from.observations ?? []) for (const x of o.inputs ?? []) if (x.parameter && inPath.has(x.parameter)) x.parameter = renamed.get(x.parameter)!;
  into.observations = [...(into.observations ?? []), ...(from.observations ?? [])];
}

/**
 * The value with every id that is gone replaced, or the same one when it has none. A list that then has an id twice
 * keeps the first, because lists of references allow each only once.
 */
export function withReplaced<T>(value: T, replaced: Map<string, string>): T {
  if (typeof value === "string") return value.replace(/\bint_[0-9A-HJKMNP-TV-Z]{26}\b/g, (id) => replaced.get(id) ?? id) as T;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const next = value.map((v: unknown) => withReplaced(v, replaced));
    if (next.every((v, i) => v === value[i])) return value;
    const changed = new Set(next.filter((v, i) => typeof v === "string" && v !== value[i]));
    return next.filter((v, i) => !changed.has(v) || next.indexOf(v) === i) as T;
  }
  const entries = Object.entries(value).map(([k, v]) => [k, withReplaced(v as unknown, replaced)] as const);
  return entries.every(([k, v]) => v === (value as Record<string, unknown>)[k]) ? value : (Object.fromEntries(entries) as T);
}

/** Statuses with which a server says that a path names nothing, or nothing valid. */
export const NOT_FOUND = new Set([400, 404, 410, 422]);
