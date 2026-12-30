// Combines Interactions that an earlier import made for one page each of several things, such as
// /projects/shop/issues and /projects/vault/issues, once it is known that "shop" and "vault" are values.
import { inferPathTemplate, inferShape, interactionSignature, type HttpParameter, type Interaction, type Observation, type WasmsDocument } from "@wasms/core";
import { mergeShapes } from "./shapes.js";
import { wordsIn, type PathWords } from "./words.js";

type PathRepresentation = { path?: string; parameters?: HttpParameter[] };

/** What an import writes to an Interaction. One with more has been worked on. */
const IMPORTED = new Set(["$schema", "id", "interfaceRef", "name", "protocol", "representation", "safety", "provenance", "observations"]);

/** Whether an import made this Interaction from traffic. */
export const fromTraffic = (i: Interaction) => /^wasms import (har|burp)$/.test(i.provenance?.source ?? "");

/** Whether it is still as an import made it, apart from its Observations. The name says so, because it has the path. */
const untouched = (i: Interaction) => fromTraffic(i) && !i.provenance?.verified && Object.keys(i).every((k) => IMPORTED.has(k)) && nameHasPath(i);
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
    generalise(i, found);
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

function generalise(i: Interaction, found: Array<[number, string]>): void {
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
    o.inputs = [...found.map(([n, word]) => ({ parameter: names.get(n)!, literal: word })), ...(o.inputs ?? [])];
    nameWords(o, found.map(([, word]) => word));
  }
}

/** Puts the words in the name of an Observation, so that a list of them says which thing each is about. */
export function nameWords(o: Observation, words: string[]): void {
  if (o.name && words.length) o.name = `${o.name} (${words.join(", ")})`;
}

function merge(into: Interaction, from: Interaction): void {
  const [a, b] = [into.representation as PathRepresentation, from.representation as PathRepresentation];
  const own = fromTraffic(into);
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

/** The document with every id that is gone replaced, or the same one when it has none. */
export function withReplaced<T extends WasmsDocument>(doc: T, replaced: Map<string, string>): T {
  const text = JSON.stringify(doc);
  const next = text.replace(/\bint_[0-9A-HJKMNP-TV-Z]{26}\b/g, (id) => replaced.get(id) ?? id);
  return next === text ? doc : (JSON.parse(next) as T);
}

/** Statuses with which a server says that a path names nothing, or nothing valid. */
export const NOT_FOUND = new Set([400, 404, 410, 422]);
