// Combines Interactions that an earlier import made for one page each of several things, such as
// /projects/shop/issues and /projects/vault/issues, once it is known that "shop" and "vault" are values.
import { canonicalJson, decidedSegments, inferPathTemplate, inferShape, interactionSignature, safeDecode, type GraphqlRepresentation, type HttpParameter, type Interaction, type Observation, type SoapRepresentation, type TemplateDecision } from "@wasms/core";
import { mergeShapes } from "./shapes.js";
import { prefixOf, wordsIn, type PathWords } from "./words.js";

type PathRepresentation = { path?: string; parameters?: HttpParameter[] };

/** What an import writes to an Interaction. One with more has been worked on. */
const IMPORTED = new Set(["$schema", "id", "interfaceRef", "name", "protocol", "representation", "safety", "operation", "provenance", "observations"]);

/** Whether an import made this Interaction from traffic. */
export const fromTraffic = (i: Interaction) => /^wasms import (har|burp)$/.test(i.provenance?.source ?? "");

/** Whether a person said something about it: accepted it, or asked for a change. */
const reviewed = (x: Pick<Observation, "provenance">) => !!x.provenance?.review && x.provenance.review.state !== "question";

/** Whether it is still as an import made it, apart from its Observations. The name says so, because it has the path or the operation. */
export const untouched = (i: Interaction) => fromTraffic(i) && !i.provenance?.verified && !reviewed(i) && Object.keys(i).every((k) => IMPORTED.has(k)) && hasImportedName(i);
const hasImportedName = (i: Interaction) => {
  if (i.protocol === "soap") return i.name === (i.representation as SoapRepresentation).operation;
  if (i.protocol === "graphql") {
    const { operationType, operationName } = i.representation as GraphqlRepresentation;
    const rest = i.name?.startsWith(`${operationType} `) ? i.name.slice(operationType.length + 1) : "";
    return operationName ? rest === operationName : /^(\{ .* \}|[0-9a-f]{8})$/.test(rest);
  }
  const path = (i.representation as PathRepresentation).path ?? "";
  const named = (i.name ?? "").replace(/^\S+ /, "").replace(/ \([^()]*\)$/, "");
  return named.endsWith(path.replace(/(.)\/$/, "$1")) || path === "/";
};

/**
 * Gives the Interactions their path parameters for the words, and for the segments that were decided to be values, and
 * combines those that are then the same. Changes the Interactions in place, and returns which one replaces each that is
 * gone, and the same for Observations. Those that somebody has worked on change only with `all`.
 */
export function combineInteractions(interactions: Interaction[], words: PathWords, options: { decided?: TemplateDecision[]; all?: boolean } = {}): { replaced: Map<string, string>; folded: Map<string, string>; kept: number } {
  const folded = new Map<string, string>();
  const byDecision = new Set<Interaction>();
  const replaced = new Map<string, string>();
  const changed: Interaction[] = [];
  let kept = 0;
  for (const i of interactions) {
    const rep = i.representation as PathRepresentation;
    const names = rep.path ? decidedSegments(options.decided ?? [], rep.path) : new Map<number, string>();
    const found = rep.path ? wordsIn(open(rep.path, names), words) : [];
    if (!found.length && !names.size) continue;
    if (!options.all && !untouched(i)) {
      kept++;
      continue;
    }
    generalise(i, [...found, ...[...names.keys()].map((n): [number, string] => [n, safeDecode(rep.path!.split("/")[n]!)])].sort(([a], [b]) => a - b), words, names);
    changed.push(i);
    if (names.size) byDecision.add(i);
  }
  // The one that somebody has worked on stays.
  changed.sort((a, b) => Number(untouched(a)) - Number(untouched(b)));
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
      if (byDecision.has(i)) byDecision.add(into);
    }
  }
  for (const i of byDecision) if (!replaced.has(i.id)) for (const [from, to] of foldObservations(i, words)) folded.set(from, to);
  return { replaced, folded, kept };
}

const open = (path: string, names: Map<number, string>) => (names.size ? path.split("/").map((s, n) => (names.has(n) ? `{${names.get(n)}}` : s)).join("/") : path);

/** What an import writes to an Observation. */
const IMPORTED_RESULT = new Set(["id", "name", "stateRef", "inputs", "response", "disposition", "evidence", "provenance"]);
const untouchedResult = (o: Observation) => /^wasms import (har|burp)$/.test(o.provenance?.source ?? "") && !o.provenance?.verified && !o.provenance?.review && !o.evidence?.some((e) => e.pinned) && Object.keys(o).every((k) => IMPORTED_RESULT.has(k));

/** Keeps one of the Observations with the same result that are left for different values of one parameter. Returns which one replaces each that is gone. */
function foldObservations(i: Interaction, words: PathWords): Map<string, string> {
  const gone = new Map<string, string>();
  const template = (i.representation as PathRepresentation).path ?? "";
  const byResult = new Map<string, Observation>();
  for (const o of i.observations ?? []) {
    const key = canonicalJson([o.stateRef, o.disposition, o.response?.status, wordValues(o, template, words)]);
    const have = byResult.get(key);
    if (!have) byResult.set(key, o);
    else if (untouchedResult(o)) {
      gone.set(o.id, have.id);
      const last = o.evidence?.at(-1);
      if (last && !have.evidence?.some((e) => e.ref === last.ref)) have.evidence = [...(have.evidence ?? []).filter((e) => e.role !== "latest" || e.pinned), { ref: last.ref, role: "latest" }];
      if (have.provenance?.evidence && have.evidence) have.provenance.evidence = [...new Set(have.evidence.map((e) => e.ref))];
    }
  }
  if (gone.size) i.observations = i.observations!.filter((o) => !gone.has(o.id));
  return gone;
}

function generalise(i: Interaction, found: Array<[number, string]>, words: PathWords, given: Map<number, string>): void {
  const rep = i.representation as PathRepresentation;
  const before = rep.path!;
  const segments = before.split("/");
  const used = new Set([...segments.flatMap((s) => [...s.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!)), ...given.values()]);
  // Names as for a new Interaction, but one that is taken gets a number.
  const names = new Map<number, string>();
  const inferred = inferPathTemplate(before, found.map(([n]) => n)).template.split("/");
  for (const [n] of found) {
    const base = inferred[n]!.slice(1, -1).replace(/\d+$/, "");
    let name = given.get(n) ?? base;
    for (let k = 2; !given.has(n) && used.has(name); k++) name = `${base}${k}`;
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
  // What somebody wrote on the one that goes is kept where the other has nothing.
  for (const [k, v] of Object.entries(from)) if (!(k in into)) (into as unknown as Record<string, unknown>)[k] = v;
}

/**
 * The value with every id that is gone replaced, or the same one when it has none. A list that then has an id twice
 * keeps the first, because lists of references allow each only once.
 */
export function withReplaced<T>(value: T, replaced: Map<string, string>): T {
  if (typeof value === "string") return value.replace(/\b(int|obs)_[0-9A-HJKMNP-TV-Z]{26}\b/g, (id) => replaced.get(id) ?? id) as T;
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
