// Provenance write rules (notes/m5-plan.md, "S5 as built"; ADR 0011). The store
// applies them to every document a changeset writes, by the changeset's source:
//
// | source              | may mark a fact verified                                  |
// | ------------------- | --------------------------------------------------------- |
// | manual, explorer    | yes: a person decides                                     |
// | cli                 | yes: a person runs the command (wasms verify, folders)    |
// | import              | yes, as the file records it: a folder import carries a    |
// |                     | model as authored. The traffic and OpenAPI importers      |
// |                     | themselves always write verified: false.                  |
// | scan                | only facts that already exist (a replay confirms them),   |
// |                     | never facts it creates in the same write                  |
// | llm                 | never: every fact it creates or changes is unverified     |
//
// A language model also cannot record a fact as entered by a person (origin manual), or
// name other sources that corroborate it.
//
// Changing or deleting a fact that is verified or that a person wrote waits for review
// when a language model does it, and so does changing the request such a result belongs to
// (reviewOf; ADR 0030). The same holds for a fact that a person accepted (ADR 0031).
//
// `provenance.review` says whether a person has looked at a fact. It is no part of what the fact
// says: setting it changes nothing else, and only a person may set `rework` or `accepted`.
//
// A rule of an Interaction's `intendedAccess` can have provenance of its own (ADR 0034, amendment).
// It has no id, so it is part of its Interaction, but its provenance is held to the same rules: a
// language model cannot write one as verified, as a person's or as accepted, and changing or removing
// one that is verified or that a person wrote or accepted holds the Interaction for review.
//
// A fact is a document or an Observation inside one. Its verified flag is its own
// provenance's, or else the one it inherits. Any other id in a document (in an example, an
// extension or a link to another system) is part of the fact that holds it.
import { IMPORT_EXTENSION, canonicalJson, interactionSignature, linkKey, recordKey, typeOfId, type Corroboration, type Interaction, type Provenance, type Review, type WasmsDocument } from "@wasms/core";
import type { ChangeSource } from "./types.js";

export interface RuleViolation {
  /** The fact: the document or the Observation inside it. */
  id: string;
  /** JSON Pointer of the fact in the document. */
  path: string;
  message: string;
}

interface Fact {
  path: string;
  /** Own or inherited. */
  verified: boolean;
  /** Own or inherited. */
  origin?: Provenance["origin"];
  /** Own or inherited. */
  source?: string;
  /** Other sources said to have recorded it: its own list only. */
  corroboratedBy: string[];
  /** The fact's content without the facts nested in it and without its review status. */
  content: string;
  /** What the fact says of the application: its content without provenance, evidence and what importers keep in it. */
  says: string;
  /** Own or inherited. */
  review?: Review;
  /** It has provenance of its own. */
  own: boolean;
}

/** Facts in a document by id: the document itself and its Observations. */
function factsOf(doc: WasmsDocument): Map<string, Fact> {
  const out = new Map<string, Fact>();
  const { observations = [], ...rest } = doc as WasmsDocument & Pick<Interaction, "observations">;
  const add = (id: string, path: string, value: { provenance?: Provenance }, inherited: Partial<Provenance>) => {
    const own = value.provenance;
    // The provenance that holds here. Evidence and notes belong to the fact that lists them. A fact
    // that starts to spell out what it inherited has not changed.
    const { evidence: _evidence, corroboratedBy: _corroboratedBy, notes: _notes, ...holds } = own ?? inherited;
    const { review, ...record } = own ?? holds;
    const content = canonicalJson({ ...value, provenance: record });
    const { provenance: _provenance, evidence: _links, extensions, ...rest } = value as Record<string, unknown>;
    const { [IMPORT_EXTENSION]: _import, ...others } = (extensions ?? {}) as Record<string, unknown>;
    const says = canonicalJson({ ...rest, ...(Object.keys(others).length && { extensions: others }) });
    // The schema does not stop an id from being used twice. Both copies count, so that one cannot hide a change to the other.
    const twin = out.get(id);
    const origin = twin?.origin === "manual" ? twin.origin : holds.origin;
    out.set(id, { path, verified: holds.verified === true || !!twin?.verified, ...(origin && { origin }), ...(holds.source && { source: holds.source }), corroboratedBy: [...(twin?.corroboratedBy ?? []), ...(own?.corroboratedBy ?? []).map(canonicalJson)], content: twin ? `${twin.content}\n${content}` : content, says: twin ? `${twin.says}\n${says}` : says, ...((twin?.review ?? review) && { review: twin?.review ?? review }), own: !!own || !!twin?.own });
    return holds;
  };
  const inherited = add(doc.id, "", rest as { provenance?: Provenance }, {});
  observations.forEach((o, i) => add(o.id, `/observations/${i}`, o, inherited));
  return out;
}

