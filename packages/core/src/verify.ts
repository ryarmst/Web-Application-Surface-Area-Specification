// Offline verification (ADR 0011, notes/m5-plan.md "Verification"). WASMS never
// sends requests (ADR 0019), so a fact is verified from what is already recorded:
//
// - evidence: an Observation whose linked exchanges all pass its response
//   signature, judged as WASMS-A001 judges them. An Observation with origin
//   `observed` was recorded from those exchanges (an importer read its status and
//   signature off them), so they cannot verify it: a scan's replay, a second
//   source or a person can. Its exchanges are still checked for contradictions.
//   The same holds for exchanges that a language model linked (ADR 0031);
// - corroboration: a fact recorded by two independent sources.
//
// verifyGraph is pure: it returns the documents to write, and the caller writes
// them as one changeset (a store) or to a folder.
import { CriterionError, evaluateCriteria } from "./criteria.js";
import { scopeFromExchange } from "./evidence.js";
import { entriesOf } from "./graphql.js";
import type { Graph } from "./graph.js";
import { proposeResponseSignature } from "./capture.js";
import { canonicalJson } from "./signature.js";
import type { Corroboration, AuthScheme, Criterion, Disposition, Exchange, HarEntry, Interaction, Observation, Provenance, State, WasmsDocument } from "./types.js";

/** Criteria matched by an exchange: true, false, or undefined when they cannot be decided. */
export function criteriaMatch(criteria: Criterion[] | undefined, scope: ReturnType<typeof scopeFromExchange>): boolean | undefined {
  if (!criteria?.length) return undefined;
  try {
    const r = evaluateCriteria(criteria, scope);
    return r.unresolved.length || r.note ? undefined : r.matched;
  } catch (err) {
    if (err instanceof CriterionError) return undefined; // WASMS-L018 reports invalid Criteria
    throw err;
  }
}

export interface EvidenceVerdict {
  /** `pass`: a signature for the Observation matched and nothing contradicts it. `undecided`: no signature decides. */
  verdict: "pass" | "fail" | "undecided";
  /** What contradicts the Observation: WASMS-A001's reasons. */
  reasons: string[];
  /** Why the exchange does not pass, when that is not one of the reasons (a different status, no signature). */
  detail?: string;
  /** The signature that decided a pass. */
  by?: "observation" | "interface" | "status";
}

/**
 * How one exchange bears on an Observation. The Observation's own signature decides
 * first; without one, the Interface's default signature for its disposition; without
 * that, the status and content type it records. Contradictions are those WASMS-A001
 * reports: the Observation's signature fails, the exchange matches the Interface's
 * signature for another disposition, or it matches an Auth Scheme's unauthenticated
 * signature while the Observation says otherwise. Of a GraphQL batch, only the
 * operations of the Interaction count, and one that bears the Observation out is enough.
 */
export function judgeEvidence(graph: Graph, interaction: Interaction, o: Observation, exchange: Exchange): EvidenceVerdict {
  const verdicts = entriesOf(interaction, exchange.entry).map((entry) => judgeEntry(graph, interaction, o, entry));
  return verdicts.find((v) => v.verdict === "pass") ?? verdicts[0] ?? { verdict: "undecided", reasons: [], detail: "the exchange is a batch without this operation" };
}

