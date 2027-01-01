import { canonicalJson, Graph, IMPORT_EXTENSION, typeOfId, type Interaction, type ObjectType, type Observation, type WasmsDocument } from "@wasms/core";
import type { ChangeDetail, Decision, Verdict } from "../../backends/types";
import { DISPOSITION_GLYPH, nameOf } from "../../model/describe";
import { TYPE_META, TYPE_ORDER } from "../../design/objectTypes";
import { brief, fieldLabel, fieldsOf } from "../review/model";

// What a changeset does, in the model's own terms, and what the user decides about it.

/** One difference. `quiet`: bookkeeping, such as another exchange that shows the same. */
export interface Line {
  label: string;
  was?: string;
  now?: string;
  quiet?: boolean;
}

export type Kind = "new" | "changed" | "removed";

export interface Fact {
  id: string;
  kind: Kind;
  lines: Line[];
  /** It is in the changeset, and not only in the user's edit of it. */
  proposed: boolean;
}

/** One document of a changeset. */
export interface Item {
  id: string;
  type: ObjectType;
  kind: Kind;
  change: ChangeDetail;
  before: WasmsDocument | null;
  /** As proposed, or as the user edited it. */
  after: WasmsDocument | null;
  edited: boolean;
  /** The document itself, without its Observations. Absent when only they change. */
  own?: Fact;
  results: Fact[];
  /** Observations that change only in the provenance they inherit. They go with the document. */
  follow: string[];
  /** Nothing but bookkeeping changes. */
  quiet: boolean;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const observationsOf = (doc: WasmsDocument | null): Observation[] => (doc as Interaction | null)?.observations ?? [];

// ----- differences -----

const HIDDEN = new Set(["$schema", "id", "applicationRef", "observations", "slug"]);
const QUIET_PROVENANCE = new Set(["evidence", "corroboratedBy", "source", "confidence", "notes"]);
/** What a person or a model decided about the traffic (ADR 0031). The other import notes are the importers' own. */
const MAPPING = new Set(["operations", "templates", "skip", "noFit", "results"]);

/** What tells one entry of a list from the others. */
const entryKey = (v: unknown): string => {
  if (!isObject(v)) return canonicalJson(v ?? null);
  const id = v.id ?? v.ref ?? v.name ?? v.parameter;
  if (id !== undefined) return canonicalJson([id, v.in ?? null]);
  const { provenance: _provenance, ...says } = v;
  return canonicalJson(says);
};

export function differences(graph: Graph, before: Json, after: Json, prefix = "", quiet = false): Line[] {
  const out: Line[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, now] = [before[key], after[key]];
    if ((!prefix && HIDDEN.has(key)) || same(was, now)) continue;
    if (key === IMPORT_EXTENSION) {
      const [a, b] = [(was ?? {}) as Json, (now ?? {}) as Json];
      const only = (of: Json, mapping: boolean) => Object.fromEntries(Object.entries(of).filter(([k]) => MAPPING.has(k) === mapping));
      out.push(...differences(graph, only(a, true), only(b, true), "Mapping", quiet), ...differences(graph, only(a, false), only(b, false), "Import notes", true));
      continue;
    }
    if (key === "review") {
      const text = (v: unknown) => (isObject(v) ? [v.state, v.note].filter(Boolean).join(": ") : undefined);
      out.push({ label: "Review", was: text(was), now: text(now), quiet });
      continue;
    }
    // The request is what an Interaction is, so its parts need no heading.
    const label = key === "representation" || key === "extensions" ? prefix : prefix ? `${prefix} ${fieldLabel(key).toLowerCase()}` : fieldLabel(key);
    const hush = quiet || (!prefix && key === "evidence") || (prefix === "Provenance" && QUIET_PROVENANCE.has(key));
    if (Array.isArray(was ?? now) && Array.isArray(now ?? was)) out.push(...listDifferences(graph, (was ?? []) as unknown[], (now ?? []) as unknown[], label, hush));
    else if ((isObject(was) || was === undefined) && (isObject(now) || now === undefined) && (!prefix || (was && now))) out.push(...differences(graph, (was ?? {}) as Json, (now ?? {}) as Json, label, hush));
    else out.push({ label: label || fieldLabel(key), ...(was !== undefined && { was: brief(graph, was) }), ...(now !== undefined && { now: brief(graph, now) }), quiet: hush });
  }
  return out;
}

