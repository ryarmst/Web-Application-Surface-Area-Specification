// ingest_capture and map_traffic (notes/l3-design.md; ADR 0031): a model decides what captured requests mean, and code
// applies each decision to every stored exchange and checks the result.
import { Graph, classifyResult, criteriaMatch, graphqlError, isSoapFault, lintGraph, nameOf, scopeFromExchange, typeOfId, type Exchange, type HarEntry, type Interaction, type Interface, type LintFinding, type WasmsDocument } from "@wasms/core";
import { ImportError, describeCredential, hashOfKey, keysOf, planDecisions, type Decision, type ImportReport, type MappingPlan, type Reading } from "@wasms/import";
import { describeMapping } from "@wasms/materialize";
import { MODEL_NAMED_STATE, StoreError, type ApplyOptions, type ApplyResult, type HeldFact } from "@wasms/store";
import { readFrom } from "./captures.js";
import { heldLines, introduced, settleProvenance } from "./propose.js";
import type { LoadedApp, ModelSource } from "./source.js";
import { capped, count, label, oneLine } from "./text.js";
import { QueryError, resolve } from "./tools.js";

const TOOL = "wasms mcp";
const short = (hash: string) => hash.slice(7, 19);

/** What is unclear in the traffic, for a person or a model to decide. */
function openPoints(graph: Graph, exchanges: Iterable<Exchange>, placed: ReadonlyMap<string, Reading>, report: ImportReport): string[] {
  const out: string[] = [];
  for (const s of report.sessions.slice(0, 20)) out.push(`Session ${s.session} (${oneLine(s.carriedBy, 80)}, ${count(s.requests, "request")}, such as ${short(s.exchange)}) belongs to no State. Decide with session.`);
  if (report.sessions.length > 20) out.push(`${report.sessions.length - 20} more sessions belong to no State.`);
  for (const c of report.credentials.slice(0, 10)) out.push(`${describeCredential({ ...c, name: oneLine(c.name, 80) }, short(c.exchange))} If each user has a value of their own, it carries the session: Decide with session. Leave it when it names the client application.`);
  const unclear = new Map<string, string[]>();
  for (const [hash, { key, entry }] of [...exchanges].flatMap((e) => keysOf(e).map((k) => [e.hash, k] as const))) {
    const at = placed.get(key);
    if (at?.disposition !== "error" || !(graphqlError(entry) || isSoapFault(entry))) continue;
    // A Fault comes with status 500, whatever it means. Somebody may have decided that it is an error.
    const interaction = graph.get(at.interaction) as Interaction | undefined;
    if (!interaction || classifyResult(graph, interaction, entry).when) continue;
    const known = (graph.get(interaction.interfaceRef) as Interface | undefined)?.defaultSignatures?.error;
    if (!known || criteriaMatch(known, scopeFromExchange(entry)) !== true) (unclear.get(at.interaction) ?? unclear.set(at.interaction, []).get(at.interaction)!).push(hash);
  }
  for (const [id, hashes] of [...unclear].slice(0, 20)) out.push(`${label(graph, id)}: ${count(hashes.length, "answer")} with an error that no known code explains, such as ${short(hashes[0]!)}, read as error. If it means denied or invalid, decide with disposition.`);
  const asked = questions(graph);
  if (asked.length) out.push(`${count(asked.length, "question")} to a person: ${asked.slice(0, 10).map(({ id, note }) => `${label(graph, id)}: ${oneLine(note, 300)}`).join(" | ")}${asked.length > 10 ? " | …" : ""}`);
  return out;
}

function questions(graph: Graph): Array<{ id: string; note: string }> {
  const facts = graph.all().flatMap((d) => [d, ...((d as Partial<Interaction>).observations ?? [])]) as Array<{ id: string; provenance?: { review?: { state: string; note?: string } } }>;
  return facts.flatMap(({ id, provenance }) => (provenance?.review?.state === "question" ? [{ id, note: provenance.review.note ?? "" }] : []));
}

