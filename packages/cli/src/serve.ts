// `wasms serve <workspace>` (notes/archive/explorer-plan.md F4, D1, D6, D8): the explorer and a
// JSON API over a folder of applications in the export layout, for one user on this machine.
// `--store` adds (or, without a workspace, serves only) the applications in a store (M5 S2):
// see serve-store.ts, mounted under /api/store/.
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Graph, OBJECT_TYPES, canonicalJson, exportOrder, exportPathFor, hashEntry, isId, parseSuppressions, renderIndex, typeOfId, validateDocument, validateExchange, type Exchange, type WasmsDocument } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { HttpError, openEvents, readBody, readChange, send, type SavedChange } from "./serve-http.js";
import { openStoreApi, type StoreApi } from "./serve-store.js";

export interface ServeOptions {
  /** A folder of application folders, or one application folder. Optional when `store` is given. */
  root?: string;
  /** A store folder (holding store.sqlite) whose applications are served too. */
  store?: string;
  /** Serve only these applications of the store. */
  apps?: string[];
  /** Recorded on the store's changesets; defaults to the user running the server. */
  actor?: string;
  /** 0 picks a free port. */
  port?: number;
  /** The built explorer (apps/explorer/dist). Without it only the API is served. */
  ui?: string;
  /** Command for "Open in editor"; defaults to $WASMS_EDITOR, then $EDITOR. */
  editor?: string;
  /** Fixed token, for tests. */
  token?: string;
  log?: (message: string) => void;
}

export interface RunningServer {
  port: number;
  /** The address to open, with the one-time token in the fragment. */
  url: string;
  close(): Promise<void>;
}

interface AppSummary {
  slug: string;
  name: string;
  backend: "server";
  readOnly: false;
  counts: { documents: number; interactions: number; states: number; findings: number; evidence: number };
  createdAt?: string;
  updatedAt?: string;
  /** The application's folder, for the Apps page. */
  path: string;
}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const SETTING = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SESSION_COOKIE = "wasms_session";
const STORED_TYPES = OBJECT_TYPES.filter((t) => t.exportPath);
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** The explorer built next to this package in the repository, if it is there. */
export function defaultUi(): string | undefined {
  const dir = fileURLToPath(new URL("../../../apps/explorer/dist/", import.meta.url));
  return dir;
}

const exists = async (path: string) => stat(path).then(
  () => true,
  () => false,
);

/** Joins a relative path onto a folder, refusing anything that would leave it. */
function inside(base: string, rel: string): string {
  if (!rel || isAbsolute(rel) || rel.includes("\0")) throw new HttpError(400, "Invalid path.");
  const full = resolve(base, rel);
  if (full !== base && !full.startsWith(base + sep)) throw new HttpError(400, "The path leaves the application folder.");
  return full;
}

/**
 * Refuses a file whose folder is, through a symbolic link, outside `base` (for writes and
 * deletes). A link to a file is safe: renaming over it or removing it replaces the link only.
 */
async function realInside(base: string, file: string): Promise<void> {
  let dir = dirname(file);
  while (!(await exists(dir)) && dir !== dirname(dir)) dir = dirname(dir);
  const [realBase, realDir] = await Promise.all([realpath(base), realpath(dir)]);
  if (realDir !== realBase && !realDir.startsWith(realBase + sep)) throw new HttpError(400, "The path leads outside the workspace through a symbolic link.");
}

/** Decodes a URL component, answering 400 rather than 500 for malformed escapes. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HttpError(400, "Malformed URL.");
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Creates a folder; when it is new, adds a .gitignore so git leaves its contents alone. */
async function privateFolder(dir: string): Promise<void> {
  if (await exists(dir)) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".gitignore"), "# Written by wasms serve; not part of the model.\n*\n");
}

/** Writes through a temporary file and a rename, so a reader never sees half a file. */
async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, text);
  await rename(tmp, file);
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "application";
}

async function countJson(dir: string): Promise<number> {
  let n = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) n += await countJson(join(dir, entry.name));
    else if (entry.name.endsWith(".json")) n++;
  }
  return n;
}

function cookies(req: IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) out.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return out;
}

