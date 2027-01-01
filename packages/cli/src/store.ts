// `wasms store …`: the model store (notes/m5-plan.md, phase S1).
import { resolve } from "node:path";
import { SqliteStore, StoreError, exportFolder, importFolder, type ChangeMeta, type Changeset, type Store } from "@wasms/store";
import { defaultActor } from "./actor.js";

export const STORE_USAGE = `  wasms store <command> [--store <dir>]  The model store (default: $WASMS_STORE, then .wasms/store)
      init                                Create an empty store
      list                                Applications with their counts
      import <folder>... [--slug <s>] [--update]
                                          Import application folders; --update brings an existing one in line
      export <slug> <folder> [--clean]    Write the current state as an application folder
      log <slug> [--doc <id>] [--limit <n>]
                                          Changesets, newest first, or one document's revisions
      show <changeset>                    What a changeset changed
      accept <changeset> [--force]        Apply a pending changeset
      reject <changeset>                  Refuse a pending changeset
      revert <changeset> [--force]        Undo an applied changeset with a new one
      --actor <name> --message <text>     Recorded with a change (default actor: the user name)`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUED = new Set(["--store", "--slug", "--doc", "--limit", "--actor", "--message"]);
const FLAGS = new Set(["--update", "--clean", "--force"]);

function parse(args: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (VALUED.has(a)) {
      const v = args[++i];
      if (v === undefined) throw new StoreError("invalid", `${a} needs a value.`);
      flags.set(a, v);
    } else if (FLAGS.has(a)) flags.set(a, true);
    else throw new StoreError("invalid", `Unknown option ${a}.\nUsage:\n${STORE_USAGE}`);
  }
  return { positional, flags };
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function line(c: Changeset): string {
  const who = [c.source, c.actor].filter(Boolean).join(" ");
  const counts = [c.counts.put && `${c.counts.put} written`, c.counts.deleted && `${c.counts.deleted} deleted`].filter(Boolean).join(", ");
  const status = c.status === "applied" ? "" : ` [${c.status}]`;
  return `${c.id}  ${c.at}  ${who}${status}  ${counts}${c.message ? `  ${c.message}` : ""}`;
}

