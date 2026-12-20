// `wasms import har|burp <file>`: traffic into a store or an application folder (notes/m5-plan.md, phase S4).
import { userInfo } from "node:os";
import { basename, resolve } from "node:path";
import { ImportError, importIntoFolder, importIntoStore, readCapture, type ImportFormat, type ImportReport } from "@wasms/import";
import { SqliteStore, StoreError } from "@wasms/store";

export const IMPORT_USAGE = `  wasms import har|burp <file> --app <slug> [options]
                                          Import a HAR 1.2 file or a Burp Suite XML export as one changeset
      --store <dir>                       The store (default: $WASMS_STORE, then .wasms/store)
      --out <folder>                      Write to an application folder instead of a store
      --pending                           Queue the changeset for review instead of applying it
      --keep-static                       Also import images, fonts, stylesheets, scripts and media
      --name <name>                       Application name when the import creates it
      --actor <name> --message <text>     Recorded with the changeset (default actor: the user name)`;

const VALUED = new Set(["--app", "--store", "--out", "--name", "--actor", "--message"]);
const FLAGS = new Set(["--pending", "--keep-static"]);

const plural = (n: number, noun: string) => `${n} ${n === 1 ? noun : noun.endsWith("y") ? `${noun.slice(0, -1)}ies` : `${noun}s`}`;
const list = (record: Record<string, number>) =>
  Object.entries(record)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `${n} ${k}`)
    .join(", ") || "none";

function printReport(report: ImportReport, log: (s: string) => void): void {
  log(`read ${plural(report.entries, "entry")}: ${report.imported} imported, ${report.skipped.static} static skipped, ${report.skipped.other} other skipped; ${plural(report.exchanges, "exchange")}`);
  log(`created: ${list(report.created)}`);
  log(`updated: ${list(report.updated)}`);
  log(`observations: ${report.observations.created} created, ${report.observations.updated} given new evidence, ${report.observations.unchanged} unchanged`);
  log(`requests by state: ${list(report.byState)}`);
  if (report.unattributed) log(`${plural(report.unattributed, "request")} carried a session no State is known for; see the Unattributed State`);
  for (const note of report.notes) log(`note: ${note}`);
}

export async function importCommand(args: string[], log: (s: string) => void = console.log): Promise<number> {
  const [format, ...rest] = args;
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (VALUED.has(a)) {
      const v = rest[++i];
      if (v === undefined) {
        log(`${a} needs a value.`);
        return 2;
      }
      flags.set(a, v);
    } else if (FLAGS.has(a)) flags.set(a, true);
    else {
      log(`Unknown option ${a}.\n${IMPORT_USAGE}`);
      return 2;
    }
  }
  const text = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  const file = positional[0];
  const slug = text("--app");
  if ((format !== "har" && format !== "burp") || !file || positional.length > 1 || (!slug && !text("--out"))) {
    log(`Usage:\n${IMPORT_USAGE}`);
    return 2;
  }
  if (text("--out") && text("--store")) {
    log("Give --store or --out, not both.");
    return 2;
  }
  if (text("--out") && flags.has("--pending")) {
    log("--pending needs a store; a folder has no review queue.");
    return 2;
  }
  const common = {
    format: format as ImportFormat,
    keepStatic: flags.has("--keep-static"),
    sourceRef: basename(file),
    ...(text("--name") && { name: text("--name") }),
    actor: text("--actor") ?? userInfo().username,
    ...(text("--message") && { message: text("--message") }),
  };
  try {
    const entries = await readCapture(file, common.format);
    const out = text("--out");
    if (out) {
      const result = await importIntoFolder(resolve(out), entries, { ...common, ...(slug && { slug }) });
      printReport(result.report, log);
      log(result.written.length ? `wrote ${plural(result.written.length, "file")} to ${out}` : `${out} already holds everything in ${file}`);
      return 0;
    }
    const dir = resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store");
    const store = await SqliteStore.open(dir, { create: true });
    try {
      const result = await importIntoStore(store, slug!, entries, { ...common, pending: flags.has("--pending") });
      printReport(result.report, log);
      const c = result.changeset;
      if (!c) log(`${slug} already holds everything in ${file}`);
      else log(`${result.createdApp ? "created" : "changed"} ${slug}: changeset ${c.id} ${c.status}, ${c.counts.put} written`);
      return 0;
    } finally {
      await store.close();
    }
  } catch (err) {
    if (err instanceof ImportError || err instanceof StoreError) {
      log(err.message);
      if (err instanceof StoreError && err.code === "invalid" && Array.isArray(err.details))
        for (const d of err.details as Array<{ id?: string; errors?: Array<{ path: string; message: string }> }>) for (const e of d.errors ?? []) log(`  ${d.id ?? ""}${e.path}: ${e.message}`);
      return 1;
    }
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      log(`No such file: ${file}`);
      return 1;
    }
    throw err;
  }
}