/**
 * The document as it is written: a review status that no longer holds is taken off. An acceptance covers what the
 * person saw, so it goes when an import, a scan or a language model changes what the fact says. A model answers
 * `rework` by changing the fact. A question stays until somebody answers it.
 */
export function settleReview(source: ChangeSource, before: WasmsDocument | undefined, after: WasmsDocument): WasmsDocument {
  if (!before || (source !== "import" && source !== "scan" && source !== "llm")) return after;
  const old = factsOf(before);
  const now = factsOf(after);
  const settle = <T extends { id: string; provenance?: Provenance }>(fact: T): T => {
    const status = fact.provenance?.review;
    const prior = old.get(fact.id);
    if (!status || !prior || canonicalJson(prior.review) !== canonicalJson(status) || prior.says === now.get(fact.id)!.says) return fact;
    if (status.state !== "accepted" && !(status.state === "rework" && source === "llm")) return fact;
    const { review: _review, ...provenance } = fact.provenance!;
    return { ...fact, provenance };
  };
  const doc = settle(after as WasmsDocument & { provenance?: Provenance } & Pick<Interaction, "observations">);
  const observations = doc.observations?.map((o) => {
    const [prior, holds] = [old.get(o.id), doc.provenance];
    if (o.provenance || holds?.review?.state !== "accepted" || prior?.review?.state !== "accepted" || prior.says === now.get(o.id)!.says) return settle(o);
    // It was accepted only through its Interaction, which stays accepted. So it gets provenance of its own.
    const { review: _review, evidence: _evidence, corroboratedBy: _corroboratedBy, notes: _notes, ...provenance } = holds;
    return { ...o, provenance };
  });
  if (doc === after && (!observations || observations.every((o, i) => o === doc.observations![i]))) return after;
  return { ...doc, ...(observations && { observations }) } as WasmsDocument;
}

/**
 * The rule violations of one document write: `before` is the current document
 * (absent when the write creates it), `after` the document written.
 */
export function checkWriteRules(source: ChangeSource, before: WasmsDocument | undefined, after: WasmsDocument): RuleViolation[] {
  if (source !== "llm" && source !== "scan") return [];
  const old = before ? factsOf(before) : new Map<string, Fact>();
  const out: RuleViolation[] = [];
  for (const [id, fact] of factsOf(after)) {
    const prior = old.get(id);
    if (source === "llm" && fact.origin === "manual" && prior?.origin !== "manual") {
      out.push({ id, path: fact.path, message: "a language-model write records it as entered by a person; set provenance.origin to observed (what the person saw in testing), documented or inferred" });
    }
    if (source === "llm" && fact.corroboratedBy.some((c) => !prior?.corroboratedBy.includes(c))) {
      out.push({ id, path: fact.path, message: "a language-model write adds a source that corroborates it; leave provenance.corroboratedBy out" });
    }
    const who = source === "llm" ? "a language model" : "a scan";
    const status = canonicalJson(fact.review ?? null);
    const [was, is] = [prior?.review?.state, fact.review?.state];
    if ((is === "accepted" || (is === "rework" && fact.own)) && status !== canonicalJson(prior?.review ?? null)) {
      out.push({ id, path: fact.path, message: `${who} marks it ${is === "accepted" ? "accepted" : "for rework"}; only a person does that. A question is allowed` });
    } else if (prior && prior.content === fact.content && (prior.own || fact.own)) {
      if (was === "accepted" && is !== "accepted") out.push({ id, path: fact.path, message: `a person accepted it, and ${who} cannot take that back` });
      if (was === "rework" && !is) out.push({ id, path: fact.path, message: `a person asked for a change to it; make the change, or ask a question back` });
    }
    if (!fact.verified) continue;
    if (source === "llm" && (!prior || prior.content !== fact.content || !prior.verified)) {
      out.push({ id, path: fact.path, message: prior && !prior.verified ? "a language model cannot verify a fact; a person can, in the explorer" : prior ? "a language-model write changes it and leaves it verified; set provenance.verified to false" : "a language-model write creates it as verified; set provenance.verified to false" });
    } else if (source === "scan" && !prior) {
      out.push({ id, path: fact.path, message: "a scan creates it as verified; a scan may verify only facts recorded before it" });
    }
  }
  // Rules of intended access with provenance of their own: the ones this write adds or changes.
  const had = new Set(accessRules(before).map((r) => canonicalJson(r)));
  accessRules(after).forEach((rule, index) => {
    const p = rule?.provenance;
    if (!p || had.has(canonicalJson(rule))) return;
    const say = (message: string) => out.push({ id: after.id, path: `/intendedAccess/${index}`, message });
    if (source === "scan") {
      if (p.verified) say("a scan writes this rule of intended access as verified; a scan may verify only facts recorded before it");
      return;
    }
    if (p.origin === "manual") say("a language-model write records this rule of intended access as entered by a person; set its provenance.origin to documented (the application's documentation says so) or inferred");
    if (p.verified) say("a language-model write leaves this rule of intended access verified; set its provenance.verified to false");
    if (p.corroboratedBy?.length) say("a language-model write adds a source that corroborates this rule of intended access; leave provenance.corroboratedBy out");
    if (p.review && p.review.state !== "question") say(`a language model marks this rule of intended access ${p.review.state === "accepted" ? "accepted" : "for rework"}; only a person does that. A question is allowed`);
  });
  return out;
}