export async function storeCommand(args: string[], log: (s: string) => void = console.log): Promise<number> {
  const [sub, ...rest] = args;
  let parsed: Parsed;
  try {
    parsed = parse(rest);
  } catch (err) {
    log((err as Error).message);
    return 2;
  }
  const { positional, flags } = parsed;
  const text = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  const dir = resolve(text("--store") ?? process.env.WASMS_STORE ?? ".wasms/store");
  const actor = text("--actor") ?? defaultActor();
  const meta = (source: ChangeMeta["source"], tool: string): ChangeMeta => ({
    source,
    tool,
    ...(actor && { actor }),
    ...(text("--message") && { message: text("--message") }),
  });
  if (!sub || !["init", "list", "import", "export", "log", "show", "accept", "reject", "revert"].includes(sub)) {
    log(`Usage:\n${STORE_USAGE}`);
    return 2;
  }

  let store: Store | undefined;
  try {
    store = await SqliteStore.open(dir, { create: sub === "init" || sub === "import" });
    switch (sub) {
      case "init":
        log(`store ready in ${dir}`);
        return 0;
      case "list": {
        const apps = await store.listApps();
        if (!apps.length) log("no applications");
        for (const a of apps) {
          const c = a.counts;
          log(`${a.slug}  ${a.name}  ${[count(c.documents, "document"), count(c.interactions, "interaction"), count(c.states, "state"), count(c.findings, "finding"), count(c.evidence, "exchange")].join(", ")}${c.pending ? `, ${c.pending} pending` : ""}`);
        }
        return 0;
      }
      case "import": {
        if (!positional.length || (positional.length > 1 && text("--slug"))) {
          log("Usage: wasms store import <folder>... [--slug <s>] (one folder with --slug) [--update]");
          return 2;
        }
        for (const folder of positional) {
          const result = await importFolder(store, folder, {
            ...(text("--slug") && { slug: text("--slug") }),
            update: flags.has("--update"),
            meta: { ...meta("import", "wasms store import"), message: text("--message") ?? `Import ${folder}` },
          });
          if (result.created) log(`imported ${folder} as ${result.app.slug}: ${count(result.app.counts.documents, "document")}, ${count(result.app.counts.evidence, "exchange")}`);
          else if (result.changeset) log(`updated ${result.app.slug} from ${folder}: ${line(result.changeset)}`);
          else log(`${result.app.slug} already matches ${folder}`);
        }
        return 0;
      }
      case "export": {
        const [slug, folder] = positional;
        if (!slug || !folder) {
          log("Usage: wasms store export <slug> <folder> [--clean]");
          return 2;
        }
        const written = await exportFolder(store, slug, folder, { clean: flags.has("--clean") });
        log(`wrote ${written.length} files to ${folder}`);
        return 0;
      }
      case "log": {
        const [slug] = positional;
        if (!slug) {
          log("Usage: wasms store log <slug> [--doc <id>] [--limit <n>]");
          return 2;
        }
        const limit = flags.has("--limit") ? Number(text("--limit")) : undefined;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
          log("--limit needs a whole number of at least 1.");
          return 2;
        }
        const doc = text("--doc");
        if (doc) {
          const revisions = await store.history(slug, doc);
          if (!revisions.length) log(`no history for ${doc}`);
          for (const r of revisions.slice(0, limit)) {
            const name = (r.document as { name?: string } | undefined)?.name;
            log(`r${r.revision}  ${r.at}  ${[r.source, r.actor].filter(Boolean).join(" ")}  ${r.changeset}  ${r.document ? (name ?? "") : "(deleted)"}${r.message ? `  ${r.message}` : ""}`);
          }
          return 0;
        }
        for (const c of await store.listChangesets(slug, { ...(limit !== undefined && { limit }) })) log(line(c));
        return 0;
      }
      case "show": {
        const [id] = positional;
        const found = id ? await store.getChangeset(id) : undefined;
        if (!found) {
          log(id ? `No changeset "${id}".` : "Usage: wasms store show <changeset>");
          return id ? 1 : 2;
        }
        log(line(found.changeset));
        for (const c of found.changes) {
          const what = !c.document ? "deleted" : c.baseRevision === 0 ? "created" : "changed";
          const name = (c.document as { name?: string } | undefined)?.name;
          log(`  ${what.padEnd(7)}  ${c.id}${c.revision !== undefined ? `  r${c.revision}` : ""}${name ? `  ${name}` : ""}`);
        }
        return 0;
      }
      case "accept":
      case "revert": {
        const [id] = positional;
        if (!id) {
          log(`Usage: wasms store ${sub} <changeset> [--force]`);
          return 2;
        }
        const force = flags.has("--force");
        // A person decided to undo it, so it counts as their edit, as a revert in the explorer does (ADR 0030).
        const result = sub === "accept" ? await store.acceptChangeset(id, { force }) : await store.revertChangeset(id, meta("manual", "wasms store revert"), { force });
        if (result.conflicts.length && !result.changeset) {
          log(`${id} was not ${sub === "accept" ? "accepted" : "reverted"}: these documents changed since. Use --force to overwrite them.`);
          for (const c of result.conflicts) log(`  ${c.id}  expected r${c.expected}, now r${c.current}`);
          return 1;
        }
        if (sub === "accept") log(`accepted ${line(result.changeset!)}`);
        else log(result.changeset ? `reverted ${id}: ${line(result.changeset)}` : `reverted ${id}; nothing needed to change`);
        return 0;
      }
      case "reject": {
        const [id] = positional;
        if (!id) {
          log("Usage: wasms store reject <changeset>");
          return 2;
        }
        log(`rejected ${line(await store.rejectChangeset(id))}`);
        return 0;
      }
    }
    return 2;
  } catch (err) {
    if (!(err instanceof StoreError)) throw err;
    log(err.message);
    if (err.code === "invalid" && Array.isArray(err.details)) {
      for (const d of err.details as Array<{ id?: string; errors?: Array<{ path: string; message: string }> }>) {
        for (const e of d.errors ?? []) log(`  ${d.id ?? ""}${e.path}: ${e.message}`);
      }
    }
    return 1;
  } finally {
    await store?.close();
  }
}