function listDifferences(graph: Graph, was: unknown[], now: unknown[], label: string, quiet: boolean): Line[] {
  const [old, next] = [new Map(was.map((v) => [entryKey(v), v])), new Map(now.map((v) => [entryKey(v), v]))];
  const gone = [...old].filter(([k]) => !next.has(k)).map(([, v]) => v);
  const added = [...next].filter(([k]) => !old.has(k)).map(([, v]) => v);
  if (/evidence$/i.test(label)) {
    const count = (list: unknown[]) => (list.length ? `${list.length} ${list.length === 1 ? "exchange" : "exchanges"}` : undefined);
    if (gone.length || added.length) return [{ label, was: count(gone), now: count(added), quiet }];
  }
  const one = label.replace(/([^s])s$/, "$1");
  const out: Line[] = [];
  for (const [k, v] of next) if (isObject(v) && isObject(old.get(k))) out.push(...differences(graph, old.get(k) as Json, v, `${one} ${String(v.name ?? v.parameter ?? brief(graph, v.id ?? v.ref ?? v))}`, quiet));
  if ([...gone, ...added].some(isObject)) {
    out.push(...gone.map((v) => ({ label: one, was: brief(graph, v), quiet })), ...added.map((v) => ({ label: one, now: brief(graph, v), quiet })));
  } else if (gone.length || added.length) out.push({ label, ...(gone.length && { was: brief(graph, gone) }), ...(added.length && { now: brief(graph, added) }), quiet });
  // The same entries in another order, or one of them twice.
  return out.length ? out : [{ label, now: "another order", quiet }];
}

// ----- items -----

/** The model as it would be with every change, which names what the changes refer to. */
export function proposedGraph(graph: Graph, changes: ChangeDetail[], edits: Record<string, WasmsDocument> = {}): Graph {
  const docs = new Map([...graph.documents.values()].map((d) => [d.doc.id, d]));
  // A deleted document stays, because the changes that take it out of a list name it.
  for (const c of changes) {
    const doc = edits[c.id] ?? c.document ?? (docs.has(c.id) ? undefined : (c.before ?? undefined));
    if (doc) docs.set(c.id, { doc });
  }
  return new Graph([...docs.values()], { reuse: graph });
}

export function itemsOf(graph: Graph, changes: ChangeDetail[], edits: Record<string, WasmsDocument> = {}): Item[] {
  return changes.flatMap((change): Item[] => {
    const type = typeOfId(change.id);
    if (!type) return [];
    const before = change.before;
    const after = edits[change.id] ?? change.document ?? null;
    const kind: Kind = !after ? "removed" : before ? "changed" : "new";
    const facts = new Set(change.facts);
    const lines = before && after ? differences(graph, before as unknown as Json, after as unknown as Json) : [];
    const own: Fact = { id: change.id, kind, lines, proposed: facts.has(change.id) };
    const old = new Map(observationsOf(before).map((o) => [o.id, o]));
    const next = new Map(observationsOf(after).map((o) => [o.id, o]));
    const offered = new Map(observationsOf(change.document ?? null).map((o) => [o.id, o]));
    const results: Fact[] = [];
    const follow: string[] = [];
    if (after)
      for (const id of new Set([...next.keys(), ...old.keys()])) {
        const [a, b] = [old.get(id), next.get(id)];
        if (facts.has(id) && same(a, offered.get(id))) follow.push(id);
        if (same(a, b)) continue;
        results.push({ id, kind: !a ? "new" : b ? "changed" : "removed", lines: a && b ? differences(graph, a as unknown as Json, b as unknown as Json) : [], proposed: facts.has(id) && !follow.includes(id) });
      }
    const quiet = kind === "changed" && lines.every((l) => l.quiet) && results.every((r) => r.kind === "changed" && r.lines.every((l) => l.quiet));
    return [{ id: change.id, type, kind, change, before, after, edited: !!edits[change.id], ...((kind !== "changed" || own.proposed || lines.length > 0) && { own }), results, follow, quiet }];
  });
}

