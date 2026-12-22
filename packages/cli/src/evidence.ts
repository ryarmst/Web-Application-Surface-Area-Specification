// `wasms evidence purge`: the store's evidence retention (ADR 0006; notes/m5-plan.md, phase S3).
import { resolve } from "node:path";
import { SqliteStore, StoreError, type Store } from "@wasms/store";
import { defaultActor } from "./actor.js";

export const EVIDENCE_USAGE = `  wasms evidence purge [--store <dir>] [--app <slug>] [--dry-run]
                                          Apply the retention policy: drop duplicate exchanges from
                                          Observations, then exchanges, wire records and files nothing uses`;

const VALUED = new Set(["--store", "--app", "--actor", "--message"]);
const short = (hash: string) => `${hash.slice(0, 19)}…`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export async function evidenceCommand(args: string[], log: (s: string) => void = console.log): Promise<number> {
  const [sub, ...rest] = args;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--") || (VALUED.has(a) && rest[i + 1] === undefined)) {
      log(`Usage:\n${EVIDENCE_USAGE}`);
      return 2;
    }
    flags.set(a, VALUED.has(a) ? rest[++i]! : true);
  }
  const unknown = [...flags.keys()].filter((f) => !VALUED.has(f) && f !== "--dry-run");
  if (sub !== "purge" || unknown.length) {
    log(`Usage:\n${EVIDENCE_USAGE}`);
    return 2;
  }
  const text = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  const dir = resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store");
  const dryRun = flags.has("--dry-run");
  const app = text("--app");
  const actor = text("--actor") ?? defaultActor();

  let store: Store | undefined;
  try {
    store = await SqliteStore.open(dir, { create: false });
    const report = await store.purgeEvidence({
      dryRun,
      ...(app && { app }),
      meta: { source: "cli", tool: "wasms evidence purge", ...(actor && { actor }), message: text("--message") ?? "Apply the evidence retention policy" },
    });
    const would = dryRun ? "would remove" : "removed";
    for (const a of report.apps) {
      const dropped = a.observations.flatMap((o) => o.dropped.map((d) => ({ ...d, doc: o.doc, observation: o.observation })));
      if (!dropped.length && !a.exchanges.length && !a.wires.length) {
        log(`${a.slug}: nothing to remove`);
        continue;
      }
      const parts = [
        dropped.length && `${count(dropped.length, "duplicate reference")} from Observations`,
        a.exchanges.length && count(a.exchanges.length, "exchange"),
        a.wires.length && count(a.wires.length, "wire record"),
      ].filter(Boolean);
      log(`${a.slug}: ${would} ${parts.join(", ")}${a.changeset ? ` (${a.changeset.id})` : ""}`);
      for (const d of dropped) log(`  ${d.doc} ${d.observation}  ${short(d.hash)}  duplicates ${short(d.duplicateOf)}`);
      for (const h of a.exchanges) log(`  exchange  ${h}`);
      for (const h of a.wires) log(`  wire      ${h}`);
    }
    const { evidence, wire } = report.files;
    log(evidence.length || wire.length ? `files: ${would} ${count(evidence.length, "evidence file")}, ${count(wire.length, "wire file")} no application holds` : "files: none to remove");
    return 0;
  } catch (err) {
    if (!(err instanceof StoreError)) throw err;
    log(err.message);
    return 1;
  } finally {
    await store?.close();
  }
}