/** The rules of intended access of a document; none unless it is an Interaction. */
const accessRules = (doc: WasmsDocument | undefined): NonNullable<Interaction["intendedAccess"]> => {
  const rules = (doc as Partial<Interaction> | undefined)?.intendedAccess;
  return Array.isArray(rules) ? rules : [];
};

/** Why a change to something with this provenance of its own waits for a person, if it does. */
const reasonOf = (p: Provenance | undefined): ReviewReason | undefined => (p?.verified ? "verified" : p?.origin === "manual" ? "manual" : p?.review?.state === "accepted" ? "accepted" : undefined);

/** Why a language model's change to a fact waits for a person. */
export type ReviewReason = "verified" | "manual" | "accepted" | "edited";

export interface HeldFact {
  /** The fact: a document or an Observation. */
  id: string;
  /** The document it is in. */
  doc: string;
  /** `verified`: it is verified. `manual`: its origin is a person. `accepted`: a person reviewed it and accepted it. `edited`: a person changed it in the explorer, or accepted a change to it. */
  reason: ReviewReason;
}

/**
 * Sorts what a write does to one existing document. `held`: facts it changes or deletes that
 * are verified, or that a person wrote or accepted. `free`: every other fact it adds, changes or deletes.
 * `editedByPerson` answers from the document's history. Deleting a document is one act, so
 * a held fact in it holds the whole. Changing the request of an Interaction changes what its
 * Observations say, so the ones a person has to be asked about hold it.
 */
export function reviewOf(before: WasmsDocument, after: WasmsDocument | undefined, editedByPerson: (id: string) => boolean): { held: HeldFact[]; free: string[] } {
  const old = factsOf(before);
  const next = after ? factsOf(after) : new Map<string, Fact>();
  const held: HeldFact[] = [];
  const free: string[] = [];
  const otherRequest = !!after && requestOf(before) !== requestOf(after);
  for (const [id, fact] of old) {
    if (!otherRequest && next.get(id)?.content === fact.content) continue;
    const reason: ReviewReason | undefined = fact.verified ? "verified" : fact.origin === "manual" ? "manual" : fact.review?.state === "accepted" ? "accepted" : editedByPerson(id) ? "edited" : undefined;
    if (reason) held.push({ id, doc: before.id, reason });
    else if (next.get(id)?.content !== fact.content) free.push(id);
  }
  // A rule of intended access is part of its Interaction. One that is verified, or that a person wrote or
  // accepted, holds the Interaction when the write changes it or takes it out.
  const kept = new Set(accessRules(after).map((r) => canonicalJson(r)));
  const rule = accessRules(before).find((r) => reasonOf(r?.provenance) && !kept.has(canonicalJson(r)));
  if (rule && !held.some((h) => h.id === before.id)) {
    held.push({ id: before.id, doc: before.id, reason: reasonOf(rule.provenance)! });
    if (free.includes(before.id)) free.splice(free.indexOf(before.id), 1);
  }
  // The request is part of the Interaction, which then waits with them.
  if (otherRequest && held.length && free.includes(before.id)) free.splice(free.indexOf(before.id), 1);
  for (const id of next.keys()) if (!old.has(id)) free.push(id);
  return { held, free: after || !held.length ? free : [] };
}

