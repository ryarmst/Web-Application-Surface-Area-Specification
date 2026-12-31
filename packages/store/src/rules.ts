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
// (reviewOf; ADR 0030).
//
// A fact is a document or an Observation inside one. Its verified flag is its own
// provenance's, or else the one it inherits. Any other id in a document (in an example, an
// extension or a link to another system) is part of the fact that holds it.
import { canonicalJson, recordKey, typeOfId, type Corroboration, type Interaction, type Provenance, type WasmsDocument } from "@wasms/core";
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
  /** The fact's content without the facts nested in it. */
  content: string;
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
    const content = canonicalJson({ ...value, provenance: own ?? holds });
    // The schema does not stop an id from being used twice. Both copies count, so that one cannot hide a change to the other.
    const twin = out.get(id);
    const origin = twin?.origin === "manual" ? twin.origin : holds.origin;
    out.set(id, { path, verified: holds.verified === true || !!twin?.verified, ...(origin && { origin }), ...(holds.source && { source: holds.source }), corroboratedBy: [...(twin?.corroboratedBy ?? []), ...(own?.corroboratedBy ?? []).map(canonicalJson)], content: twin ? `${twin.content}\n${content}` : content });
    return holds;
  };
  const inherited = add(doc.id, "", rest as { provenance?: Provenance }, {});
  observations.forEach((o, i) => add(o.id, `/observations/${i}`, o, inherited));
  return out;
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
    if (!fact.verified) continue;
    if (source === "llm" && (!prior || prior.content !== fact.content || !prior.verified)) {
      out.push({ id, path: fact.path, message: prior && !prior.verified ? "a language model cannot verify a fact; a person can, in the explorer" : prior ? "a language-model write changes it and leaves it verified; set provenance.verified to false" : "a language-model write creates it as verified; set provenance.verified to false" });
    } else if (source === "scan" && !prior) {
      out.push({ id, path: fact.path, message: "a scan creates it as verified; a scan may verify only facts recorded before it" });
    }
  }
  return out;
}

/** Why a language model's change to a fact waits for a person. */
export type ReviewReason = "verified" | "manual" | "edited";

export interface HeldFact {
  /** The fact: a document or an Observation. */
  id: string;
  /** The document it is in. */
  doc: string;
  /** `verified`: it is verified. `manual`: its origin is a person. `edited`: a person changed it in the explorer, or accepted a change to it. */
  reason: ReviewReason;
}

/**
 * Sorts what a write does to one existing document. `held`: facts it changes or deletes that
 * are verified or that a person wrote. `free`: every other fact it adds, changes or deletes.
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
    const reason: ReviewReason | undefined = fact.verified ? "verified" : fact.origin === "manual" ? "manual" : editedByPerson(id) ? "edited" : undefined;
    if (reason) held.push({ id, doc: before.id, reason });
    else if (next.get(id)?.content !== fact.content) free.push(id);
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
  // What each record vouches for. One that a language model wrote vouches for nothing.
  const vouched = new Map<string, string>();
  let before = new Map<string, string>();
  for (const { source, document } of versions) {
    const now = document ? recordsOf(document) : new Map<string, string>();
    for (const key of vouched.keys()) if (!now.has(key)) vouched.delete(key);
    if (source !== "llm") for (const [key, claim] of now) if (!before.has(key) || vouched.get(key) === before.get(key)) vouched.set(key, claim);
    before = now;
  }
  return new Set([...before].filter(([key, claim]) => vouched.get(key) !== claim).map(([key]) => key));
}

/** Ids of the facts that differ between two versions of a document (null: it did not exist). */
export function changedFacts(before: WasmsDocument | null, after: WasmsDocument | null): Set<string> {
  const a = before ? factsOf(before) : new Map<string, Fact>();
  const b = after ? factsOf(after) : new Map<string, Fact>();
  return new Set([...a.keys(), ...b.keys()].filter((id) => a.get(id)?.content !== b.get(id)?.content));
}

/**
 * A waiting change on top of a document that has changed since it was made, when the two changed
 * different facts: `base` is the version the change was made from (null: absent), `after` what it
 * makes of it, `now` the current one. Undefined when they conflict.
 */
export function mergeChange(base: WasmsDocument | null, after: WasmsDocument | null, now: WasmsDocument | null): WasmsDocument | null | undefined {
  const theirs = changedFacts(base, now);
  if (!theirs.size) return after;
  if (!base || !after || !now) return undefined;
  const mine = changedFacts(base, after);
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
  return same(changedFacts(now, merged), mine) && same(changedFacts(after, merged), theirs) ? merged : undefined;
}