/** The facts of an item that can be decided about, its own first. */
export const factsOf = (item: Item): string[] => [...(item.own?.proposed ? [item.id] : []), ...item.results.filter((r) => r.proposed).map((r) => r.id)];

export interface Group {
  key: string;
  title: string;
  items: Item[];
  /** One line until it is opened: a large changeset fits on a screen that way. */
  folded: boolean;
}

const LARGE = 12;

/** By type. In a large changeset the Interactions come after the types that take one line each. What only gained evidence comes last. */
export function groupsOf(items: Item[]): Group[] {
  const large = items.length > LARGE;
  const loud = items.filter((i) => !i.quiet);
  const order = large ? [...TYPE_ORDER.filter((t) => t !== "interaction"), "interaction" as const] : TYPE_ORDER;
  const groups = order.flatMap((type): Group[] => {
    const of = loud.filter((i) => i.type === type);
    return of.length ? [{ key: type, title: of.length === 1 ? TYPE_META[type].label : TYPE_META[type].plural, items: of, folded: large && type !== "interaction" && of.length > 1 && !of.some((i) => i.change.conflict) }] : [];
  });
  const quiet = items.filter((i) => i.quiet);
  return quiet.length ? [...groups, { key: "quiet", title: "New evidence only", items: quiet, folded: items.length > 1 }] : groups;
}

// ----- text -----

/** "Customer B", for an Observation that may be gone from the model. */
const stateOf = (graph: Graph, o: Observation) => nameOf(graph, o.stateRef);
export const resultIn = (item: Item, id: string): Observation | undefined => observationsOf(item.after).find((o) => o.id === id) ?? observationsOf(item.before).find((o) => o.id === id);

export const lineText = ({ label, was, now }: Line): string => (was !== undefined && now !== undefined ? `${label}: ${was} → ${now}` : was !== undefined ? `${label} removed: ${was}` : `${label}: ${now}`);

/** One line on what a change does, beside the name of what it changes. */
export function summaryOf(graph: Graph, item: Item): string {
  if (item.kind === "removed") return "deleted";
  const result = (r: Fact): string => {
    const o = resultIn(item, r.id)!;
    const got = `${DISPOSITION_GLYPH[o.disposition ?? "other"]} ${stateOf(graph, o)}`;
    return r.kind === "new" ? got : r.kind === "removed" ? `without ${got}` : `${stateOf(graph, o)}: ${loud(r.lines)}`;
  };
  const loud = (lines: Line[]) => (lines.some((l) => !l.quiet) ? lines.filter((l) => !l.quiet) : lines).map(lineText).join("; ");
  if (item.kind === "new") {
    if (item.type === "interaction") return item.results.map(result).join(", ");
    return item.after!.description ?? fieldsOf(item.after!).slice(0, 3).map(([k, v]) => `${fieldLabel(k).toLowerCase()} ${brief(graph, v)}`).join(", ");
  }
  const parts = [item.own && (item.quiet || item.own.lines.some((l) => !l.quiet)) ? loud(item.own.lines) : "", ...item.results.filter((r) => item.quiet || r.kind !== "changed" || r.lines.some((l) => !l.quiet)).map((r) => (r.kind === "new" ? `new ${result(r)}` : result(r)))];
  return parts.filter(Boolean).join("; ");
}

