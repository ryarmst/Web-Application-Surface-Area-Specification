// `wasms init <folder>`: the smallest model folder that validates, to start authoring from.
import { mkdir, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Graph, PROTOCOLS, SCHEMA_BASE, lintGraph, newId, protocolInfo, validateDocument, type WasmsDocument } from "@wasms/core";
import { writeFolder } from "@wasms/core/node";
import { SqliteStore, StoreError, importFolder } from "@wasms/store";
import { defaultActor } from "./actor.js";

export const INIT_USAGE = `  wasms init <folder> --name <application name> --url <base URL> [options]
                                          Start a model folder: the Application, one Target Scope, one Interface
                                          and an Anonymous State. Refuses a folder that is not empty.
      --protocol ${PROTOCOLS.join("|")}
                                          The Interface's protocol (default: rest)
      --store <dir>                       Also create the application in this store, named after the folder`;

type Protocol = (typeof PROTOCOLS)[number];

/** How an Interface is called where the title in the registry is not a good name for one. */
const INTERFACE_NAMES: Partial<Record<Protocol, string>> = { rest: "REST API", graphql: "GraphQL API", soap: "SOAP service", document: "Pages" };
/** Where the HTTP status says who was refused. GraphQL and SOAP usually say it in the body, and a WebSocket in a message. */
const STATUS_SIGNATURES = new Set<Protocol>(["rest", "document"]);
const VALUED = new Set(["--name", "--url", "--protocol", "--store"]);

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface InitOptions {
  name: string;
  url: string;
  protocol?: Protocol;
}

/** The base URL as stored, and a pattern for the addresses below it. Throws on an address that cannot be a base. */
export function scopeOf(url: string): { baseUrl: string; urlRegex: string; scheme: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`--url needs a whole address such as https://app.example.test, not "${url}".`);
  }
  const scheme = parsed.protocol.slice(0, -1);
  if (!["http", "https", "ws", "wss"].includes(scheme)) throw new Error(`--url needs an http, https, ws or wss address, not ${scheme}.`);
  if (parsed.username || parsed.password) throw new Error("--url must not hold a user name or password. Credentials do not belong in a model.");
  if (parsed.search || parsed.hash) throw new Error("--url must not have a query or a fragment.");
  // new URL() lower-cases the host, removes a default port and encodes what a path may not hold.
  const baseUrl = parsed.origin + parsed.pathname.replace(/\/+$/, "");
  const path = baseUrl.slice(parsed.origin.length);
  return { baseUrl, urlRegex: `^${escapeRegex(parsed.origin)}${path ? `${escapeRegex(path)}(/|\\?|$)` : "/"}`, scheme };
}

/** The documents of a new model. */
export function initialDocuments(options: InitOptions): WasmsDocument[] {
  const protocol = options.protocol ?? "rest";
  const { baseUrl, urlRegex } = scopeOf(options.url);
  const provenance = { origin: "manual", verified: false, confidence: 1, source: "wasms-init" };
  const application = newId("application");
  const interfaceName = INTERFACE_NAMES[protocol] ?? protocolInfo(protocol)?.title ?? protocol;
  const targetScope = newId("targetScope");
  const documents = [
    { $schema: `${SCHEMA_BASE}core/application.json`, id: application, name: options.name, provenance },
    { $schema: `${SCHEMA_BASE}core/target-scope.json`, id: targetScope, applicationRef: application, name: `${options.name} ${interfaceName}`, urlRegex, baseUrl, excludes: [], provenance },
    {
      $schema: `${SCHEMA_BASE}core/interface.json`,
      id: newId("interface"),
      applicationRef: application,
      name: interfaceName,
      targetScopeRef: targetScope,
      protocol,
      ...(STATUS_SIGNATURES.has(protocol) && {
        defaultSignatures: { denied: [{ condition: "$statusCode == 403" }], unauthenticated: [{ condition: "$statusCode == 401" }] },
      }),
      provenance,
    },
    { $schema: `${SCHEMA_BASE}core/state.json`, id: newId("state"), applicationRef: application, name: "Anonymous", description: "No credentials.", provenance },
  ];
  return documents as unknown as WasmsDocument[];
}

export async function initCommand(args: string[], log: (s: string) => void = console.log): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (VALUED.has(a)) {
      const v = args[++i];
      if (v === undefined) {
        log(`${a} needs a value.`);
        return 2;
      }
      flags.set(a, v);
    } else {
      log(`Unknown option ${a}.\nUsage:\n${INIT_USAGE}`);
      return 2;
    }
  }
  const [folder] = positional;
  const name = flags.get("--name")?.trim();
  const url = flags.get("--url");
  if (!folder || positional.length > 1 || !name || !url) {
    log(`Usage:\n${INIT_USAGE}`);
    return 2;
  }
  const protocol = (flags.get("--protocol") ?? "rest") as Protocol;
  if (!PROTOCOLS.includes(protocol)) {
    log(`Unknown protocol ${protocol}; one of: ${PROTOCOLS.join(", ")}. Other protocols are added by hand (docs/protocols.md).`);
    return 2;
  }

  let documents: WasmsDocument[];
  try {
    documents = initialDocuments({ name, url, protocol });
  } catch (err) {
    log((err as Error).message);
    return 2;
  }
  const graph = new Graph(documents);
  const problems = [
    ...documents.flatMap((d) => validateDocument(d).errors.map((e) => `${d.id}${e.path}: ${e.message}`)),
    ...lintGraph(graph, { level: "error" }).map((f) => `${f.rule} ${f.message}`),
  ];
  if (problems.length) {
    for (const p of problems) log(p);
    log("Nothing was written.");
    return 1;
  }

  const entries = await stat(folder).then(
    async (s) => (s.isDirectory() ? (await readdir(folder)).length : -1),
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return 0;
      throw err;
    },
  );
  if (entries !== 0) {
    log(entries < 0 ? `${folder} is a file, not a folder.` : `${folder} is not empty. wasms init writes only into a new or empty folder.`);
    return 1;
  }
  await mkdir(folder, { recursive: true });
  const written = await writeFolder(graph, folder);
  log(`wrote ${written.length} files to ${folder}:`);
  for (const f of written) log(`  ${f}`);
  if (!STATUS_SIGNATURES.has(protocol)) log(`The ${protocol} Interface has no defaultSignatures: set them once you have seen how it refuses a request.`);

  const storeDir = flags.get("--store");
  if (storeDir !== undefined) {
    let store: SqliteStore | undefined;
    try {
      store = await SqliteStore.open(resolve(storeDir), { create: true });
      const actor = defaultActor();
      const result = await importFolder(store, folder, { meta: { source: "cli", tool: "wasms init", message: `Start ${name}`, ...(actor && { actor }) } });
      log(`created the application ${result.app.slug} in the store ${resolve(storeDir)}`);
    } catch (err) {
      if (!(err instanceof StoreError)) throw err;
      log(`The folder was written, but the store was not changed: ${err.message}`);
      return 1;
    } finally {
      await store?.close();
    }
  }
  log(`Next: wasms lint ${folder}`);
  return 0;
}
