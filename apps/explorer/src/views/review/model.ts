import { typeOfId, type Graph, type Interaction, type ObjectType, type Observation, type Provenance, type WasmsDocument } from "@wasms/core";
import type { MappingProblem } from "@wasms/materialize";
import { TYPE_ORDER } from "../../design/objectTypes";
import type { Changeset, Doc } from "../../model/edit";
import { evidenceIn } from "../../panes/inspector/evidence";

/** What the board lists: what needs a person, everything nobody reviewed, what waits for an agent, and what was accepted. */
export const FILTERS = ["open", "all", "rework", "accepted"] as const;
export type Filter = (typeof FILTERS)[number];

/** Below this, the source said that it was unsure: a model that gives no confidence is recorded with 0.5, and importers give more. */
export const LOW_CONFIDENCE = 0.5;

/** A note on one fact: a question to a person, or what a person wants changed. */
export interface Note {
  /** The document or the Observation that holds the note. */
  id: string;
  text: string;
}

/** One document, with the Observations in it. */
export interface Card {
  id: string;
  type: ObjectType;
  /** 0 question, 1 failed check, 2 check warning, 3 low confidence, 4 the rest. */
  rank: number;
  questions: Note[];
  /** Changes a person asked for and no agent has made yet. */
  comments: Note[];
  problems: MappingProblem[];
  /** Nobody reviewed the document or one of its Observations, or a question about it is open. */
  unreviewed: boolean;
  accepted: boolean;
  /** The lowest confidence among the facts that nobody reviewed. */
  confidence: number;
}

type Fact = { id: string; provenance: Provenance };

/** The facts of a document that carry provenance: itself, and the Observations that do not inherit it. */
function factsIn(doc: WasmsDocument): Fact[] {
  const { observations = [] } = doc as Partial<Interaction>;
  return [doc as unknown as Fact, ...(observations as unknown as Fact[])].filter((f) => f.provenance);
}

/** Questions that wait for an answer, for the count on the tab. */
export function countQuestions(graph: Graph): number {
  let n = 0;
  for (const { doc } of graph.documents.values()) if (factsIn(doc).some((f) => f.provenance.review?.state === "question")) n++;
  return n;
}

function cardOf(doc: WasmsDocument, type: ObjectType, problems: MappingProblem[]): Card {
  const facts = factsIn(doc);
  const notes = (state: string) => facts.flatMap(({ id, provenance: { review } }): Note[] => (review?.state === state ? [{ id, text: review.note ?? "" }] : []));
  const questions = notes("question");
  const comments = notes("rework");
  // What a person wrote needs no review by one.
  const open = facts.filter(({ provenance: p }) => p.review?.state === "question" || (!p.review && p.origin !== "manual"));
  const accepted = facts.some((f) => f.provenance.review?.state === "accepted");
  const unsure = open.filter((f) => !f.provenance.verified).map((f) => f.provenance.confidence);
  const confidence = Math.min(1, ...unsure);
  // A behaviour that somebody noticed is a remark, and there can be hundreds.
  const low = confidence < LOW_CONFIDENCE && (doc as { kind?: string }).kind !== "behavior";
  // A person who accepted it saw what the checks say.
  const shown = open.length || !accepted ? problems : [];
  const rank = questions.length ? 0 : shown.some((p) => p.level === "error") ? 1 : shown.length ? 2 : low ? 3 : 4;
  return { id: doc.id, type, rank, questions, comments, problems: shown, unreviewed: open.length > 0 || (shown.length > 0 && !comments.length), accepted, confidence };
}