/** The requests by the Interaction they belong to, the most frequent first. */
function groups(graph: Graph, exchanges: ReadonlyMap<string, Exchange>, placed: ReadonlyMap<string, Reading>, max: number): string[] {
  const by = new Map<string, Array<{ hash: string; result: string }>>();
  for (const [key, at] of placed) {
    const hash = hashOfKey(key);
    const status = exchanges.get(hash)?.entry.response?.status;
    (by.get(at.interaction) ?? by.set(at.interaction, []).get(at.interaction)!).push({ hash, result: `${at.disposition} ${status ?? "no response"}` });
  }
  const rows = [...by].sort((a, b) => b[1].length - a[1].length);
  const lines = rows.slice(0, max).map(([id, all]) => {
    const results = new Map<string, string[]>();
    for (const { hash, result } of all) (results.get(result) ?? results.set(result, []).get(result)!).push(hash);
    return `  ${id}  ${oneLine(nameOf(graph, id), 120)}  | ${count(all.length, "exchange")} | ${[...results].map(([r, h]) => `${r} ×${h.length} (${h.slice(0, 2).map(short).join(", ")})`).join("; ")}`;
  });
  return [...lines, ...(rows.length > max ? [`  … ${rows.length - max} more; use find with type interaction.`] : [])];
}

const tally = (record: Record<string, number>) => Object.entries(record).map(([type, n]) => `${n} ${type}`).join(", ");

export async function ingestCapture(source: ModelSource, args: { app: string; file: string; state?: string; name?: string }, actor?: string): Promise<string> {
  if (!source.ingest || !source.captures) throw new QueryError("This server imports no captures.");
  let entries: HarEntry[];
  let result;
  try {
    const capture = await readFrom(source.captures, args.file);
    entries = capture.entries;
    const states = args.state ? entries.map(() => args.state) : capture.states;
    result = await source.ingest(args.app, entries, { format: capture.format, sourceRef: args.file, ...(states && { states }), ...(args.state && { tool: MODEL_NAMED_STATE }), ...(args.name && { name: args.name }), ...(actor && { actor }) });
  } catch (err) {
    if (err instanceof ImportError || err instanceof StoreError) throw new QueryError(`Nothing was imported: ${oneLine(err.message, 500)}`);
    throw err;
  }
  const { report, changeset, placed } = result;
  const out = [`Read ${count(report.entries, "request")} from ${oneLine(args.file)} into ${args.app}: ${count(report.exchanges, "distinct exchange")} stored${report.skipped.static ? `, ${report.skipped.static} for static files left out` : ""}${report.skipped.other ? `, ${report.skipped.other} that are no HTTP requests left out` : ""}${report.leftOut ? `, ${report.leftOut} stored but not modelled, as decided earlier` : ""}.`];
  if (!changeset) out.push("The model already explained all of it.");
  else if (changeset.status === "pending") {
    out.push(`The drafts wait for review as ${changeset.id}. The model does not have them until a person accepts them under Changes in the explorer.`);
    return out.join("\n");
  } else out.push(`Drafted as ${changeset.id}. Created: ${tally(report.created) || "nothing"}. Updated: ${tally(report.updated) || "nothing"}.`);
  const app = await source.load(args.app);
  if (!app) return out.join("\n");
  const stored = await readExchanges(source, args.app, [...new Set([...placed.keys()].map(hashOfKey))]);
  if (placed.size) out.push("Exchanges by Interaction, with samples for get_evidence (list_exchanges has them all):", ...groups(app.graph, stored, placed, 60));
  const open = openPoints(app.graph, stored.values(), placed, report);
  if (open.length) out.push("Open points:", ...open.map((o) => `- ${o}`));
  if (report.notes.length) out.push("Notes:", ...report.notes.slice(0, 15).map((n) => `- ${oneLine(n, 400)}`));
  out.push(...describeMapping(report.mapping, 15).map((l) => oneLine(l, 400)));
  return capped(out.join("\n"), "");
}

export async function readExchanges(source: ModelSource, slug: string, hashes: string[]): Promise<Map<string, Exchange>> {
  const out = new Map<string, Exchange>();
  for (let i = 0; i < hashes.length; i += 64) for (const e of await Promise.all(hashes.slice(i, i + 64).map((h) => source.exchange(slug, h)))) if (e) out.set(e.hash, e);
  return out;
}

/** What a client sends: as Decision, but `on` can also be a name. */
export type DecisionRequest = Decision;

export const merged = (documents: WasmsDocument[], plan: Pick<MappingPlan, "documents" | "deleted">): WasmsDocument[] => {
  const changed = new Set([...plan.documents.map((d) => d.id), ...plan.deleted]);
  return [...documents.filter((d) => !changed.has(d.id)), ...plan.documents];
};