/** What the whole changeset does: for each kind of change, how many objects of each type. */
export function tally(items: Item[]): Array<{ kind: string; text: string }> {
  const count = new Map<string, Map<ObjectType, number>>();
  const add = (kind: string, type: ObjectType, n = 1) => {
    const of = count.get(kind) ?? count.set(kind, new Map()).get(kind)!;
    of.set(type, (of.get(type) ?? 0) + n);
  };
  for (const item of items) {
    if (item.own && (item.kind !== "changed" || item.own.lines.some((l) => !l.quiet))) add(item.kind, item.type);
    for (const r of item.results) add(r.kind === "changed" && r.lines.every((l) => l.quiet) ? "quiet" : r.kind, "observation");
    if (item.quiet && !item.results.length) add("quiet", item.type);
  }
  const LABEL: Record<string, string> = { new: "New", changed: "Changed", removed: "Removed", quiet: "New evidence only" };
  return Object.entries(LABEL).flatMap(([kind, label]) => {
    const of = count.get(kind);
    if (!of) return [];
    const order: ObjectType[] = ["interaction", "observation", ...TYPE_ORDER.filter((t) => t !== "interaction" && t !== "observation")];
    return [{ kind: label, text: order.filter((t) => of.has(t)).map((t) => `${of.get(t)} ${of.get(t) === 1 ? TYPE_META[t].label : TYPE_META[t].plural}`).join(", ") }];
  });
}

// ----- decisions -----

/** The user's marks on a waiting changeset, by document and fact, and the documents they edited. */
export interface Draft {
  marks: Record<string, Record<string, Verdict>>;
  edits: Record<string, WasmsDocument>;
}
export const NO_DRAFT: Draft = { marks: {}, edits: {} };

export const verdictOf = (draft: Draft, item: Item, fact?: string): Verdict | "part" | undefined => {
  const marks = draft.marks[item.id] ?? {};
  if (fact) return marks[fact];
  const all = factsOf(item).map((f) => marks[f]);
  return all.every((v) => v === all[0]) ? all[0] : "part";
};

/** Marks a fact, or all of an item. The same mark again takes it off. A whole item leaves what was already decided in it. */
export function mark(draft: Draft, item: Item, verdict: Verdict, fact?: string): Draft {
  const marks = { ...draft.marks[item.id] };
  const facts = factsOf(item);
  const isNew = item.kind === "new";
  if (fact && fact !== item.id) {
    if (marks[fact] === verdict) delete marks[fact];
    else marks[fact] = verdict;
    // An Observation cannot be accepted without its Interaction, nor wait once that is rejected.
    if (isNew && marks[fact] !== "reject" && (marks[fact] || marks[item.id] === "reject")) {
      if (marks[item.id] === "reject") for (const f of facts) if (f !== fact) delete marks[f];
      if (marks[fact]) marks[item.id] = "accept";
    }
  } else if (fact) {
    if (marks[fact] === verdict) delete marks[fact];
    else marks[fact] = verdict;
  } else {
    const undecided = facts.filter((f) => !marks[f]);
    if (verdictOf(draft, item) === verdict) for (const f of facts) delete marks[f];
    else for (const f of undecided.length && !(isNew && verdict === "reject") ? undecided : facts) marks[f] = verdict;
  }
  const next = { ...draft.marks, [item.id]: marks };
  if (!Object.keys(marks).length) delete next[item.id];
  return { ...draft, marks: next };
}

/** Marks several items at once, such as a folded group. */
export function markAll(draft: Draft, items: Item[], verdict: Verdict): Draft {
  const off = items.every((i) => verdictOf(draft, i) === verdict);
  return items.filter((i) => off || verdictOf(draft, i) !== verdict).reduce((d, i) => mark(d, i, verdict), draft);
}