function judgeEntry(graph: Graph, interaction: Interaction, o: Observation, entry: HarEntry): EvidenceVerdict {
  const reasons: string[] = [];
  if (!entry.response) return { verdict: "undecided", reasons, detail: "the exchange has no response" };
  const iface = graph.interfaceOf(interaction);
  const state = graph.get(o.stateRef) as State | undefined;
  // A State without an Auth Scheme (Anonymous, say) is judged by the Interface's.
  const schemes = (state?.authSchemeRef ? [state.authSchemeRef] : (iface?.authSchemeRefs ?? [])).map((id) => graph.get(id) as AuthScheme | undefined).filter((s): s is AuthScheme => !!s);
  const scope = scopeFromExchange(entry);
  // An Observation's own signature says how its disposition shows here (a 404 that means
  // denied, say); the Interface's defaults judge only Observations without one.
  const own = criteriaMatch(o.response?.signature, scope);
  if (own === false) reasons.push("it does not match the Observation's response signature");
  const defaults = iface?.defaultSignatures ?? {};
  const disposition = o.disposition;
  const ownDefault = disposition ? criteriaMatch(defaults[disposition], scope) : undefined;
  if (disposition && own === undefined) {
    const others = (Object.keys(defaults) as Disposition[]).filter((d) => d !== disposition && criteriaMatch(defaults[d], scope) === true);
    if (others.length && ownDefault !== true) reasons.push(`it matches the Interface's ${others.join(" and ")} signature`);
  }
  const loggedOut = disposition && disposition !== "unauthenticated" ? schemes.find((s) => criteriaMatch(s.unauthenticatedSignature, scope) === true) : undefined;
  if (loggedOut) reasons.push(`it matches ${loggedOut.name}'s unauthenticated signature`);
  if (reasons.length) return { verdict: "fail", reasons };
  if (own === true) return { verdict: "pass", reasons, by: "observation" };
  if (own === undefined && ownDefault === true) return { verdict: "pass", reasons, by: "interface" };
  if (own === undefined && ownDefault === undefined && o.response?.status !== undefined) {
    const status = criteriaMatch(proposeResponseSignature(o.response.status, o.response.contentType), scope);
    if (status === true) return { verdict: "pass", reasons, by: "status" };
    if (status === false) return { verdict: "fail", reasons, detail: `it does not show the recorded status ${o.response.status}${o.response.contentType ? ` and content type ${o.response.contentType}` : ""}` };
  }
  // Not a contradiction: a default signature describes the usual response (a 200, say), and another (a 204) may mean the same.
  const why = ownDefault === false && own === undefined ? `it does not match the Interface's ${disposition} signature, and no other signature decides it` : "no signature decides it";
  return { verdict: "undecided", reasons, detail: `${why}: give the Observation a response signature${ownDefault === false ? "" : " or a status"}` };
}

/** One line of record for a fact: who or what asserted it. */
interface Line {
  origin: Provenance["origin"];
  source?: string;
}

/** Names one link from an Observation to an exchange. */
export const linkKey = (observation: string, hash: string): string => `${observation} ${hash}`;

/** Names one record: the fact, who recorded it, and the Observation when that is what attests its Interaction. */
export const recordKey = (fact: string, by: Partial<Corroboration>, observation = ""): string => JSON.stringify([fact, by.origin, by.source, by.sourceRef, observation]);

/**
 * Two records are independent when different named sources made them, and they are
 * not both inferences: two language models agreeing is not corroboration.
 */
export function independent(a: Line, b: Line): boolean {
  if (!a.source || !b.source || a.source === b.source) return false;
  return !(a.origin === "inferred" && b.origin === "inferred");
}

function corroborated(lines: Line[]): [Line, Line] | undefined {
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) if (independent(lines[i]!, lines[j]!)) return [lines[i]!, lines[j]!];
  return undefined;
}

const describe = (l: Line) => `${l.source} (${l.origin})`;

export interface VerifiedFact {
  /** The document, or the Observation inside an Interaction. */
  id: string;
  /** The document that holds it. */
  doc: string;
  rule: "evidence" | "corroboration";
  detail: string;
}

export interface UnverifiedFact {
  id: string;
  doc: string;
  /** `contradicted`: an exchange contradicts it; `undecided`: nothing decides; `missing`: an exchange is not available. */
  status: "contradicted" | "undecided" | "missing";
  detail: string;
  /** The fact is marked verified already. Verification never unmarks it; WASMS-A001 reports the contradiction. */
  verified: boolean;
}

