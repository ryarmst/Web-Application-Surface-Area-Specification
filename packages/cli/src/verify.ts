// `wasms verify`: offline verification (notes/m5-plan.md, phase S5). Evidence-backed
// Observations whose exchanges pass their signature, and facts two independent
// sources recorded, are marked verified: as one changeset in a store, or in a folder.
import { resolve } from "node:path";
import { Graph, verifyGraph, type VerifyReport } from "@wasms/core";
import { loadEvidence, loadFolder, writeFolder } from "@wasms/core/node";
import { SqliteStore, StoreError, verifyApp } from "@wasms/store";
import { defaultActor } from "./actor.js";

export const VERIFY_USAGE = `  wasms verify <folder> | --app <slug> [--store <dir>] [options]
                                          Mark facts verified that stored evidence or a second, independent
                                          source supports (offline: no request is sent)
      --dry-run                           Report what would be marked, and change nothing
      --pending                           Queue the changeset for review instead of applying it (store only)
      --actor <name> --message <text>     Recorded with the changeset (default actor: the user name)`;

const VALUED = new Set(["--app", "--store", "--actor", "--message"]);
const FLAGS = new Set(["--dry-run", "--pending"]);

function printReport(report: VerifyReport, dryRun: boolean, log: (s: string) => void): void {
  const verb = dryRun ? "would mark" : "marked";
  log(`${verb} ${report.verified.length} verified; ${report.confirmed.length} already verified and supported; ${report.unverified.length} evidence-backed not verifiable`);
  for (const f of report.verified) log(`  verified ${f.id}${f.id === f.doc ? "" : ` in ${f.doc}`} by ${f.rule}: ${f.detail}`);
  for (const f of report.unverified) log(`  ${f.status} ${f.id} in ${f.doc}${f.verified ? " (marked verified; left as it is)" : ""}: ${f.detail}`);
  const mapped = report.selfRecorded.filter((f) => !f.verified && f.linkedByModel).length;
  if (mapped) log(`${mapped} Observation${mapped === 1 ? " is" : "s are"} linked to ${mapped === 1 ? "its" : "their"} exchanges on the word of a language model alone, which cannot verify ${mapped === 1 ? "it" : "them"}; nothing contradicts ${mapped === 1 ? "it" : "them"}.`);
  const open = report.selfRecorded.filter((f) => !f.verified && !f.linkedByModel).length;
  if (open) log(`${open} Observation${open === 1 ? " was" : "s were"} recorded from ${open === 1 ? "its" : "their"} own exchanges, which cannot verify ${open === 1 ? "it" : "them"}; nothing contradicts ${open === 1 ? "it" : "them"}. A scan's replay, a second source or a person can verify ${open === 1 ? "it" : "them"}.`);
}

export async function verifyCommand(args: string[], log: (s: string) => void = console.log): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (VALUED.has(a) && args[i + 1] !== undefined) flags.set(a, args[++i]!);
    else if (FLAGS.has(a)) flags.set(a, true);
    else {
      log(`Usage:\n${VERIFY_USAGE}`);
      return 2;
    }
  }
  const text = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  const slug = text("--app");
  if (positional.length > 1 || (!positional.length && !slug) || (positional.length && slug)) {
    log(`Usage:\n${VERIFY_USAGE}`);
    return 2;
  }
  const dryRun = flags.has("--dry-run");
  const actor = text("--actor") ?? defaultActor();
  if (positional.length) {
    if (flags.has("--pending")) {
      log("--pending needs a store; a folder has no review queue.");
      return 2;
    }
    const dir = positional[0]!;
    const { graph, problems } = await loadFolder(dir);
    if (!graph.application) {
      log(`${dir} holds no application.json.`);
      return 1;
    }
    const exchanges = await loadEvidence(dir, problems);
    const all = [...problems, ...graph.problems];
    if (all.length) {
      for (const p of all) log(`${dir}: ${p.source ?? ""} ${p.message}`);
      return 1;
    }
    const { documents, report } = verifyGraph(graph, { exchanges });
    printReport(report, dryRun, log);
    if (dryRun || !documents.length) return 0;
    const changed = new Map(documents.map((d) => [d.id, d]));
    await writeFolder(new Graph(graph.all().map((d) => changed.get(d.id) ?? d)), dir, { previous: graph });
    log(`wrote ${documents.length} document${documents.length === 1 ? "" : "s"} to ${dir}`);
    return 0;
  }
  try {
    const store = await SqliteStore.open(resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store"), { create: false });
    try {
      const result = await verifyApp(store, slug!, {
        dryRun,
        pending: flags.has("--pending"),
        meta: { source: "cli", tool: "wasms verify", ...(actor && { actor }), ...(text("--message") && { message: text("--message") }) },
      });
      printReport(result.report, dryRun, log);
      if (result.changeset) log(`changeset ${result.changeset.id} ${result.changeset.status}, ${result.changeset.counts.put} written`);
      return 0;
    } finally {
      await store.close();
    }
  } catch (err) {
    if (err instanceof StoreError) {
      log(err.message);
      return 1;
    }
    throw err;
  }
}
