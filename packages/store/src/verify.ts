// `wasms verify` on a store: offline verification (core's verifyGraph) written as one changeset.
import { Graph, verifyGraph, type Exchange, type VerifyReport, type WasmsDocument } from "@wasms/core";
import { modelLinks, unreliableRecords } from "./rules.js";
import type { ApplyResult, ChangeMeta, Store } from "./types.js";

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
  for (const id of new Set([...report.verified, ...report.confirmed].map((f) => f.doc))) {
    const versions = (await store.history(slug, id)).reverse().map((r) => ({ source: r.source, document: r.document ?? null }));
    for (const record of unreliableRecords(versions)) unreliable.add(record);
    for (const link of modelLinks(versions)) links.add(link);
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