export interface VerifyReport {
  /** Facts newly marked verified. */
  verified: VerifiedFact[];
  /** Facts already marked verified that the evidence or corroboration also supports. */
  confirmed: VerifiedFact[];
  /** Evidence-backed Observations that the evidence does not verify. */
  unverified: UnverifiedFact[];
  /**
   * Observations whose exchanges pass, but are no independent check: they have origin `observed`, so they were
   * recorded from those exchanges, or a language model chose the exchanges (`linkedByModel`). `verified`
   * says whether they are marked verified (by a person, a scan or corroboration, this run's included).
   */
  selfRecorded: Array<{ id: string; doc: string; verified: boolean; linkedByModel?: true }>;
}

export interface VerifyResult {
  /** Documents changed, in full. */
  documents: WasmsDocument[];
  report: VerifyReport;
}

export interface VerifyOptions {
  /** Stored exchanges by hash. Observations whose exchanges are missing are not verified by evidence. */
  exchanges: ReadonlyMap<string, Exchange>;
  /**
   * Records (recordKey) that a language model wrote, or that were made before it changed the fact.
   * They do not corroborate: a fact's own record then counts as the model's inference, and others not at all.
   */
  unreliable?: ReadonlySet<string>;
  /**
   * Links (linkKey) that a language model made, or that were made before it changed what the Observation says.
   * It can write an Observation to fit an exchange, so these alone verify nothing.
   */
  modelLinks?: ReadonlySet<string>;
}

/**
 * Marks facts verified that evidence or corroboration supports. An Observation verified
 * by evidence that inherits its provenance gets its own, with the origin, source and
 * confidence it inherited and the exchanges it was checked against. Observations with
 * origin `observed` are not verified by their own exchanges (see `selfRecorded`).
 * Nothing is marked unverified.
 */