/** What an Interaction sends and where: the request its Observations are results of. */
function requestOf(doc: WasmsDocument): string {
  const { interfaceRef, protocol, representation } = doc as Partial<Interaction>;
  return typeOfId(doc.id) === "interaction" ? canonicalJson({ interfaceRef, protocol, representation }) : "";
}

/** One applied version of a document, and who wrote it. */
export interface Version {
  source: ChangeSource;
  document: WasmsDocument | null;
}

/**
 * Facts that count as a person's although nothing in them says so, from all versions of their
 * document, oldest first: those a person changed, and those a language model changed after a
 * person agreed. The store lets a model change an established fact in no other way.
 */
export function factsByPerson(versions: Version[]): Set<string> {
  const out = new Set<string>();
  let previous: WasmsDocument | null = null;
  for (const { source, document } of versions) {
    const changed = changedFacts(previous, document);
    if (source === "explorer" || source === "manual") for (const id of changed) out.add(id);
    else if (source === "llm" && previous) for (const { id } of reviewOf(previous, document ?? undefined, (id) => out.has(id)).held) if (changed.has(id)) out.add(id);
    previous = document;
  }
  return out;
}

/** What a source vouches for: a fact without its results, its bookkeeping and the words that only describe it. */
function claimOf(fact: object, isInteraction: boolean): string {
  const { provenance: _p, observations: _o, evidence: _e, detection: _d, description: _t, tags: _g, group: _r, slug: _s, extensions: _x, externalTests: _l, name, ...claim } = fact as Record<string, unknown>;
  return canonicalJson(isInteraction ? claim : { ...claim, name });
}

/** Every record of a document: which source says it recorded which fact (recordKey), and what the fact says. */
function recordsOf(doc: WasmsDocument): Map<string, string> {
  const out = new Map<string, string>();
  const add = (key: string, claim: string) => out.set(key, out.has(key) ? `${out.get(key)}\n${claim}` : claim);
  const facts = factsOf(doc);
  const { observations = [] } = doc as Pick<Interaction, "observations">;
  const claim = claimOf(doc, typeOfId(doc.id) === "interaction");
  for (const [fact, says] of [[doc, claim], ...observations.map((o) => [o, claimOf(o, true)])] as Array<[{ id: string }, string]>) {
    const { origin, source, corroboratedBy } = facts.get(fact.id)!;
    add(recordKey(fact.id, { origin, source }), says);
    // An Observation is also a record of its Interaction.
    if (fact !== doc) add(recordKey(doc.id, { origin, source }, fact.id), claim);
    for (const c of corroboratedBy) add(recordKey(fact.id, JSON.parse(c) as Corroboration), says);
  }
  return out;
}

/**
 * The records of a document that its current version cannot rely on, as recordKeys, from all its
 * versions, oldest first: those a language model wrote, whatever source it named, and those made
 * before a language model changed what the fact says. Undoing its change makes these good again.
 */
export function unreliableRecords(versions: Version[]): Set<string> {
  return unvouched(versions, recordsOf);
}

/** The keys of the last version that nothing but a language model stands behind. `read` gives the keys of a version, each with what it vouches for. */
function unvouched(versions: Version[], read: (doc: WasmsDocument) => Map<string, string>): Set<string> {
  // What each record vouches for. One that a language model wrote vouches for nothing.
  const vouched = new Map<string, string>();
  let before = new Map<string, string>();
  for (const { source, document } of versions) {
    const now = document ? read(document) : new Map<string, string>();
    for (const key of vouched.keys()) if (!now.has(key)) vouched.delete(key);
    if (source !== "llm") for (const [key, claim] of now) if (!before.has(key) || vouched.get(key) === before.get(key)) vouched.set(key, claim);
    before = now;
  }
  return new Set([...before].filter(([key, claim]) => vouched.get(key) !== claim).map(([key]) => key));
}

/**
 * The links from Observations to exchanges that verify nothing (linkKeys), from all versions of an Interaction, oldest
 * first: those a language model made, and those made before it changed the result or the request it is a result of.
 */