function sameSecret(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Splits "code --wait" into a program and its arguments (no shell is involved). */
function editorCommand(command: string): [string, string[]] {
  const words = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((w) => w.replace(/^["']|["']$/g, "")) ?? [];
  return [words[0] ?? command, words.slice(1)];
}

export async function startServer(options: ServeOptions): Promise<RunningServer> {
  if (!options.root && !options.store) throw new Error("Give a workspace folder, a store, or both.");
  /** False when only a store is served: the folder routes then hold nothing. */
  const folders = !!options.root;
  const root = folders ? resolve(options.root!) : "";
  if (folders && !(await exists(root))) throw new Error(`${root} does not exist.`);
  const log = options.log ?? (() => {});
  const single = folders && (await exists(join(root, "application.json")));
  const stored: StoreApi | undefined = options.store ? await openStoreApi({ dir: resolve(options.store), apps: options.apps, actor: options.actor, log }) : undefined;
  const ui = options.ui && (await exists(join(options.ui, "index.html"))) ? resolve(options.ui) : undefined;
  const editor = [options.editor, process.env.WASMS_EDITOR, process.env.EDITOR].map((e) => e?.trim()).find((e) => !!e);
  let token: string | undefined = options.token ?? randomBytes(24).toString("base64url");
  const sessions = new Set<string>();
  let port = 0;
  /** What the explorer learns about this server once signed in. */
  const about = {
    ...(folders && { root }),
    single,
    editor: !!editor,
    ...(stored && { store: { location: stored.location, ...(stored.only && { apps: stored.only }) } }),
  };
  if (folders && stored) {
    // The explorer lists folder applications first, so a store application of the same name would be hidden.
    const names = new Set((await appDirs()).map((a) => a.slug));
    const clash = (await stored.slugs()).filter((s) => names.has(s));
    if (clash.length) log(`the workspace folder and the store both hold ${clash.join(", ")}; the explorer shows the folder's.`);
  }

  // ----- applications -----

  async function appDirs(): Promise<Array<{ slug: string; dir: string }>> {
    if (!folders) return [];
    if (single) return [{ slug: slugify(basename(root)), dir: root }];
    const out: Array<{ slug: string; dir: string }> = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || !SLUG.test(entry.name)) continue;
      if (await exists(join(root, entry.name, "application.json"))) out.push({ slug: entry.name, dir: join(root, entry.name) });
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async function appDir(slug: string): Promise<string> {
    const found = (await appDirs()).find((a) => a.slug === slug);
    if (!found) throw new HttpError(404, `There is no application ${slug} in ${root}.`);
    return found.dir;
  }

  async function summary(slug: string, dir: string): Promise<AppSummary> {
    // One broken application.json must not hide the workspace's other applications.
    let name = slug;
    try {
      name = (JSON.parse(await readFile(join(dir, "application.json"), "utf8")) as { name?: string }).name ?? slug;
    } catch {
      name = `${slug} (application.json cannot be read)`;
    }
    const counted = new Map<string, number>();
    let documents = 1;
    for (const t of STORED_TYPES) {
      if (!t.exportPath || t.exportPath.endsWith(".json")) continue;
      const n = await countJson(join(dir, t.exportPath));
      counted.set(t.type, n);
      documents += n;
    }
    // Saves rename files into their folders, so a folder's time moves with every save.
    let updated = 0;
    for (const folder of ["application.json", ...new Set(STORED_TYPES.map((t) => t.exportPath!).filter((p) => !p.endsWith(".json")))]) {
      const info = await stat(join(dir, folder)).catch(() => undefined);
      if (info && info.mtimeMs > updated) updated = info.mtimeMs;
    }
    const info = await stat(join(dir, "application.json"));
    return {
      slug,
      name,
      backend: "server",
      readOnly: false,
      counts: {
        documents,
        interactions: counted.get("interaction") ?? 0,
        states: counted.get("state") ?? 0,
        findings: counted.get("finding") ?? 0,
        evidence: (await listEvidence(dir)).length,
      },
      createdAt: info.birthtime.toISOString(),
      updatedAt: new Date(updated || info.mtimeMs).toISOString(),
      path: dir,
    };
  }

  async function listEvidence(dir: string): Promise<string[]> {
    const names = await readdir(join(dir, "evidence")).catch(() => [] as string[]);
    return names.filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).map((n) => `sha256:${n.slice(0, 64)}`);
  }

  /** Where each document of an application lives, kept until the folder changes. */
  const sources = new Map<string, Map<string, string>>();
  async function sourcesOf(slug: string, dir: string): Promise<Map<string, string>> {
    const cached = sources.get(slug);
    if (cached) return cached;
    const { graph } = await loadFolder(dir);
    const map = new Map([...graph.documents].map(([id, e]) => [id, e.source ?? exportPathFor(id)]));
    sources.set(slug, map);
    return map;
  }

  // A hash of what this server last wrote to each file (null: deleted it), so the watcher
  // reports only changes made by other programs, however soon after a save they happen.
  const ownWrites = new Map<string, string | null>();
  const wrote = (file: string, text: string | null) => ownWrites.set(file, text === null ? null : sha256(text));

  const indexTimers = new Map<string, NodeJS.Timeout>();
  /** Regenerates index.md shortly after the last change to an application. */
  function refreshIndex(slug: string, dir: string) {
    clearTimeout(indexTimers.get(slug));
    indexTimers.set(
      slug,
      setTimeout(() => {
        indexTimers.delete(slug);
        void loadFolder(dir)
          .then(({ graph }) => writeAtomic(join(dir, "index.md"), renderIndex(graph)))
          .catch((err: unknown) => log(`index.md for ${slug}: ${String(err)}`));
      }, 2000),
    );
  }

  function checkDocuments(documents: unknown): WasmsDocument[] {
    if (!Array.isArray(documents)) throw new HttpError(400, "Expected a list of documents.");
    const invalid: Array<{ id: string; errors: Array<{ path: string; message: string }> }> = [];
    for (const doc of documents) {
      const id = (doc as { id?: unknown })?.id;
      if (typeof id !== "string" || !isId(id) || !STORED_TYPES.some((t) => t.type === typeOfId(id))) {
        invalid.push({ id: String(id), errors: [{ path: "/id", message: "is not the id of a stored document" }] });
        continue;
      }
      const { errors } = validateDocument(doc);
      if (errors.length) invalid.push({ id, errors: errors.map((e) => ({ path: e.path, message: e.message })) });
    }
    if (invalid.length) {
      const first = invalid[0]!;
      throw new HttpError(422, `${invalid.length} document${invalid.length === 1 ? " does" : "s do"} not match the schema (${first.id}${first.errors[0]?.path ?? ""}: ${first.errors[0]?.message ?? ""}).`, invalid);
    }
    return documents as WasmsDocument[];
  }

  /**
   * Writes and deletes documents, once all of them are checked. With `base`, the versions the
   * edits started from, a document whose file is different now is not overwritten (409).
   */
  async function saveChange(slug: string, dir: string, change: SavedChange) {
    const put = checkDocuments(change.put);
    if (change.delete.some((id) => !isId(id))) throw new HttpError(400, "Expected a list of ids.");
    if (change.delete.some((id) => typeOfId(id) === "application")) throw new HttpError(422, "The Application document cannot be deleted.");
    const known = await sourcesOf(slug, dir);
    const files = new Map<string, { rel: string; file: string }>();
    for (const id of [...put.map((d) => d.id), ...change.delete]) {
      const rel = known.get(id) ?? exportPathFor(id);
      const file = inside(dir, rel);
      await realInside(dir, file);
      files.set(id, { rel, file });
    }
    const stale: string[] = [];
    for (const [id, { rel, file }] of files) {
      if (!change.base || !Object.hasOwn(change.base, id)) continue;
      const text = await readFile(file, "utf8").catch(() => undefined);
      let now: unknown = null;
      try {
        if (text !== undefined) now = JSON.parse(text);
      } catch {
        throw new HttpError(422, `${rel} is not valid JSON, perhaps because another program is editing it. Fix it before saving.`);
      }
      if (canonicalJson(now) !== canonicalJson(change.base[id] ?? null)) stale.push(id);
    }
    if (stale.length) throw new HttpError(409, `Changed on disk since you read ${stale.length === 1 ? "it" : "them"}: ${stale.join(", ")}.`, stale);
    for (const id of change.delete) {
      const { file } = files.get(id)!;
      wrote(file, null);
      await rm(file, { force: true });
      known.delete(id);
    }
    for (const doc of put) {
      const { rel, file } = files.get(doc.id)!;
      const text = json(exportOrder(doc));
      wrote(file, text);
      await writeAtomic(file, text);
      known.set(doc.id, rel);
    }
    refreshIndex(slug, dir);
    return { saved: put.length, deleted: change.delete.length };
  }

  async function checkExchange(value: unknown): Promise<Exchange> {
    const { errors } = validateExchange(value);
    if (errors.length) throw new HttpError(422, `The exchange does not match the schema (${errors[0]!.path}: ${errors[0]!.message}).`, errors);
    const exchange = value as Exchange;
    if (!HASH.test(exchange.hash) || (await hashEntry(exchange.entry)) !== exchange.hash) throw new HttpError(422, "The exchange's hash does not match its entry.");
    return exchange;
  }

  async function writeExchange(dir: string, exchange: Exchange) {
    const file = join(dir, "evidence", `${exchange.hash.slice(7)}.json`);
    if (await exists(file)) return; // content-addressed: the same hash is the same exchange
    const text = json(exchange);
    wrote(file, text);
    await writeAtomic(file, text);
  }

  async function createApp(body: unknown): Promise<AppSummary> {
    if (!folders) throw new HttpError(409, "This server holds a store and no workspace folder.");
    if (single) throw new HttpError(409, `This server holds one application (${root}). Serve its parent folder to create others.`);
    const input = body as { name?: string; documents?: unknown; exchanges?: unknown[]; wires?: Array<{ hash?: string }>; reserved?: string[] };
    const documents = checkDocuments(input?.documents ?? []);
    const app = documents.find((d) => typeOfId(d.id) === "application") as (WasmsDocument & { name?: string }) | undefined;
    if (!app) throw new HttpError(422, "An application needs an Application document.");
    const name = input.name?.trim() || app.name || "Application";
    const taken = new Set([...(await appDirs()).map((a) => a.slug), ...(input.reserved ?? [])]);
    let slug = slugify(name);
    for (let i = 2; taken.has(slug) || (await exists(join(root, slug))); i++) slug = `${slugify(name)}-${i}`;
    const dir = join(root, slug);
    const docs = documents.map((d) => (d.id === app.id ? ({ ...d, name } as WasmsDocument) : d));
    // Everything is checked before anything is written, and a failed write leaves no folder behind.
    const exchanges: Exchange[] = [];
    for (const exchange of input.exchanges ?? []) exchanges.push(await checkExchange(exchange));
    try {
      for (const doc of docs) await writeAtomic(join(dir, exportPathFor(doc.id)), json(exportOrder(doc)));
      for (const exchange of exchanges) await writeExchange(dir, exchange);
      for (const wire of input.wires ?? []) {
        if (typeof wire.hash !== "string" || !HASH.test(wire.hash)) continue;
        await writeAtomic(join(dir, "wire", `${wire.hash.slice(7)}.json`), json(wire));
      }
      await writeAtomic(join(dir, "index.md"), renderIndex(new Graph(docs)));
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      throw err;
    }
    log(`created ${dir}`);
    return summary(slug, dir);
  }

  // ----- outside changes -----

  type Watch = { watchers: Map<string, FSWatcher>; clients: Set<ServerResponse>; timer?: NodeJS.Timeout; paths: Set<string> };
  const watches = new Map<string, Watch>();
  /** Folders of an application that hold JSON files: the root and one per stored type, plus evidence. */
  const FOLDERS = ["", ...new Set(STORED_TYPES.map((t) => t.exportPath!).filter((p) => !p.endsWith(".json"))), "evidence", "wire"];

  function subscribe(slug: string, dir: string, res: ServerResponse) {
    let w = watches.get(slug);
    if (!w) {
      const entry: Watch = { watchers: new Map(), clients: new Set(), paths: new Set() };
      const changed = (rel: string) => {
        const file = join(dir, rel);
        void readFile(file, "utf8")
          .catch(() => null)
          .then((now) => {
            if (ownWrites.has(file) && ownWrites.get(file) === (now === null ? null : sha256(now))) return;
            ownWrites.delete(file);
            sources.delete(slug);
            entry.paths.add(rel.split(sep).join("/"));
            clearTimeout(entry.timer);
            entry.timer = setTimeout(() => {
              const paths = [...entry.paths];
              entry.paths.clear();
              for (const client of entry.clients) client.write(`event: change\ndata: ${JSON.stringify({ paths })}\n\n`);
            }, 150);
          });
      };
      // One non-recursive watcher per folder: Linux's recursive mode can lose files replaced by rename.
      const add = (folder: string) => {
        if (entry.watchers.has(folder)) return;
        try {
          const watcher = watch(join(dir, folder), (_event, name) => {
            if (!name) return;
            const rel = folder ? join(folder, String(name)) : String(name);
            if (!folder && FOLDERS.includes(String(name))) return add(String(name)); // a type folder appeared
            if (!folder && String(name) === ".wasms") return add(".wasms");
            // In .wasms only the suppressions are the application's; settings and trash are the workspace's.
            if (folder === ".wasms") return void (String(name) === "suppressions.json" && changed(rel));
            if (String(name).startsWith(".")) return;
            // Documents may sit in subfolders of a type folder (loadFolder reads them too).
            if (folder && !rel.endsWith(".json")) {
              void stat(join(dir, rel)).then((info) => info.isDirectory() && add(rel), () => {});
              return;
            }
            if (rel.endsWith(".json")) changed(rel);
          });
          watcher.on("error", () => {
            watcher.close();
            entry.watchers.delete(folder);
          });
          entry.watchers.set(folder, watcher);
        } catch {
          // the folder does not exist yet; the root watcher adds it when it appears
        }
      };
      const addTree = async (folder: string) => {
        add(folder);
        for (const item of await readdir(join(dir, folder), { withFileTypes: true }).catch(() => [])) {
          if (item.isDirectory() && !item.name.startsWith(".")) await addTree(join(folder, item.name));
        }
      };
      add("");
      add(".wasms");
      for (const folder of FOLDERS.slice(1)) void addTree(folder);
      watches.set(slug, entry);
      w = entry;
    }
    w.clients.add(res);
    res.on("close", () => {
      w!.clients.delete(res);
      if (!w!.clients.size) {
        for (const watcher of w!.watchers.values()) watcher.close();
        clearTimeout(w!.timer);
        watches.delete(slug);
      }
    });
  }

  /** Stops watching an application and ends its event streams. */
  function unwatch(slug: string) {
    const w = watches.get(slug);
    if (!w) return;
    for (const watcher of w.watchers.values()) watcher.close();
    for (const client of w.clients) client.end();
    clearTimeout(w.timer);
    watches.delete(slug);
  }

  // ----- HTTP -----

  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = () => new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  async function serveStatic(res: ServerResponse, pathname: string) {
    if (!ui) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("The explorer is not built here. Run `npm run build`, or pass --ui <dir>.\n");
      return;
    }
    let rel = decode(pathname).replace(/^\/+/, "") || "index.html";
    let file: string;
    try {
      file = inside(ui, rel);
    } catch {
      return send(res, 400, { error: "Invalid path." });
    }
    if (!(await stat(file).then((s) => s.isFile(), () => false))) {
      rel = "index.html";
      file = join(ui, rel);
    }
    let body: Buffer | string = await readFile(file);
    const type = CONTENT_TYPES[extname(file)] ?? "application/octet-stream";
    if (rel === "index.html") {
      // Tells the explorer it is served by `wasms serve`, so it uses the server backend.
      body = body.toString("utf8").replace("<head>", '<head>\n    <meta name="wasms-server" content="1" />');
    }
    res.writeHead(200, {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      ...(rel === "index.html" ? { "Content-Security-Policy": "frame-ancestors 'none'", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" } : {}),
    });
    res.end(body);
  }

  async function api(req: IncomingMessage, res: ServerResponse, parts: string[]) {
    const method = req.method ?? "GET";
    const session = cookies(req).get(SESSION_COOKIE);
    const signedIn = !!session && sessions.has(session);

    if (parts[0] === "session") {
      if (method === "GET") return send(res, signedIn ? 200 : 401, signedIn ? about : { error: "Not signed in." });
      if (method === "POST") {
        const offered = (await readBody(req) as { token?: unknown } | undefined)?.token;
        if (typeof offered !== "string" || !token || !sameSecret(offered, token)) {
          if (signedIn) return send(res, 200, about);
          throw new HttpError(403, "That sign-in address has been used, or is not for this server. Restart wasms serve for a new one.");
        }
        token = undefined; // one-time
        const id = randomBytes(32).toString("base64url");
        sessions.add(id);
        log("signed in");
        return send(res, 200, about, { "Set-Cookie": `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/` });
      }
      throw new HttpError(405, "Method not allowed.");
    }
    if (!signedIn) throw new HttpError(401, "This browser is not signed in to wasms serve (was it restarted?). Open the address it printed.");

    // /api/settings/<name>: explorer layouts and pane settings (plan D8), outside the model.
    if (parts[0] === "settings" && parts.length === 2) {
      const name = parts[1]!;
      if (!SETTING.test(name)) throw new HttpError(400, "Invalid setting name.");
      // With no workspace folder, settings live in the store's settings table.
      if (!folders && stored) {
        if (method === "GET") {
          const value = await stored.getSetting(name);
          return value === undefined ? send(res, 404, { error: "Not set." }) : send(res, 200, value);
        }
        if (method === "PUT") {
          const body = await readBody(req);
          if (body === undefined) throw new HttpError(400, "A setting needs a JSON body.");
          await stored.setSetting(name, body);
          return send(res, 204);
        }
        throw new HttpError(405, "Method not allowed.");
      }
      const folder = join(root, ".wasms", "settings");
      const file = join(folder, `${name}.json`);
      if (method === "GET") {
        const text = await readFile(file, "utf8").catch(() => undefined);
        if (text === undefined) return send(res, 404, { error: "Not set." });
        try {
          return send(res, 200, JSON.parse(text) as unknown);
        } catch {
          throw new HttpError(422, `.wasms/settings/${name}.json is not valid JSON.`);
        }
      }
      if (method === "PUT") {
        const body = await readBody(req);
        if (body === undefined) throw new HttpError(400, "A setting needs a JSON body.");
        await privateFolder(folder);
        await writeAtomic(file, json(body));
        return send(res, 204);
      }
      throw new HttpError(405, "Method not allowed.");
    }

    if (parts[0] === "store") {
      if (!stored) throw new HttpError(404, "This server holds no store.");
      return stored.handle(req, res, parts.slice(1));
    }
    if (parts[0] !== "apps") throw new HttpError(404, "Not found.");
    if (parts.length === 1) {
      if (method === "GET") return send(res, 200, await Promise.all((await appDirs()).map((a) => summary(a.slug, a.dir))));
      if (method === "POST") return send(res, 201, await createApp(await readBody(req)));
      throw new HttpError(405, "Method not allowed.");
    }

    const slug = parts[1]!;
    if (!SLUG.test(slug)) throw new HttpError(400, "Invalid application.");
    const dir = await appDir(slug);
    const rest = parts.slice(2);

    if (!rest.length) {
      if (method === "GET") {
        const { graph, problems } = await loadFolder(dir);
        sources.set(slug, new Map([...graph.documents].map(([id, e]) => [id, e.source ?? exportPathFor(id)])));
        return send(res, 200, { summary: await summary(slug, dir), documents: [...graph.documents.values()], evidence: await listEvidence(dir), problems: [...problems, ...graph.problems] });
      }
      if (method === "PATCH") {
        const name = (await readBody(req) as { name?: unknown } | undefined)?.name;
        if (typeof name !== "string" || !name.trim()) throw new HttpError(400, "A name is required.");
        const file = join(dir, "application.json");
        let app: Record<string, unknown>;
        try {
          app = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
        } catch {
          throw new HttpError(422, "application.json is not valid JSON; fix it before renaming.");
        }
        const text = json(exportOrder({ ...app, name: name.trim() } as unknown as WasmsDocument));
        wrote(file, text);
        await writeAtomic(file, text);
        refreshIndex(slug, dir);
        return send(res, 200, await summary(slug, dir));
      }
      if (method === "DELETE") {
        if (single) throw new HttpError(409, "This server holds one application; it cannot delete it.");
        // Moved aside rather than deleted: the folder may be the user's only copy.
        const trash = join(root, ".wasms", "trash", `${slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
        await privateFolder(dirname(trash));
        clearTimeout(indexTimers.get(slug)); // a pending index.md would recreate the folder
        indexTimers.delete(slug);
        unwatch(slug);
        await rename(dir, trash);
        sources.delete(slug);
        for (const file of ownWrites.keys()) if (file.startsWith(dir + sep)) ownWrites.delete(file);
        log(`moved ${dir} to ${trash}`);
        return send(res, 200, { trash });
      }
      throw new HttpError(405, "Method not allowed.");
    }

    const [what, arg] = rest;
    if (what === "changes" && rest.length === 1) {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      const change = readChange(await readBody(req));
      return send(res, 200, await saveChange(slug, dir, change));
    }
    if (what === "evidence") {
      if (!arg && method === "GET") return send(res, 200, await listEvidence(dir));
      if (!arg && method === "POST") {
        const exchange = await checkExchange(await readBody(req));
        await writeExchange(dir, exchange);
        return send(res, 201, { hash: exchange.hash });
      }
      if (arg && method === "GET") {
        if (!HASH.test(arg)) throw new HttpError(400, "Invalid hash.");
        const text = await readFile(join(dir, "evidence", `${arg.slice(7)}.json`), "utf8").catch(() => undefined);
        return text === undefined ? send(res, 404, { error: "No such exchange." }) : send(res, 200, JSON.parse(text) as unknown);
      }
    }
    // Accepted analysis results (docs/analysis-rules.md), kept with the application so they can be committed.
    if (what === "suppressions" && rest.length === 1) {
      const file = join(dir, ".wasms", "suppressions.json");
      if (method === "GET") {
        const text = await readFile(file, "utf8").catch(() => undefined);
        if (text === undefined) return send(res, 200, { suppressions: [] });
        try {
          return send(res, 200, { suppressions: parseSuppressions(JSON.parse(text)) });
        } catch {
          throw new HttpError(422, ".wasms/suppressions.json is not valid JSON.");
        }
      }
      if (method === "PUT") {
        const body = (await readBody(req)) as { suppressions?: unknown } | undefined;
        if (!Array.isArray(body?.suppressions)) throw new HttpError(400, "Expected a suppressions list.");
        const list = parseSuppressions(body);
        if (list.length !== body.suppressions.length) throw new HttpError(400, "Every suppression needs a key and a rule.");
        await realInside(dir, file);
        await mkdir(dirname(file), { recursive: true });
        const text = `${JSON.stringify({ suppressions: list }, null, 2)}\n`;
        wrote(file, text);
        await writeAtomic(file, text);
        return send(res, 200, { saved: list.length });
      }
      throw new HttpError(405, "Method not allowed.");
    }
    if (what === "wire" && arg && method === "GET") {
      if (!HASH.test(arg)) throw new HttpError(400, "Invalid hash.");
      const text = await readFile(join(dir, "wire", `${arg.slice(7)}.json`), "utf8").catch(() => undefined);
      return text === undefined ? send(res, 404, { error: "No such wire record." }) : send(res, 200, JSON.parse(text) as unknown);
    }
    // The files the watcher reported, so the explorer reloads only what changed.
    if (what === "files" && method === "GET") {
      const paths = new URL(req.url ?? "/", "http://x").searchParams.getAll("path");
      if (!paths.length || paths.length > 200) throw new HttpError(400, "Give between 1 and 200 paths.");
      const files = await Promise.all(
        paths.map(async (rel) => {
          const text = await readFile(inside(dir, rel), "utf8").catch(() => undefined);
          if (text === undefined) return { path: rel };
          try {
            return { path: rel, json: JSON.parse(text) as unknown };
          } catch (err) {
            return { path: rel, error: (err as Error).message };
          }
        }),
      );
      return send(res, 200, { files, summary: await summary(slug, dir) });
    }
    if (what === "open" && method === "POST") {
      const rel = (await readBody(req) as { path?: unknown } | undefined)?.path;
      if (typeof rel !== "string") throw new HttpError(400, "A path is required.");
      const file = inside(dir, rel);
      if (!(await exists(file))) throw new HttpError(404, `${rel} is not saved yet.`);
      if (!editor) {
        // Each segment is escaped (spaces, #, %, ?); a Windows drive letter keeps its colon.
        const segments = file.split(sep).map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)));
        return send(res, 200, { url: `vscode://file${segments.join("/").replace(/^(?!\/)/, "/")}` });
      }
      const [program, args] = editorCommand(editor);
      const child = spawn(program, [...args, file], { detached: true, stdio: "ignore" });
      // Reports a missing program rather than claiming the file opened.
      await new Promise<void>((started, failed) => {
        child.once("spawn", started);
        child.once("error", (err) => failed(new HttpError(500, `Could not run the editor (${program}): ${err.message}`)));
      });
      child.unref();
      return send(res, 200, { opened: true });
    }
    if (what === "events" && method === "GET") {
      openEvents(res);
      subscribe(slug, dir, res);
      return;
    }
    throw new HttpError(404, "Not found.");
  }

  const server = createServer((req, res) => {
    void (async () => {
      // DNS rebinding and other local pages: only this address may be used, and writes
      // must come from a page this server served.
      if (!allowedHosts().has(req.headers.host ?? "")) return send(res, 403, { error: "Unexpected Host header." });
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "HEAD" && !allowedOrigins().has(String(req.headers.origin ?? ""))) return send(res, 403, { error: "Unexpected or missing Origin header." });
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/")) {
        const parts = url.pathname.slice(5).split("/").filter(Boolean).map(decode);
        return api(req, res, parts);
      }
      if (method !== "GET" && method !== "HEAD") return send(res, 405, { error: "Method not allowed." });
      return serveStatic(res, url.pathname);
    })().catch((err: unknown) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, details: err.details });
      log(`error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });

  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(options.port ?? 4317, "127.0.0.1", () => done());
  }).catch(async (err: unknown) => {
    await stored?.close();
    throw err;
  });
  port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/#auth=${token}`;
  return {
    port,
    url,
    close: () =>
      new Promise<void>((done) => {
        for (const slug of [...watches.keys()]) unwatch(slug);
        for (const t of indexTimers.values()) clearTimeout(t);
        server.closeAllConnections();
        server.close(() => done());
      }).then(() => stored?.close()),
  };
}

/**
 * `wasms serve [<workspace>] [--store <dir>] [--app <slug>]… [--port <n>] [--ui <dir>] [--editor <command>] [--actor <name>]`;
 * flags also take `--flag=value`. With no workspace folder, the store is served: `--store`, then
 * $WASMS_STORE, then .wasms/store, as for `wasms store`.
 */
export async function serveCommand(args: string[]): Promise<number> {
  const usage = "Usage: wasms serve [<workspace>] [--store <dir>] [--app <slug>]... [--port <n>] [--ui <dir>] [--editor <command>] [--actor <name>]";
  const flags = new Map<string, string>();
  const apps: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const match = /^--(port|ui|editor|store|app|actor)(?:=(.*))?$/.exec(arg);
    if (match) {
      const value = match[2] ?? args[++i];
      if (value === undefined) {
        console.error(`--${match[1]} needs a value.\n${usage}`);
        return 2;
      }
      if (match[1] === "app") apps.push(value);
      else flags.set(match[1]!, value);
    } else if (arg.startsWith("--")) {
      console.error(`Unknown option ${arg}.\n${usage}`);
      return 2;
    } else positional.push(arg);
  }
  const root = positional[0];
  if (positional.length > 1) {
    console.error(usage);
    return 2;
  }
  // A workspace folder alone serves folders, as before; a store is added only when asked for.
  const store = flags.get("store") ?? (root ? undefined : (process.env.WASMS_STORE ?? ".wasms/store"));
  if (apps.length && !store) {
    console.error(`--app chooses applications of a store; give --store too.\n${usage}`);
    return 2;
  }
  if (store && !(await exists(join(store, "store.sqlite")))) {
    console.error(`No store in ${resolve(store)} (expected store.sqlite). Create one with wasms store init, or give a workspace folder.\n${usage}`);
    return 2;
  }
  const port = flags.has("port") ? Number(flags.get("port")) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port < 65536)) {
    console.error("--port must be a port number.");
    return 2;
  }
  const ui = flags.get("ui") ?? defaultUi();
  const running = await startServer({ root, store, apps, port, ui, editor: flags.get("editor"), actor: flags.get("actor"), log: (m) => console.error(`wasms serve: ${m}`) });
  if (!ui || !(await exists(join(ui, "index.html")))) console.error(`wasms serve: no explorer build at ${ui}; serving the API only.`);
  const what = [root && resolve(root), store && `the store in ${resolve(store)}${apps.length ? ` (${apps.join(", ")})` : ""}`].filter(Boolean).join(" and ");
  console.log(`Serving ${what}\nOpen ${running.url}\n(The link signs in once; keep this terminal open. Ctrl+C stops the server.)`);
  await new Promise<void>((done) => {
    const stop = () => void running.close().then(done);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