export function verifyGraph(graph: Graph, options: VerifyOptions): VerifyResult {
  const report: VerifyReport = { verified: [], confirmed: [], unverified: [], selfRecorded: [] };
  const changed = new Map<string, WasmsDocument>();
  const editable = (doc: WasmsDocument): WasmsDocument => {
    let copy = changed.get(doc.id);
    if (!copy) changed.set(doc.id, (copy = structuredClone(doc)));
    return copy;
  };

  const reliable = (...record: Parameters<typeof recordKey>) => !options.unreliable?.has(recordKey(...record));
  // The records of a fact: its own, and those of other sources.
  const linesOf = (id: string, { origin, source, corroboratedBy = [] }: Provenance): Line[] => [
    reliable(id, { origin, source }) ? { origin, ...(source && { source }) } : { origin: "inferred", source: "llm" },
    ...corroboratedBy.filter((c) => reliable(id, c)),
  ];

  for (const doc of graph.all()) {
    const prov = (doc as { provenance?: Provenance }).provenance;
    const interaction = doc.id.startsWith("int_") ? (doc as Interaction) : undefined;

    // ----- evidence: each Observation with linked exchanges -----
    for (const o of interaction?.observations ?? []) {
      const refs = [...new Set((o.evidence ?? []).map((e) => e.ref))];
      if (!refs.length) continue;
      const effective = o.provenance ?? prov;
      const already = !!effective?.verified;
      const missing = refs.filter((r) => !options.exchanges.get(r));
      if (missing.length) {
        report.unverified.push({ id: o.id, doc: doc.id, status: "missing", detail: `${missing.length} of ${refs.length} linked exchange${refs.length === 1 ? " is" : "s are"} not available`, verified: already });
        continue;
      }
      const verdicts = refs.map((r) => ({ ref: r, ...judgeEvidence(graph, interaction!, o, options.exchanges.get(r)!) }));
      const failed = verdicts.find((v) => v.verdict === "fail");
      const undecided = verdicts.find((v) => v.verdict === "undecided");
      if (failed || undecided) {
        const v = (failed ?? undecided)!;
        report.unverified.push({ id: o.id, doc: doc.id, status: failed ? "contradicted" : "undecided", detail: `exchange ${v.ref.slice(7, 19)}…: ${v.reasons.length ? v.reasons.join("; ") : v.detail}`, verified: already });
        continue;
      }
      // Recorded from these exchanges: passing them is no independent check.
      if (effective?.origin === "observed") {
        report.selfRecorded.push({ id: o.id, doc: doc.id, verified: already });
        continue;
      }
      if (refs.every((r) => options.modelLinks?.has(linkKey(o.id, r)))) {
        report.selfRecorded.push({ id: o.id, doc: doc.id, verified: already, linkedByModel: true });
        continue;
      }
      const by = [...new Set(verdicts.map((v) => v.by))].join(", ");
      const fact: VerifiedFact = { id: o.id, doc: doc.id, rule: "evidence", detail: `${refs.length} exchange${refs.length === 1 ? "" : "s"} pass${refs.length === 1 ? "es" : ""} its ${by} signature` };
      if (already && o.provenance) {
        report.confirmed.push(fact);
        continue;
      }
      // Verified so far only by inheritance from its Interaction: it gets its own record, so the evidence check is on record.
      if (already) fact.detail += " (it was verified only through its Interaction)";
      const target = (editable(doc) as Interaction).observations!.find((x) => x.id === o.id)!;
      if (target.provenance) target.provenance.verified = true;
      else {
        // The origin says who asserted it (a spec, a person); the evidence is what checked it.
        const { evidence: _e, corroboratedBy: _c, review: _r, ...inherited } = prov ?? { origin: "manual" as const, verified: false, confidence: 0.9 };
        // What a person accepted stays accepted. A question about the Interaction is not one about each result.
        target.provenance = { ...inherited, verified: true, evidence: refs, ...(prov?.review?.state === "accepted" && { review: prov.review }) };
      }
      report.verified.push(fact);
    }

    // ----- corroboration: the document's own record and other sources -----
    if (prov) {
      const lines = linesOf(doc.id, prov);
      // Observations an Interaction holds with their own record also attest it, unless they are inferences.
      for (const { id, provenance: p } of interaction?.observations ?? []) {
        if (p && (p.origin === "observed" || p.origin === "manual") && reliable(doc.id, { origin: p.origin, source: p.source }, id)) lines.push(p);
      }
      const pair = corroborated(lines);
      if (pair) {
        const fact: VerifiedFact = { id: doc.id, doc: doc.id, rule: "corroboration", detail: `recorded by ${describe(pair[0])} and ${describe(pair[1])}` };
        if (prov.verified) report.confirmed.push(fact);
        else {
          (editable(doc) as { provenance: Provenance }).provenance.verified = true;
          report.verified.push(fact);
        }
      }
    }
    // Observations with their own record and other sources.
    for (const o of interaction?.observations ?? []) {
      const own = o.provenance;
      if (!own?.corroboratedBy?.length) continue;
      const pair = corroborated(linesOf(o.id, own));
      if (!pair) continue;
      const fact: VerifiedFact = { id: o.id, doc: doc.id, rule: "corroboration", detail: `recorded by ${describe(pair[0])} and ${describe(pair[1])}` };
      const current = (changed.get(doc.id) as Interaction | undefined)?.observations?.find((x) => x.id === o.id)?.provenance ?? own;
      if (current.verified) {
        if (!report.verified.some((f) => f.id === o.id)) report.confirmed.push(fact);
        continue;
      }
      (editable(doc) as Interaction).observations!.find((x) => x.id === o.id)!.provenance!.verified = true;
      for (const s of report.selfRecorded) if (s.id === o.id) s.verified = true;
      report.verified.push(fact);
    }
  }
  const documents = [...changed.values()].filter((d) => canonicalJson(d) !== canonicalJson(graph.get(d.id)));
  return { documents, report };
}
