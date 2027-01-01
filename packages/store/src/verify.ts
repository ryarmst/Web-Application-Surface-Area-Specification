// `wasms verify` on a store: offline verification (core's verifyGraph) written as one changeset.
import { Graph, linkKey, verifyGraph, type Exchange, type Provenance, type VerifyReport, type WasmsDocument } from "@wasms/core";
import { modelLinks, modelNamedSessions, modelReadResults, unreliableRecords } from "./rules.js";
import type { ApplyResult, ChangeMeta, Store } from "./types.js";

/** The tool of an import for which a language model named the State that sent the requests. */
export const MODEL_NAMED_STATE = "wasms mcp (State named by the model)";
const TRAFFIC_IMPORT = /^wasms import (har|burp)\b/;

export interface VerifyAppOptions {
  /** Work out and report what would be marked, and write nothing. */
  dryRun?: boolean;
  /** Queue the changeset for review instead of applying it. */
  pending?: boolean;
  /** Recorded on the changeset (default: source cli, tool `wasms verify`). */
  meta?: ChangeMeta;
}

export interface VerifyAppResult {
  report: VerifyReport;
  /** Documents the changeset writes (or, on a dry run, would write). */
  documents: WasmsDocument[];
  changeset?: ApplyResult["changeset"];
}

/** Verifies an application's facts from its stored evidence and corroboration. */
export async function verifyApp(store: Store, slug: string, options: VerifyAppOptions = {}): Promise<VerifyAppResult> {
  const graph = new Graph((await store.listDocuments(slug)).map((d) => d.document));
  const exchanges = new Map<string, Exchange>();
  // Only what an Observation links: verification reads nothing else.
  const linked = new Set(graph.interactions.flatMap((i) => (i.observations ?? []).flatMap((o) => (o.evidence ?? []).map((e) => e.ref))));
  for (const hash of linked) {
    const e = await store.getExchange(slug, hash);
    if (e) exchanges.set(hash, e);
  }
  let { documents, report } = verifyGraph(graph, { exchanges });
  // A language model may name any source, link any exchange, or change a fact that others recorded. The history tells
  // which records and links still hold.
  const unreliable = new Set<string>();
  const links = new Set<string>();
  const historyOf = async (id: string) => (await store.history(slug, id)).reverse().map((r) => ({ source: r.source, tool: r.tool, document: r.document ?? null }));
  type Versions = Awaited<ReturnType<typeof historyOf>>;
  /** The versions of these imports as if a language model had written them. */
  const asModel = (versions: Versions, imports: (tool: string) => boolean) => versions.map((v) => (v.tool && imports(v.tool) ? { ...v, source: "llm" as const } : v));
  const named = (tool: string) => tool === MODEL_NAMED_STATE;
  // What a language model said about a document counts once a person accepted the document, or it is verified.
  const settled = (d: { provenance?: Provenance } | undefined) => !d || d.provenance?.verified || d.provenance?.review?.state === "accepted";
  const once = <T>(work: (id: string) => Promise<T>) => {
    const known = new Map<string, Promise<T>>();
    return (id: string) => known.get(id) ?? known.set(id, work(id)).get(id)!;
  };
  const sessionsByModel = once(async (id) => !settled(graph.get(id)) && modelNamedSessions(asModel(await historyOf(id), named)));
  const resultsByModel = once(async (id) => (settled(graph.get(id)) ? new Set<string>() : modelReadResults(await historyOf(id))));
  for (const id of new Set([...report.verified, ...report.confirmed].map((f) => f.doc))) {
    const versions = await historyOf(id);
    for (const record of unreliableRecords(versions)) unreliable.add(record);
    for (const link of modelLinks(asModel(versions, named))) links.add(link);
    // An import links an exchange to the Observation that its State and its result lead to. Where a language model said
    // which these are, the link rests on its word.
    const interaction = graph.interactions.find((i) => i.id === id);
    if (!interaction?.observations?.length) continue;
    const byImport = modelLinks(asModel(versions, (tool) => named(tool) || TRAFFIC_IMPORT.test(tool)));
    for (const o of interaction.observations) {
      const refs = (o.evidence ?? []).map((e) => e.ref).filter((ref) => byImport.has(linkKey(o.id, ref)));
      if (!refs.length) continue;
      const byModel = async (holder: string) => !!o.disposition && (await resultsByModel(holder)).has(o.disposition);
      const result = (await byModel(id)) || (await byModel(interaction.interfaceRef));
      // A recording that names its State needs nobody's word for it.
      const unnamed = (ref: string) => exchanges.get(ref)?.state !== graph.get(o.stateRef)?.name;
      for (const ref of refs) if (result || (unnamed(ref) && (await sessionsByModel(o.stateRef)))) links.add(linkKey(o.id, ref));
    }
  }
  if (unreliable.size || links.size) ({ documents, report } = verifyGraph(graph, { exchanges, unreliable, modelLinks: links }));
  if (options.dryRun || !documents.length) return { report, documents };
  const meta: ChangeMeta = options.meta ?? { source: "cli", tool: "wasms verify" };
  const result = await store.apply(
    slug,
    { put: documents },
    { ...meta, message: meta.message ?? `Verify ${report.verified.length} fact${report.verified.length === 1 ? "" : "s"} from evidence and corroboration` },
    { pending: !!options.pending },
  );
  return { report, documents, ...(result.changeset && { changeset: result.changeset }) };
}