/** Every document as a card, most in need of a person first. */
export function cardsOf(graph: Graph, problems: MappingProblem[] = []): Card[] {
  const byId = new Map<string, MappingProblem[]>();
  for (const p of problems) if (p.interaction) (byId.get(p.interaction) ?? byId.set(p.interaction, []).get(p.interaction)!).push(p);
  const cards: Card[] = [];
  for (const [id, { doc }] of graph.documents) {
    const type = typeOfId(id);
    if (type) cards.push(cardOf(doc, type, byId.get(id) ?? []));
  }
  // The sort is stable, so that cards of one kind keep the order of the model.
  return cards.sort((a, b) => a.rank - b.rank || (a.rank === 3 ? a.confidence - b.confidence : 0) || TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
}

/** Whether a filter shows a card. One with a comment waits for an agent, so it does not ask for a person unless a question is open too. */
export function shows(filter: Filter, card: Card): boolean {
  const sentBack = card.comments.length > 0;
  switch (filter) {
    case "open":
      return card.unreviewed && card.rank < 4 && (!sentBack || card.questions.length > 0);
    case "all":
      return card.unreviewed;
    case "rework":
      return sentBack;
    case "accepted":
      return card.accepted && !card.unreviewed && !sentBack;
  }
}

/** Accepting settles every fact on the card except one with a comment, which stays until an agent or the person deals with it. */
export const canAccept = (card: Card) => card.unreviewed;

// ----- what a person decides -----

const review = (fact: Doc) => (fact.provenance as Provenance | undefined)?.review;

/** Accepts a document as it is, and with it the Observations that have a status of their own. */
export function accept(set: Changeset, id: string): void {
  const doc = set.object(id);
  const facts = [doc, ...((doc.observations as Doc[] | undefined) ?? [])].filter((f) => f.provenance);
  for (const fact of facts) if (review(fact)?.state !== "rework" && review(fact)?.state !== "accepted") (fact.provenance as Provenance).review = { state: "accepted" };
}

/** Sends one fact back with a note. The answer to a question repeats it, because the note is all that the agent sees. */
export function comment(set: Changeset, id: string, note: string): void {
  const fact = set.object(id);
  const owner = set.graph.observation(id)?.interaction.id;
  if (!fact.provenance && owner) {
    // It inherits its provenance, and the comment is about it alone.
    const { review: _review, evidence: _evidence, corroboratedBy: _corroboratedBy, notes: _notes, ...inherited } = set.doc(owner).provenance as Provenance;
    fact.provenance = inherited;
  }
  const asked = review(fact);
  (fact.provenance as Provenance).review = { state: "rework", note: asked?.state === "question" ? `${note}\n\nThis answers: ${asked.note}` : note };
}

/** Takes back what a person decided on a card, comments or acceptance, so that it is unreviewed again. */
export function withdraw(set: Changeset, id: string, state: "rework" | "accepted"): void {
  const doc = set.object(id);
  for (const fact of [doc, ...((doc.observations as Doc[] | undefined) ?? [])]) if (review(fact)?.state === state) delete (fact.provenance as Provenance).review;
}

// ----- where a fact was seen -----

/** An exchange that shows an object, and what it was recorded for. */
export interface Seen {
  hash: string;
  /** The Interaction or Observation it belongs to, when that is not the object itself. */
  via?: string;
}

const first = (o: Observation | undefined) => (o?.evidence?.find((e) => e.role === "first") ?? o?.evidence?.[0])?.ref;

/** The exchanges that an object other than an Interaction came from: its own, or else one for each place that uses it. */
export function seenIn(graph: Graph, id: string): Seen[] {
  const own = evidenceIn(graph.get(id)).map((hash): Seen => ({ hash }));
  if (own.length) return own;
  const interactions = new Map<string, Interaction>();
  const observations: Observation[] = [];
  const take = (i: Interaction) => interactions.set(i.id, i);
  const type = typeOfId(id);
  if (type === "interface") graph.interactionsOf(id).forEach(take);
  else if (type === "targetScope") graph.interfaces.filter((f) => f.targetScopeRef === id).forEach((f) => graph.interactionsOf(f.id).forEach(take));
  else
    for (const { from } of graph.edgesOf(id).incoming) {
      const seen = graph.observation(from);
      if (seen) observations.push(seen.observation);
      else if (typeOfId(from) === "interaction") take(graph.get(from) as Interaction);
    }
  const out = new Map<string, Seen>();
  for (const o of observations) {
    const hash = first(o);
    if (hash && !out.has(hash)) out.set(hash, { hash, via: o.id });
  }
  for (const i of interactions.values()) {
    const hash = (i.observations ?? []).map(first).find(Boolean);
    if (hash && !out.has(hash)) out.set(hash, { hash, via: i.id });
  }
  return [...out.values()];
}

// ----- text -----

/** Parts of a document that a card shows in another way, or that say nothing about the application. */
const NOT_LISTED = new Set(["$schema", "id", "applicationRef", "name", "slug", "description", "provenance", "evidence", "observations", "representation", "extensions", "tags"]);

/** The fields of a document that a card lists, as they are stored. New fields of the specification show up by themselves. */
export const fieldsOf = (doc: WasmsDocument): Array<[string, unknown]> => Object.entries(doc).filter(([key, v]) => !NOT_LISTED.has(key) && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length));

/** "targetScopeRef" as "Target scope", "roleRefs" as "Roles". */
export function fieldLabel(key: string): string {
  const words = key.replace(/Refs$/, "s").replace(/Ref$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A stored value in one line of text, with names in place of ids. */
export function brief(graph: Graph, value: unknown): string {
  if (typeof value === "string") return typeOfId(value) && graph.has(value) ? (graph.get(value)?.name ?? graph.observation(value)?.observation.name ?? value) : value;
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map((v) => brief(graph, v)).join(value.some((v) => v && typeof v === "object") ? "; " : ", ");
  const { id: _id, extensions: _extensions, provenance: _provenance, name, ...rest } = value as Record<string, unknown>;
  const parts = Object.entries(rest);
  if (name === undefined && parts.length === 1) return brief(graph, parts[0]![1]);
  return [...(name === undefined ? [] : [String(name)]), ...parts.map(([key, v]) => `${fieldLabel(key).toLowerCase()} ${brief(graph, v)}`)].join(", ");
}

/** What an Interaction takes, whatever its protocol, with where each value goes. */
export function parametersOf(interaction: Interaction): Array<{ name: string; where?: string }> {
  const rep = interaction.representation as unknown as Record<string, Array<{ name: string; in?: string }> | undefined>;
  return ["parameters", "variables", "arguments", "headers"].flatMap((key) => (Array.isArray(rep[key]) ? rep[key] : []).map((p) => ({ name: p.name, where: p.in ?? (key === "headers" ? "header" : undefined) })));
}

/** The values an Observation was made with. */
export const inputsOf = (graph: Graph, o: Observation): string =>
  (o.inputs ?? []).map(({ parameter, name, location: _location, bodyPath: _bodyPath, shapeRef: _shapeRef, description: _description, ...source }) => `${parameter ?? name ?? "?"}: ${"literal" in source ? brief(graph, source.literal) : brief(graph, source)}`).join(", ");
