// Evidence references and the retention policy (ADR 0006; notes/m5-plan.md,
// "S3 as built"). Nothing here touches the database, so any Store
// implementation can use it.
import { canonicalJson, hashText, typeOfId, type Exchange, type WasmsDocument } from "@wasms/core";
import type { EvidenceLink, KeepReason } from "./types.js";

const HASH = /^sha256:[0-9a-f]{64}$/;

/**
 * `sample`: an entry of an Observation's `evidence`, which retention may drop.
 * `provenance`: a `provenance.evidence` entry. `reference`: any other evidence
 * reference (Finding, Control, technologies).
 */
export type LinkKind = EvidenceLink["kind"];

/** One reference from a document to an exchange, found by walking the document. */
export interface EvidenceRef {
  hash: string;
  /** JSON Pointer of the reference in the document. */
  pointer: string;
  /** The Observation the reference sits in, inside an Interaction. */
  observation?: string;
  kind: LinkKind;
  /** The Observation evidence entry's `role`. */
  role?: string;
  /** The Observation evidence entry's `pinned`. */
  pinned: boolean;
}

const escape = (key: string | number) => String(key).replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * Every exchange a document refers to: a `sha256:` string under a key named
 * `evidence`, the same test lint rule WASMS-L002 uses. Other hashes (GraphQL
 * document hashes, client bundle hashes, payload-set hashes) are not evidence.
 */
export function findEvidenceRefs(doc: WasmsDocument): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  const isInteraction = typeOfId(String((doc as { id?: unknown }).id)) === "interaction";
  const observations = isInteraction ? ((doc as { observations?: Array<{ id?: string }> }).observations ?? []) : [];
  const walk = (value: unknown, path: Array<string | number>, parent: unknown) => {
    if (typeof value === "string") {
      if (!HASH.test(value) || !path.includes("evidence")) return;
      const inObservation = isInteraction && path[0] === "observations" && typeof path[1] === "number";
      const observation = inObservation ? observations[path[1] as number]?.id : undefined;
      const sample = inObservation && path[2] === "evidence" && path.at(-1) === "ref";
      const entry = sample ? (parent as { role?: unknown; pinned?: unknown }) : undefined;
      refs.push({
        hash: value,
        pointer: path.map((p) => `/${escape(p)}`).join(""),
        ...(observation && { observation }),
        kind: sample ? "sample" : path.includes("provenance") ? "provenance" : "reference",
        ...(typeof entry?.role === "string" && { role: entry.role }),
        pinned: entry?.pinned === true,
      });
      return;
    }
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, i], value));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k], value);
  };
  walk(doc, [], undefined);
  return refs;
}

/** The hash of a body as stored, or of the full body when it was truncated. */
async function bodyKey(text: string | undefined, truncated: string | undefined, meta: { mimeType?: string; size?: number }): Promise<unknown> {
  if (truncated) return truncated;
  if (text !== undefined) return hashText(text);
  return { mimeType: meta.mimeType ?? null, size: meta.size ?? null };
}

/**
 * Two exchanges are duplicates when their request signature (method, URL and
 * request body) and their response (status and body) are the same. Headers
 * are left out: they carry dates, request ids and cookies that differ on
 * every request without telling a reader anything new.
 */
export async function duplicateKey(exchange: Exchange): Promise<string> {
  const { request, response } = exchange.entry;
  const t = exchange.truncated as unknown;
  const truncated = (Array.isArray(t) ? t : t ? [t] : []) as Array<{ part: string; originalHash: string }>;
  const original = (part: string) => truncated.find((t) => t.part === part)?.originalHash;
  return hashText(
    canonicalJson({
      method: request.method,
      url: request.url,
      request: await bodyKey(request.postData?.text, original("request-body"), { mimeType: request.postData?.mimeType }),
      status: response?.status ?? null,
      response: response ? await bodyKey(response.content?.text, original("response-body"), response.content ?? {}) : null,
    }),
  );
}

/** One exchange an Observation refers to, with what the policy needs to know about it. */
export interface Sample {
  hash: string;
  /** `startedDateTime` in milliseconds, when the exchange has one. */
  time?: number;
  /** Position of the reference in the Observation, used when times are missing or equal. */
  order: number;
  /** From duplicateKey; only needed when the Observation holds more than two exchanges. */
  duplicateKey?: string;
  /** Reasons that hold the exchange regardless of its place: pinned, linked to a Finding, or named by a pending changeset. */
  protectedBy: Array<"pinned" | "finding" | "pending">;
  /** The exchange marks a change of disposition (see dispositionChanges). */
  dispositionChange: boolean;
}

export interface SampleDecision {
  hash: string;
  keep: boolean;
  reasons: KeepReason[];
  /** For a dropped exchange: the kept exchange it duplicates. */
  duplicateOf?: string;
}

/** Orders samples by time; those without one follow, in reference order. */
export function orderSamples<T extends { time?: number; order: number }>(samples: T[]): T[] {
  return [...samples].sort((a, b) => {
    const ta = a.time ?? Number.POSITIVE_INFINITY;
    const tb = b.time ?? Number.POSITIVE_INFINITY;
    return ta !== tb ? ta - tb : a.order - b.order;
  });
}