export async function mapTraffic(source: ModelSource, open: () => Promise<LoadedApp>, args: { decisions?: DecisionRequest[]; message?: string; dryRun?: boolean }, actor?: string): Promise<string> {
  const { slug } = await open();
  if (!source.write || !(await source.writable?.(slug))) throw new QueryError(`${slug} is served read-only. Only applications in a store can be changed (wasms store import copies a folder into one).`);
  const evidence = await source.evidence(slug);
  const exchanges = await readExchanges(source, slug, evidence);
  if (![...exchanges.values()].some((e) => /^wasms import /.test(e.source ?? ""))) throw new QueryError(`${slug} has no exchanges from a capture.${source.ingest ? " Import one with ingest_capture." : ""}`);
  const stored = new Set(evidence);
  const decisions = args.decisions ?? [];

  /** Plans the decisions on a model, and refuses a result that is broken. */
  const planOn = async (documents: WasmsDocument[], asked: DecisionRequest[]): Promise<MappingPlan> => {
    const graph = new Graph(documents);
    let plan: MappingPlan;
    try {
      const wanted = asked.map((d) => (d.kind === "disposition" ? { ...d, on: resolve(graph, d.on, ["interaction", "interface"]) } : d));
      plan = await planDecisions(documents, exchanges.values(), wanted);
    } catch (err) {
      if (err instanceof ImportError) throw new QueryError(oneLine(err.message, 1000));
      throw err;
    }
    for (const d of plan.documents) if (graph.get(d.id)) settleProvenance(graph.get(d.id) as WasmsDocument, d as unknown as Record<string, unknown>);
    const next = new Graph(merged(documents, plan));
    const errors = introduced(lintGraph(graph, { level: "error", evidence: stored }), lintGraph(next, { level: "error", evidence: stored }));
    const say = (f: LintFinding) => `- ${f.rule} ${f.id ? label(next, f.id) : slug}${f.path ?? ""}: ${oneLine(f.message, 300)}`;
    if (errors.length) throw new QueryError(`The change would break the model:\n${errors.slice(0, 20).map(say).join("\n")}`);
    return plan;
  };
  const write = async (documents: WasmsDocument[], plan: MappingPlan, asked: DecisionRequest[], options: ApplyOptions = {}): Promise<{ held: HeldFact[]; result?: ApplyResult }> => {
    const before = new Map(documents.map((d) => [d.id, d]));
    const expected = Object.fromEntries([...plan.documents.map((d) => d.id), ...plan.deleted].map((id) => [id, before.get(id) ?? null]));
    const message = args.message?.trim() || (asked.length ? `Map traffic: ${asked.map((d) => d.kind).join(", ")}` : "Map the stored exchanges again");
    try {
      const result = await source.write!(slug, { put: plan.documents, delete: plan.deleted }, { source: "llm", tool: TOOL, message, ...(actor && { actor }) }, { expected, ...options });
      return { held: result.held ?? [], result };
    } catch (err) {
      if (err instanceof StoreError && err.code === "review") return { held: (err.details as { held: HeldFact[] }).held };
      throw err;
    }
  };
  const retry = async <T>(run: (documents: WasmsDocument[]) => Promise<T>): Promise<T> => {
    // Somebody else may write in between. The decisions are then applied to what there is now.
    for (let attempt = 1; ; attempt++) {
      try {
        return await run((await open()).graph.all());
      } catch (err) {
        if (!(err instanceof StoreError)) throw err;
        if (err.code !== "conflict" || attempt === 4) throw new QueryError(`Nothing was written: ${oneLine(err.message, 500)}`);
      }
    }
  };

  const out: string[] = [];
  const effects = (plan: MappingPlan, first = 1) => plan.effects.map((e, n) => `${first + n}. ${oneLine(e, 400)}`);
  const changes = (documents: WasmsDocument[], plan: MappingPlan) => {
    const had = new Set(documents.map((d) => d.id));
    const types = (ids: string[]) => tally(ids.reduce<Record<string, number>>((all, id) => ({ ...all, [typeOfId(id)!]: (all[typeOfId(id)!] ?? 0) + 1 }), {}));
    const [created, updated, deleted] = [types(plan.documents.map((d) => d.id).filter((id) => !had.has(id))), types(plan.documents.map((d) => d.id).filter((id) => had.has(id))), types(plan.deleted)];
    return [created && `created ${created}`, updated && `changed ${updated}`, deleted && `deleted ${deleted}`].filter(Boolean).join("; ");
  };
  /** Writes a plan whole. */
  const settle = async (documents: WasmsDocument[], plan: MappingPlan, asked: DecisionRequest[], held: HeldFact[]): Promise<{ line: string; applied: boolean }> => {
    const what = changes(documents, plan);
    if (!what) return { line: "Nothing to change: the model already says this.", applied: true };
    const waits = held.length > 0 || !!source.reviewAll;
    const why = held.length ? `\n  It changes facts that need a person's agreement:\n${heldLines(new Graph(documents), held).map((l) => `  ${l}`).join("\n")}` : "";
    if (args.dryRun) return { line: `Would ${waits ? "wait for review" : "be applied"}: ${what}.${why}`, applied: !waits };
    const { result } = await write(documents, plan, asked, waits ? { pending: true } : {});
    if (!result?.changeset) return { line: "Nothing to change: the model already says this.", applied: true };
    return { line: `${waits ? "Waits for review" : "Applied"} as ${result.changeset.id}: ${what}.${why}`, applied: !waits };
  };

  let final: { documents: WasmsDocument[]; report: ImportReport; placed: ReadonlyMap<string, Reading> };
  if (args.dryRun) out.push("Dry run: nothing was written.");
  const whole = await retry(async (documents) => {
    const plan = await planOn(documents, decisions);
    const { held } = await write(documents, plan, decisions, { dryRun: true });
    // Several decisions of which one has to wait are written one by one, so that the others need not.
    if (held.length && decisions.length > 1 && !source.reviewAll) return undefined;
    return { documents, plan, ...(await settle(documents, plan, decisions, held)) };
  });
  if (whole) {
    out.push(whole.line, ...effects(whole.plan));
    final = whole.applied || args.dryRun ? { documents: merged(whole.documents, whole.plan), report: whole.plan.report, placed: whole.plan.placed } : await asStored();
    if (!whole.applied) out.push(args.dryRun ? "The checks are for the model with these changes." : "The model does not have these changes until a person accepts them under Changes in the explorer. The checks are for the model without them.");
  } else {
    const lines: string[][] = [];
    const free: DecisionRequest[] = [];
    const waiting: number[] = [];
    /** The model with the decisions so far, which on a dry run are not in the store. */
    const soFar = async (current: WasmsDocument[]) => (args.dryRun && free.length ? merged(current, await planOn(current, free)) : current);
    const one = (n: number, held?: HeldFact[]) =>
      retry(async (current) => {
        const decision = decisions[n]!;
        const documents = await soFar(current);
        const plan = await planOn(documents, [decision]);
        if (!held) {
          const asked = args.dryRun ? [...free, decision] : [decision];
          const needs = (await write(current, args.dryRun ? await planOn(current, asked) : plan, asked, { dryRun: true })).held;
          if (needs.length) return needs;
        }
        lines[n] = [...effects(plan, n + 1), `   ${(await settle(documents, plan, [decision], held ?? [])).line}`];
        return undefined;
      });
    const needs = new Map<number, HeldFact[]>();
    const attempt = async (n: number, run: () => Promise<void>) => {
      try {
        await run();
      } catch (err) {
        if (!(err instanceof QueryError)) throw err;
        lines[n] = [`${n + 1}. Not applied: ${err.message}${[...needs.keys()].some((k) => k < n) ? " It may depend on a decision that waits." : ""}`];
      }
    };
    for (const n of decisions.keys())
      await attempt(n, async () => {
        const held = await one(n);
        if (held) needs.set(n, held);
        else free.push(decisions[n]!);
      });
    // Those that wait come last, so that they are made from the model that the person sees.
    for (const [n, held] of needs)
      await attempt(n, async () => {
        await one(n, held);
        waiting.push(n);
      });
    out.push(...lines.flat());
    if (args.dryRun && free.length) {
      const documents = await soFar((await open()).graph.all());
      const plan = await planOn(documents, []);
      final = { documents: merged(documents, plan), report: plan.report, placed: plan.placed };
    } else final = await asStored();
    if (waiting.length) out.push(`${count(waiting.length, "decision")} ${args.dryRun ? "would wait" : waiting.length === 1 ? "waits" : "wait"} for a person, under Changes in the explorer. The checks are for the model without ${waiting.length === 1 ? "it" : "them"}.`);
  }
  async function asStored() {
    const documents = (await open()).graph.all();
    const plan = await planDecisions(documents, exchanges.values(), []);
    return { documents, report: plan.report, placed: plan.placed };
  }

  const graph = new Graph(final.documents);
  out.push("Checks:", ...describeMapping(final.report.mapping, 20).map((l) => oneLine(l, 400)));
  const points = openPoints(graph, exchanges.values(), final.placed, final.report);
  if (points.length) out.push("Open points:", ...points.map((o) => `- ${o}`));
  return capped(out.join("\n"), "");
}