export function modelLinks(versions: Version[]): Set<string> {
  return unvouched(versions, (doc) => {
    const out = new Map<string, string>();
    if (typeOfId(doc.id) !== "interaction") return out;
    const { observations = [], ...interaction } = doc as unknown as Interaction;
    const request = `${interaction.interfaceRef} ${interactionSignature(interaction)}`;
    for (const o of observations) for (const { ref } of o.evidence ?? []) out.set(linkKey(o.id, ref), `${request}\n${claimOf(o, true)}`);
    return out;
  });
}

/** Whether only a language model said whose sessions a State has, from all its versions, oldest first. */
export function modelNamedSessions(versions: Version[]): boolean {
  return unvouched(versions, (doc) => new Map(((importNotes(doc).sessionHashes ?? []) as string[]).map((h) => [h, h]))).size > 0;
}

/** The dispositions for which only a language model said how to recognise them, on an Interaction or an Interface, from all its versions, oldest first. */
export function modelReadResults(versions: Version[]): Set<string> {
  return unvouched(versions, (doc) => {
    const { defaultSignatures = {} } = doc as { defaultSignatures?: Record<string, unknown> };
    const out = new Map(Object.entries(defaultSignatures).map(([d, criteria]) => [d, canonicalJson(criteria)]));
    for (const { when, means } of (importNotes(doc).results ?? []) as Array<{ when: unknown; means: string }>) out.set(means, `${out.get(means) ?? ""}\n${canonicalJson(when)}`);
    return out;
  });
}

/** Ids of the facts that differ between two versions of a document (null: it did not exist). With `review`, also those whose own review status differs. */
export function changedFacts(before: WasmsDocument | null, after: WasmsDocument | null, review = false): Set<string> {
  const a = before ? factsOf(before) : new Map<string, Fact>();
  const b = after ? factsOf(after) : new Map<string, Fact>();
  const text = (f: Fact | undefined) => f && `${f.content}${review && f.own && f.review ? canonicalJson(f.review) : ""}`;
  return new Set([...a.keys(), ...b.keys()].filter((id) => text(a.get(id)) !== text(b.get(id))));
}

/**
 * The facts a change is made of, which a person can accept or reject one by one. Creating and deleting
 * a document are facts of the document. So is a change that alters no fact, such as a new path.
 */
export function factsOfChange(base: WasmsDocument | null, after: WasmsDocument | null): Set<string> {
  const id = (after ?? base)!.id;
  const changed = after ? changedFacts(base, after, true) : new Set<string>();
  return changed.size ? changed : new Set([id]);
}

/** Part of a change: `base` with the chosen facts as they are in `after`. Null: the document is absent. */
export function takeFacts(base: WasmsDocument | null, after: WasmsDocument | null, chosen: ReadonlySet<string>): WasmsDocument | null {
  const { id } = (after ?? base)!;
  if ([...factsOfChange(base, after)].every((fact) => chosen.has(fact))) return after;
  if (!after || (!base && !chosen.has(id))) return base;
  const head = base && !chosen.has(id) ? base : after;
  const list = (doc: WasmsDocument | null) => (doc as Pick<Interaction, "observations"> | null)?.observations ?? [];
  // What an Observation inherits does not change with the Interaction it ends up in.
  const inherits = (doc: WasmsDocument | null) => {
    const { review: _review, evidence: _evidence, corroboratedBy: _corroboratedBy, notes: _notes, ...holds } = (doc as { provenance?: Provenance } | null)?.provenance ?? {};
    return holds as Provenance;
  };
  const from = (doc: WasmsDocument | null) => (o: NonNullable<Interaction["observations"]>[number]) => (o.provenance || canonicalJson(inherits(doc)) === canonicalJson(inherits(head)) ? o : { ...o, provenance: inherits(doc) });
  const [old, now] = [new Set(list(base).map((o) => o.id)), new Map(list(after).map((o) => [o.id, o]))];
  const observations = [
    ...list(base).flatMap((o) => (!chosen.has(o.id) ? [from(base)(o)] : now.has(o.id) ? [from(after)(now.get(o.id)!)] : [])),
    ...list(after).filter((o) => !old.has(o.id) && chosen.has(o.id)).map(from(after)),
  ];
  const { observations: _all, ...rest } = head as WasmsDocument & Pick<Interaction, "observations">;
  return { ...rest, ...((observations.length || _all) && { observations }) } as WasmsDocument;
}

/**
 * A waiting change on top of a document that has changed since it was made, when the two changed
 * different facts: `base` is the version the change was made from (null: absent), `after` what it
 * makes of it, `now` the current one. Undefined when they conflict.
 */