/**
 * ADR 0006's policy for the exchanges of one Observation. Kept: the first and
 * the latest, those that mark a change of disposition, pinned ones, ones a
 * Finding or a pending changeset refers to, and one representative of every
 * other distinct exchange (by duplicateKey). Dropped: duplicates of a kept one.
 */
export function selectSamples(samples: Sample[]): SampleDecision[] {
  const ordered = orderSamples(samples);
  const decisions = new Map<string, SampleDecision>();
  ordered.forEach((s, i) => {
    const reasons: KeepReason[] = [];
    if (i === 0) reasons.push("first");
    if (i === ordered.length - 1) reasons.push("latest");
    if (s.dispositionChange) reasons.push("disposition-change");
    reasons.push(...s.protectedBy);
    decisions.set(s.hash, { hash: s.hash, keep: reasons.length > 0, reasons });
  });
  // Which kept exchange covers each distinct exchange; the earliest wins.
  const covered = new Map<string, string>();
  for (const s of ordered) if (decisions.get(s.hash)!.keep && s.duplicateKey && !covered.has(s.duplicateKey)) covered.set(s.duplicateKey, s.hash);
  for (const s of ordered) {
    const d = decisions.get(s.hash)!;
    if (d.keep) continue;
    const key = s.duplicateKey ?? s.hash;
    const original = covered.get(key);
    if (original) {
      d.duplicateOf = original;
    } else {
      d.keep = true;
      d.reasons.push("representative");
      covered.set(key, s.hash);
    }
  }
  return samples.map((s) => decisions.get(s.hash)!);
}

/**
 * Exchanges that mark a change of disposition in one Interaction, by
 * Observation. An Observation has one disposition at a time, so a change shows
 * across revisions: when a revision gives an Observation a different
 * disposition from the revision before, the exchanges that revision added to
 * it mark the change; if it added none, the latest one it held then does.
 * Entries with `role: "disposition-change"` in the current revision count too.
 * `revisions` is the Interaction's applied history, oldest first (null for a
 * revision that deleted it); `time` gives an exchange's start time.
 */
export function dispositionChanges(revisions: Array<WasmsDocument | null>, time: (hash: string) => number | undefined): Map<string, Set<string>> {
  const marked = new Map<string, Set<string>>();
  const mark = (observation: string, hash: string) => {
    if (!marked.has(observation)) marked.set(observation, new Set());
    marked.get(observation)!.add(hash);
  };
  type ObsState = { disposition?: string; refs: string[] };
  const read = (doc: WasmsDocument | null): Map<string, ObsState> => {
    const out = new Map<string, ObsState>();
    if (!doc) return out;
    for (const o of (doc as { observations?: Array<{ id: string; disposition?: string }> }).observations ?? []) out.set(o.id, { ...(o.disposition && { disposition: o.disposition }), refs: [] });
    for (const r of findEvidenceRefs(doc)) if (r.kind === "sample" && r.observation) out.get(r.observation)?.refs.push(r.hash);
    return out;
  };
  let before = new Map<string, ObsState>();
  for (const doc of revisions) {
    const now = read(doc);
    for (const [id, state] of now) {
      const prior = before.get(id);
      if (!prior?.disposition || !state.disposition || prior.disposition === state.disposition) continue;
      const added = state.refs.filter((h) => !prior.refs.includes(h));
      if (added.length) for (const h of added) mark(id, h);
      else if (state.refs.length) mark(id, orderSamples(state.refs.map((hash, order) => ({ hash, order, ...(time(hash) !== undefined && { time: time(hash) }) }))).at(-1)!.hash);
    }
    before = now;
  }
  const current = revisions.at(-1);
  if (current) for (const r of findEvidenceRefs(current)) if (r.kind === "sample" && r.observation && r.role === "disposition-change") mark(r.observation, r.hash);
  return marked;
}

/**
 * Removes exchanges from an Interaction's Observations. `drop` maps an
 * Observation id to the hashes to remove from its `evidence` and its
 * `provenance.evidence`. A dropped exchange that no Observation of the
 * Interaction samples any more also leaves the Interaction's other provenance
 * lists. Returns a new document.
 */
export function unlinkSamples<T extends WasmsDocument>(doc: T, drop: Map<string, Set<string>>): T {
  const out = structuredClone(doc) as T & { observations?: Array<{ id: string; evidence?: Array<{ ref: string }>; provenance?: { evidence?: string[] } }>; provenance?: { evidence?: string[] } };
  const dropped = new Set<string>();
  for (const o of out.observations ?? []) {
    const gone = drop.get(o.id);
    if (!gone?.size) continue;
    for (const h of gone) dropped.add(h);
    if (o.evidence) o.evidence = o.evidence.filter((e) => !gone.has(e.ref));
  }
  const stillSampled = new Set((out.observations ?? []).flatMap((o) => (o.evidence ?? []).map((e) => e.ref)));
  const prune = (holder: { provenance?: { evidence?: string[] } }, extra?: Set<string>) => {
    const p = holder.provenance;
    if (!p?.evidence) return;
    p.evidence = p.evidence.filter((h) => !(extra?.has(h) || (dropped.has(h) && !stillSampled.has(h))));
    if (!p.evidence.length) delete p.evidence;
  };
  for (const o of out.observations ?? []) prune(o, drop.get(o.id));
  prune(out);
  return out;
}
