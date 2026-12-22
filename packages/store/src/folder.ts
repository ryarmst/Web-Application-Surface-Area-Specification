// Lossless import and export between a store and the folder interchange format
// (ADR 0002). Export writes each document to the path it was imported from, in
// the canonical text the store keeps, so an imported folder exports unchanged.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Graph, OBJECT_TYPES, parseSuppressions, renderIndex, type Exchange, type GraphProblem, type Suppression, type WireRecord } from "@wasms/core";
import { loadEvidence, loadFolder } from "@wasms/core/node";
import { documentText } from "./sqlite.js";
import { StoreError, type ApplyResult, type ChangeMeta, type Changeset, type Store, type StoredApp } from "./types.js";

/** A URL-safe slug from a folder or application name. */
export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "application";
}

export interface FolderContents {
  documents: Array<{ document: import("@wasms/core").WasmsDocument; path: string }>;
  exchanges: Exchange[];
  wires: WireRecord[];
  suppressions?: Suppression[];
}

/** Reads an application folder. Unreadable files are refused, so nothing is lost silently. */
export async function readFolder(dir: string): Promise<FolderContents> {
  const { graph, problems } = await loadFolder(dir);
  const all: GraphProblem[] = [...problems, ...graph.problems];
  const exchanges = [...(await loadEvidence(dir, all)).values()];
  const wires: WireRecord[] = [];
  for (const name of (await readdir(join(dir, "wire")).catch(() => [] as string[])).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      wires.push(JSON.parse(await readFile(join(dir, "wire", name), "utf8")) as WireRecord);
    } catch (err) {
      all.push({ code: "parse-error", message: `wire/${name}: ${(err as Error).message}`, source: `wire/${name}` });
    }
  }
  let suppressions: Suppression[] | undefined;
  const text = await readFile(join(dir, ".wasms", "suppressions.json"), "utf8").catch(() => undefined);
  if (text !== undefined) {
    try {
      suppressions = parseSuppressions(JSON.parse(text));
    } catch (err) {
      all.push({ code: "parse-error", message: `.wasms/suppressions.json: ${(err as Error).message}`, source: ".wasms/suppressions.json" });
    }
  }
  if (all.length) throw new StoreError("invalid", `${dir}: ${all.map((p) => p.message).join("; ")}`, all);
  const documents = [...graph.documents].map(([id, e]) => ({ document: e.doc, path: e.source ?? id }));
  return { documents, exchanges, wires, ...(suppressions && { suppressions }) };
}

export interface ImportOptions {
  /** Default: the folder's name, as `wasms serve` names applications. */
  slug?: string;
  /**
   * When the application exists, bring it in line with the folder: documents
   * missing from the folder are deleted, and so are suppressions when it has no
   * `.wasms/suppressions.json`. Without it, an existing slug is refused.
   */
  update?: boolean;
  meta?: Partial<ChangeMeta>;
}

export interface ImportResult {
  app: StoredApp;
  /** Absent when an update found nothing to change. */
  changeset?: Changeset;
  created: boolean;
  unchanged: number;
}

/** Imports an application folder into the store as one changeset. */
export async function importFolder(store: Store, dir: string, options: ImportOptions = {}): Promise<ImportResult> {
  const contents = await readFolder(dir);
  const slug = options.slug ?? slugify(basename(resolve(dir)));
  const meta: ChangeMeta = { source: "import", tool: "wasms store import", message: `Import ${dir}`, ...options.meta };
  const existing = await store.getApp(slug);
  if (!existing) {
    const { app, changeset } = await store.createApp(
      slug,
      { documents: contents.documents, exchanges: contents.exchanges, wires: contents.wires, ...(contents.suppressions && { suppressions: contents.suppressions }) },
      meta,
    );
    return { app, changeset, created: true, unchanged: 0 };
  }
  if (!options.update) throw new StoreError("exists", `An application "${slug}" already exists. Use update to bring it in line with the folder.`);
  for (const e of contents.exchanges) await store.putExchange(slug, e);
  for (const w of contents.wires) await store.putWire(slug, w);
  const inFolder = new Set(contents.documents.map((d) => d.document.id));
  const gone = (await store.listDocuments(slug)).map((d) => d.document.id).filter((id) => !inFolder.has(id));
  const result: ApplyResult = await store.apply(slug, { put: contents.documents, delete: gone }, meta);
  // After the documents: a folder that is refused leaves the suppressions as they were.
  await store.setSuppressions(slug, contents.suppressions ?? []);
  return { app: (await store.getApp(slug))!, ...(result.changeset && { changeset: result.changeset }), created: false, unchanged: result.unchanged };
}

export interface ExportOptions {
  /** Remove what is already in the folder's type, evidence and wire folders, and its suppressions, first. */
  clean?: boolean;
}

/** Writes an application's current state to a folder. History is never exported (ADR 0002). */
export async function exportFolder(store: Store, slug: string, dir: string, options: ExportOptions = {}): Promise<string[]> {
  const docs = await store.listDocuments(slug);
  if (options.clean) {
    // Every type's folder, not only those written now: the application may no longer have any Findings, say.
    const types = OBJECT_TYPES.map((t) => t.exportPath).filter((p): p is string => !!p);
    const top = new Set([...types, ...docs.map((d) => d.path)].map((p) => p.split("/")[0]!).filter((p) => !p.endsWith(".json")));
    for (const folder of [...top, "evidence", "wire"]) await rm(join(dir, folder), { recursive: true, force: true });
    await rm(join(dir, ".wasms", "suppressions.json"), { force: true });
  }
  const written: string[] = [];
  const write = async (rel: string, text: string) => {
    const file = join(dir, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    written.push(rel);
  };
  for (const d of docs) await write(d.path, documentText(d.document));
  for (const hash of await store.listEvidence(slug)) {
    const exchange = await store.getExchange(slug, hash);
    if (exchange) await write(`evidence/${hash.slice(7)}.json`, `${JSON.stringify(exchange, null, 2)}\n`);
  }
  for (const hash of await store.listWires(slug)) {
    const wire = await store.getWire(slug, hash);
    if (wire) await write(`wire/${hash.slice(7)}.json`, `${JSON.stringify(wire, null, 2)}\n`);
  }
  const suppressions = await store.getSuppressions(slug);
  if (suppressions.length) await write(".wasms/suppressions.json", `${JSON.stringify({ suppressions }, null, 2)}\n`);
  await write("index.md", renderIndex(new Graph(docs.map((d) => d.document))));
  return written;
}