/** An edited document. What the user edited is accepted. */
export function edit(draft: Draft, item: Item, fact: string, doc: WasmsDocument): Draft {
  const edits = { ...draft.edits, [item.id]: doc };
  const facts = factsOf(item);
  if (same(doc, item.change.document)) delete edits[item.id];
  const marks = { ...draft.marks[item.id] };
  for (const f of facts.includes(fact) ? [fact, ...(item.kind === "new" ? [item.id] : [])] : facts) marks[f] = "accept";
  return { marks: { ...draft.marks, [item.id]: marks }, edits };
}

export const undoEdit = (draft: Draft, id: string): Draft => ({ ...draft, edits: Object.fromEntries(Object.entries(draft.edits).filter(([k]) => k !== id)) });

/** Drops marks on what is no longer in the changeset: parts of it may have been decided elsewhere. */
export function prune(draft: Draft, items: Item[]): Draft {
  const marks: Draft["marks"] = {};
  const edits: Draft["edits"] = {};
  for (const item of items) {
    const of = Object.fromEntries(Object.entries(draft.marks[item.id] ?? {}).filter(([f]) => factsOf(item).includes(f)));
    if (Object.keys(of).length) marks[item.id] = of;
    if (draft.edits[item.id]) edits[item.id] = draft.edits[item.id]!;
  }
  return { marks, edits };
}

export function countMarks(draft: Draft, items: Item[]): { accept: number; reject: number; open: number } {
  const all = items.flatMap((i) => factsOf(i).map((f) => draft.marks[i.id]?.[f]));
  return { accept: all.filter((v) => v === "accept").length, reject: all.filter((v) => v === "reject").length, open: all.filter((v) => !v).length };
}

/** What is sent to the store. `rest` decides about everything without a mark. */
export function decisionOf(draft: Draft, items: Item[], rest?: Verdict): Decision {
  const decisions: Decision["decisions"] = {};
  const edits: WasmsDocument[] = [];
  for (const item of items) {
    const marks = draft.marks[item.id] ?? {};
    const own = marks[item.id] ?? rest;
    const of: Record<string, Verdict> = {};
    for (const f of factsOf(item)) if (marks[f] ?? rest) of[f] = (marks[f] ?? rest)!;
    for (const f of item.follow) if (own) of[f] = own;
    if (!Object.keys(of).length) continue;
    decisions[item.id] = of;
    const edited = draft.edits[item.id];
    const proposed = item.change.document;
    if (!edited || !proposed || !Object.values(of).includes("accept")) continue;
    // Only what was accepted of it counts.
    const accepted = (f: string) => !item.change.facts.includes(f) || of[f] === "accept";
    const offered = new Map(observationsOf(proposed).map((o) => [o.id, o]));
    const observations = observationsOf(edited).flatMap((o) => (accepted(o.id) ? [o] : offered.has(o.id) ? [offered.get(o.id)!] : []));
    const doc = { ...(accepted(item.id) ? edited : proposed), ...("observations" in edited && { observations }) } as WasmsDocument;
    if (!same(doc, proposed)) edits.push(doc);
  }
  return { decisions, edits };
}

/** New documents that something accepted refers to although they are not accepted themselves. */
export function missing(graph: Graph, draft: Draft, items: Item[]): Item[] {
  const isNew = new Map(items.filter((i) => i.kind === "new").map((i) => [i.id, i]));
  const out = new Set<Item>();
  for (const item of items) {
    const marks = draft.marks[item.id] ?? {};
    const accepted = (id: string) => marks[id] === "accept" || (!marks[id] && marks[item.id] === "accept");
    if (!item.after || !Object.values(marks).includes("accept")) continue;
    for (const source of [item.id, ...observationsOf(item.after).map((o) => o.id)])
      if (accepted(source))
        for (const { to } of graph.edgesOf(source).outgoing) {
          const target = isNew.get(to);
          if (target && target !== item && draft.marks[to]?.[to] !== "accept") out.add(target);
        }
  }
  return [...out];
}
