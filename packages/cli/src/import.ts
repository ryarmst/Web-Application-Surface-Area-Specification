// `wasms import har|burp <file>`: traffic into a store or an application folder (notes/m5-plan.md, phase S4).
import { basename, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import {
  ImportError,
  describeCredential,
  importIntoFolder,
  importIntoStore,
  importOpenApiIntoFolder,
  importOpenApiIntoStore,
  parseOpenApi,
  readCapture,
  readContext,
  type ImportFormat,
  type ImportReport,
  type OpenApiReport,
} from "@wasms/import";
import type { HarEntry } from "@wasms/core";
import { describeMapping } from "@wasms/materialize";
import { SqliteStore, StoreError } from "@wasms/store";
import { defaultActor } from "./actor.js";

export const IMPORT_USAGE = `  wasms import har|burp <file>... --app <slug> [options]
                                          Import HAR 1.2 files or Burp Suite XML exports as one changeset. Give the
                                          files of all States together, so that a path that only one of them finds
                                          keeps the answers of the others
      --store <dir>                       The store (default: $WASMS_STORE, then .wasms/store)
      --out <folder>                      Write to an application folder instead of a store
      --pending                           Queue the changeset for review instead of applying it
      --keep-static                       Also import images, fonts, stylesheets, scripts and media
      --keep-not-found                    Also make Interactions of requests that got only 404 or 410
      --state <name>                      The State that sent every request. Without it, a file beside a HAR named
                                          <file without .har>.context.jsonl gives the State of each entry, and
                                          otherwise the session values do.
      --name <name>                       Application name when the import creates it
      --actor <name> --message <text>     Recorded with the changeset (default actor: the user name)
  wasms import openapi <file> --app <slug> [options]
                                          Import an OpenAPI 3.0 or 3.1 document (JSON or YAML): Interfaces,
                                          Interactions, Shapes and Auth Schemes with origin documented.
                                          Takes --store, --out, --pending, --name, --actor and --message, and
      --base-url <url>                    the base URL to use when the spec's servers are relative or missing`;

const VALUED = new Set(["--app", "--store", "--out", "--name", "--actor", "--message", "--base-url", "--state"]);
const FLAGS = new Set(["--pending", "--keep-static", "--keep-not-found"]);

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
  if (Object.keys(report.deleted).length) log(`deleted: ${list(report.deleted)}`);
  log(`observations: ${report.observations.created} created, ${report.observations.updated} given new evidence, ${report.observations.unchanged} unchanged`);
  log(`requests by state: ${list(report.byState)}`);
  if (report.unattributed) log(`${plural(report.unattributed, "request")} carried a session no State is known for; see the Unattributed State`);
  for (const c of report.credentials) log(`${describeCredential(c, c.exchange.slice(7, 19))} If it says who sends them, add an Auth Scheme with it as the session identifier and import again`);
  for (const note of report.notes) log(`note: ${note}`);
  if (report.mapping.exchanges) for (const line of describeMapping(report.mapping, 10)) log(line);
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
  if ((format !== "har" && format !== "burp" && format !== "openapi") || !file || (format === "openapi" && positional.length > 1) || (!slug && !text("--out"))) {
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
  if (format === "openapi") return importOpenApi(file, flags, log);
  if (text("--base-url")) {
    log("--base-url applies to wasms import openapi only.");
    return 2;
  }
  const actor = text("--actor") ?? defaultActor();
  const common = {
    format: format as ImportFormat,
    keepStatic: flags.has("--keep-static"),
    keepNotFound: flags.has("--keep-not-found"),
    sourceRef: positional.map((f) => basename(f)).join(", "),
    ...(text("--name") && { name: text("--name") }),
    ...(actor && { actor }),
    ...(text("--message") && { message: text("--message") }),
  };
  try {
    const entries: HarEntry[] = [];
    const state = text("--state");
    let states: Array<string | undefined> | undefined;
    let withContext = 0;
    for (const f of positional) {
      const read = await readCapture(f, common.format);
      const context = state ? read.map(() => state) : common.format === "har" ? await readContext(f) : undefined;
      if (context) {
        if (!state) withContext++;
        states ??= [];
        for (const [i, name] of read.map((_, n) => context[n]).entries()) states[entries.length + i] = name;
      }
      for (const e of read) entries.push(e);
    }
    if (withContext) log(positional.length === 1 ? "States: from the context file beside the capture" : `States: from the context files beside ${withContext} of ${positional.length} captures`);
    const out = text("--out");
    if (out) {
      const result = await importIntoFolder(resolve(out), entries, { ...common, ...(states && { states }), ...(slug && { slug }) });
      printReport(result.report, log);
      log(result.written.length ? `wrote ${plural(result.written.length, "file")} to ${out}` : `${out} already holds everything in ${common.sourceRef}`);
      return 0;
    }
    const dir = resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store");
    const store = await SqliteStore.open(dir, { create: true });
    try {
      const result = await importIntoStore(store, slug!, entries, { ...common, ...(states && { states }), pending: flags.has("--pending") });
      printReport(result.report, log);
      const c = result.changeset;
      if (!c) log(`${slug} already holds everything in ${common.sourceRef}`);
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
      log(`No such file: ${(err as NodeJS.ErrnoException).path ?? file}`);
      return 1;
    }
    throw err;
  }
}

function printOpenApiReport(report: OpenApiReport, log: (s: string) => void): void {
  log(`read ${plural(report.operations, "operation")}; ${report.matched} matched Interactions already in the model`);
  log(`created: ${list(report.created)}`);
  log(`updated: ${list(report.updated)}`);
  for (const note of report.notes) log(`note: ${note}`);
}

async function importOpenApi(file: string, flags: Map<string, string | true>, log: (s: string) => void): Promise<number> {
  const text = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  if (flags.has("--keep-static") || flags.has("--keep-not-found") || text("--state")) {
    log("--keep-static, --keep-not-found and --state apply to traffic imports only.");
    return 2;
  }
  const slug = text("--app");
  const actor = text("--actor") ?? defaultActor();
  const options = {
    sourceRef: basename(file),
    ...(text("--name") && { name: text("--name") }),
    ...(text("--base-url") && { baseUrl: text("--base-url") }),
    ...(actor && { actor }),
    ...(text("--message") && { message: text("--message") }),
  };
  try {
    const spec = parseOpenApi(await readFile(file, "utf8"));
    const out = text("--out");
    if (out) {
      const result = await importOpenApiIntoFolder(resolve(out), spec, { ...options, ...(slug && { slug }) });
      printOpenApiReport(result.report, log);
      log(result.written.length ? `wrote ${plural(result.written.length, "file")} to ${out}` : `${out} already holds everything in ${file}`);
      return 0;
    }
    const store = await SqliteStore.open(resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store"), { create: true });
    try {
      const result = await importOpenApiIntoStore(store, slug!, spec, { ...options, pending: flags.has("--pending") });
      printOpenApiReport(result.report, log);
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