export function mergeChange(base: WasmsDocument | null, after: WasmsDocument | null, now: WasmsDocument | null): WasmsDocument | null | undefined {
  // A person can have reviewed a fact while the change waited. That stays.
  const theirs = changedFacts(base, now, true);
  if (!theirs.size) return after;
  if (!base || !after || !now) return undefined;
  const notes = mergeNotes(importNotes(base), importNotes(after), importNotes(now));
  if (notes === CONFLICT) return undefined;
  return mergeFacts(...([base, after, now].map((d) => withNotes(d, notes as Notes)) as [WasmsDocument, WasmsDocument, WasmsDocument]));
}

type Notes = Record<string, unknown>;
const importNotes = (doc: WasmsDocument): Notes => ((doc as { extensions?: Record<string, Notes> }).extensions?.[IMPORT_EXTENSION] ?? {});
function withNotes(doc: WasmsDocument, notes: Notes): WasmsDocument {
  const { [IMPORT_EXTENSION]: _old, ...others } = (doc as { extensions?: Record<string, Notes> }).extensions ?? {};
  const extensions = { ...others, ...(Object.keys(notes).length && { [IMPORT_EXTENSION]: notes }) };
  const { extensions: _all, ...rest } = doc as WasmsDocument & { extensions?: unknown };
  return { ...rest, ...(Object.keys(extensions).length && { extensions }) } as WasmsDocument;
}

const CONFLICT = Symbol("conflict");
/**
 * What both sides make of the import notes. Each mapping decision in them (ADR 0031) is a fact of its own, although one
 * document holds many: without this, a decision that waits would go stale with the next one.
 */
function mergeNotes(base: unknown, after: unknown, now: unknown): unknown {
  const text = (v: unknown) => (v === undefined ? "" : canonicalJson(v));
  if (text(after) === text(base) || text(after) === text(now)) return now;
  if (text(now) === text(base)) return after;
  const all = [base, after, now].filter((v) => v !== undefined);
  const lists = all.every(Array.isArray);
  if (!lists && !all.every((v) => typeof v === "object" && v && !Array.isArray(v))) return CONFLICT;
  // A decision in a list is known by what it is about.
  const about = (x: unknown) => (typeof x === "object" && x ? canonicalJson([(x as Notes).method ?? null, (x as Notes).path ?? null, (x as Notes).when ?? null]) : text(x));
  const entries = (v: unknown) => new Map<string, unknown>(lists ? ((v ?? []) as unknown[]).map((x) => [about(x), x]) : Object.entries(v ?? {}));
  const [was, mine, theirs] = [entries(base), entries(after), entries(now)];
  const result = new Map<string, unknown>();
  for (const key of new Set([...theirs.keys(), ...mine.keys()])) {
    const [b, a, n] = [was.get(key), mine.get(key), theirs.get(key)];
    // Two decisions about the same requests are not combined.
    const value = lists && text(a) !== text(b) && text(n) !== text(b) && text(a) !== text(n) ? CONFLICT : mergeNotes(b, a, n);
    if (value === CONFLICT) return CONFLICT;
    if (value !== undefined) result.set(key, value);
  }
  if (lists) return [...result.values()];
  return Object.fromEntries(result);
}

function mergeFacts(base: WasmsDocument, after: WasmsDocument, now: WasmsDocument): WasmsDocument | undefined {
  const theirs = changedFacts(base, now, true);
  const mine = changedFacts(base, after, true);
  if ([...mine].some((id) => theirs.has(id))) return undefined;
  const list = (doc: WasmsDocument) => (doc as Pick<Interaction, "observations">).observations ?? [];
  const [ours, current] = [new Map(list(after).map((o) => [o.id, o])), new Set(list(now).map((o) => o.id))];
  const observations = [
    ...list(now).filter((o) => theirs.has(o.id) || ours.has(o.id)).map((o) => (theirs.has(o.id) ? o : ours.get(o.id)!)),
    ...list(after).filter((o) => mine.has(o.id) && !current.has(o.id)),
  ];
  const merged = { ...(theirs.has(base.id) ? now : after), ...((list(now).length || list(after).length) && { observations }) } as WasmsDocument;
  // An Observation can inherit provenance that the other change replaced. Then the merge would change it too.
  const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((id) => b.has(id));
  return same(changedFacts(now, merged, true), mine) && same(changedFacts(after, merged, true), theirs) ? merged : undefined;
}
