// `wasms mcp`: lets a language model query and change models through the Model Context
// Protocol (notes/m6-plan.md). Standard output is the protocol channel, so every
// message for a person goes to standard error.
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SqliteStore, type Store } from "@wasms/store";

export const MCP_USAGE = `  wasms mcp [<folder>...] [options]       Serve models to a language model over MCP (standard input and output).
                                          It sends no requests to the applications. Only applications in a store can be changed
      --store <dir>                       A store ($WASMS_STORE, then .wasms/store, when no folder is given)
      --app <slug>                        Only this application of the store (repeatable)
      --read-only                         Leave out the tools that change models
      --captures <folder>                 Also let the model import the HAR and Burp XML files in this folder
      --review all                        Every change waits for review (default: only changes to facts that
                                          are verified or that a person wrote)`;

const isFile = async (path: string) => (await stat(path).catch(() => undefined))?.isFile() ?? false;

export async function mcpCommand(args: string[], log: (s: string) => void = console.error): Promise<number> {
  const folders: string[] = [];
  const apps: string[] = [];
  let storeDir: string | undefined;
  let captures: string | undefined;
  let readOnly = false;
  let reviewAll = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--read-only") {
      readOnly = true;
      continue;
    }
    const match = /^--(store|app|review|captures)(?:=(.*))?$/.exec(arg);
    if (!match && arg.startsWith("--")) {
      log(`Unknown option ${arg}.\nUsage:\n${MCP_USAGE}`);
      return 2;
    }
    if (!match) {
      folders.push(arg);
      continue;
    }
    const value = match[2] ?? args[++i];
    if (!value) {
      log(`--${match[1]} needs a value.\nUsage:\n${MCP_USAGE}`);
      return 2;
    }
    if (match[1] === "review") {
      if (value !== "all") {
        log(`--review takes "all".\nUsage:\n${MCP_USAGE}`);
        return 2;
      }
      reviewAll = true;
    } else if (match[1] === "app") apps.push(value);
    else if (match[1] === "captures") captures = value;
    else storeDir = value;
  }
  // Folders alone serve folders; a store is added only when asked for, as in wasms serve.
  storeDir ??= folders.length ? undefined : (process.env.WASMS_STORE ?? ".wasms/store");
  if (apps.length && !storeDir) {
    log("--app chooses applications of a store; give --store too.");
    return 2;
  }
  for (const dir of folders) {
    if (await isFile(join(dir, "application.json"))) continue;
    log(`${dir} is not an application folder: it holds no application.json.`);
    return 2;
  }
  if (captures) {
    if (!storeDir || readOnly) {
      log(readOnly ? "--captures imports into the store, so it does not go with --read-only." : "--captures imports into a store; give --store too.");
      return 2;
    }
    if (!(await stat(captures).catch(() => undefined))?.isDirectory()) {
      log(`${captures} is not a folder.`);
      return 2;
    }
  }
  if (storeDir && !(await isFile(join(storeDir, "store.sqlite")))) {
    log(`No store in ${resolve(storeDir)}. Create one with wasms store init, or name an application folder.`);
    return 2;
  }

  // Loaded here so that the other commands do not wait for the MCP SDK.
  const { combineSources, folderSource, serve, storeSource } = await import("@wasms/mcp");
  let store: Store | undefined;
  try {
    const sources = [];
    if (storeDir) {
      store = await SqliteStore.open(resolve(storeDir), { create: false });
      const held = new Set((await store.listApps()).map((a) => a.slug));
      const missing = apps.filter((a) => !held.has(a));
      if (missing.length) {
        log(`The store in ${resolve(storeDir)} has no application ${missing.join(", ")}.`);
        return 2;
      }
      sources.push(storeSource(store, apps, { write: !readOnly, reviewAll, ...(captures && { captures: resolve(captures) }) }));
    }
    if (folders.length) sources.push(folderSource(folders));
    const source = await combineSources(sources);
    log(`wasms mcp: serving ${(await source.list()).map((a) => a.slug).join(", ") || "no applications yet"}${source.write ? (reviewAll ? "; every change waits for review" : "; changes to the store are allowed") : "; read-only"}`);
    await serve(source, (err) => log(`wasms mcp: ${err.message}`));
    return 0;
  } catch (err) {
    log(`wasms mcp: ${(err as Error).message}`);
    return 1;
  } finally {
    await store?.close();
  }
}
