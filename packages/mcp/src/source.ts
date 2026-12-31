// Where the server reads models from: a store, application folders, or both.
// Only applications in a store can be changed, and only when the store source allows it.
import { readFile, readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Graph, parseSuppressions, type Exchange, type HarEntry, type Suppression } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { importIntoStore, type ImportCommonOptions, type ImportFormat, type StoreImportResult } from "@wasms/import";
import type { ApplyOptions, ApplyResult, ChangeInput, ChangeMeta, Store } from "@wasms/store";

export interface LoadedApp {
  slug: string;
  graph: Graph;
  /** Files of a folder that could not be read. */
  problems: string[];
  /** Changesets waiting for review (store only). */
  pending: number;
}

export interface ModelSource {
  /** Applications this source serves. */
  list(): Promise<Array<{ slug: string; name: string; from: string }>>;
  has(slug: string): Promise<boolean>;
  load(slug: string): Promise<LoadedApp | undefined>;
  /** Hashes of the stored exchanges (sha256:<hex>). */
  evidence(slug: string): Promise<string[]>;
  exchange(slug: string, hash: string): Promise<Exchange | undefined>;
  suppressions(slug: string): Promise<Suppression[]>;
  /** Writes one changeset. Absent when nothing this source serves can be changed. */
  write?(slug: string, change: ChangeInput, meta: ChangeMeta, options?: ApplyOptions): Promise<ApplyResult>;
  writable?(slug: string): Promise<boolean>;
  /** The changesets waiting for review, and the documents each would change. */
  waiting?(slug: string): Promise<Array<{ id: string; documents: string[] }>>;
  /** Every write waits for a person. */
  readonly reviewAll?: boolean;
  /** The folder that ingest_capture reads captures from. Absent when it may read none. */
  readonly captures?: string;
  /** Imports a capture into an application, and creates that when there is none of this name. */
  ingest?(slug: string, entries: HarEntry[], options: ImportCommonOptions & { format: ImportFormat }): Promise<StoreImportResult>;
}

export interface StoreSourceOptions {
  /** Allow changes (propose_changes). Default false. */
  write?: boolean;
  /** Queue every change, not only those the review rule holds (ADR 0030). */
  reviewAll?: boolean;
  /** A folder with captures that a model may import (ingest_capture). Needs `write`. */
  captures?: string;
}

/** Applications in a store, optionally only the named ones. */
export function storeSource(store: Store, only?: string[], options: StoreSourceOptions = {}): ModelSource {
  const allowed = (slug: string) => !only?.length || only.includes(slug);
  // A graph is kept until the application changes, so a conversation does not parse every document per question.
  const cache = new Map<string, { signature: string; app: LoadedApp }>();
  return {
    list: async () => (await store.listApps()).filter((a) => allowed(a.slug)).map((a) => ({ slug: a.slug, name: a.name, from: "store" })),
    has: async (slug) => allowed(slug) && !!(await store.getApp(slug)),
    async load(slug) {
      const app = allowed(slug) ? await store.getApp(slug) : undefined;
      if (!app) return undefined;
      const [latest] = await store.listChangesets(slug, { limit: 1 });
      const signature = [app.applicationId, latest?.id, latest?.status, app.updatedAt, app.counts.pending].join(" ");
      const held = cache.get(slug);
      if (held?.signature === signature) return held.app;
      const documents = await store.listDocuments(slug);
      const graph = new Graph(documents.map((d) => ({ doc: d.document, source: d.path })));
      const loaded = { slug, graph, problems: [], pending: app.counts.pending };
      cache.set(slug, { signature, app: loaded });
      return loaded;
    },
    evidence: async (slug) => (allowed(slug) ? store.listEvidence(slug) : []),
    exchange: async (slug, hash) => (allowed(slug) ? store.getExchange(slug, hash) : undefined),
    suppressions: async (slug) => (allowed(slug) ? store.getSuppressions(slug) : []),
    ...(options.write && {
      reviewAll: !!options.reviewAll,
      writable: async (slug: string) => allowed(slug) && !!(await store.getApp(slug)),
      waiting: async (slug: string) => {
        if (!allowed(slug)) return [];
        const pending = await store.listChangesets(slug, { status: "pending", limit: 50 });
        return Promise.all(pending.map(async ({ id }) => ({ id, documents: ((await store.getChangeset(id))?.changes ?? []).map((c) => c.id) })));
      },
      write: async (slug: string, change: ChangeInput, meta: ChangeMeta, given: ApplyOptions = {}) => {
        if (!allowed(slug)) throw new Error(`There is no application ${slug}.`);
        return store.apply(slug, change, meta, { ...given, ...(options.reviewAll && { pending: true }) });
      },
      ...(options.captures && {
        captures: options.captures,
        ingest: async (slug: string, entries: HarEntry[], given: ImportCommonOptions & { format: ImportFormat }) => {
          if (!allowed(slug)) throw new Error(`This server serves only ${only!.join(", ")}.`);
          return importIntoStore(store, slug, entries, { ...given, ...(options.reviewAll && { pending: true }) });
        },
      }),
    }),
  };
}

const HASH = /^sha256:[0-9a-f]{64}$/;

/** Application folders, named after the folder. They are read again for every question, so edits show at once. */
export function folderSource(dirs: string[]): ModelSource {
  const bySlug = new Map<string, string>();
  for (const dir of dirs) {
    const path = resolve(dir);
    const slug = basename(path);
    const other = bySlug.get(slug);
    if (other && other !== path) throw new Error(`Two folders are named ${slug}: ${other} and ${path}.`);
    bySlug.set(slug, path);
  }
  const suppressionFile = (dir: string) => join(dir, ".wasms", "suppressions.json");
  return {
    async list() {
      const out = [];
      for (const [slug, dir] of bySlug) {
        // Only this file: a model can hold thousands of others.
        const text = await readFile(join(dir, "application.json"), "utf8").catch(() => "{}");
        let name: unknown;
        try {
          name = (JSON.parse(text) as { name?: unknown } | null)?.name;
        } catch {
          // load() reports the file.
        }
        out.push({ slug, name: typeof name === "string" ? name : slug, from: "folder" });
      }
      return out;
    },
    has: async (slug) => bySlug.has(slug),
    async load(slug) {
      const dir = bySlug.get(slug);
      if (!dir) return undefined;
      const { graph, problems } = await loadFolder(dir);
      return { slug, graph, problems: [...problems, ...graph.problems].map((p) => p.message), pending: 0 };
    },
    async evidence(slug) {
      const dir = bySlug.get(slug);
      if (!dir) return [];
      const files = await readdir(join(dir, "evidence")).catch(() => [] as string[]);
      return files.filter((f) => /^[0-9a-f]{64}\.json$/.test(f)).map((f) => `sha256:${f.slice(0, 64)}`);
    },
    async exchange(slug, hash) {
      const dir = bySlug.get(slug);
      // The hash becomes a file name, so nothing else is accepted.
      if (!dir || !HASH.test(hash)) return undefined;
      let text: string;
      try {
        text = await readFile(join(dir, "evidence", `${hash.slice(7)}.json`), "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw err;
      }
      return JSON.parse(text) as Exchange;
    },
    async suppressions(slug) {
      const dir = bySlug.get(slug);
      if (!dir) return [];
      try {
        return parseSuppressions(JSON.parse(await readFile(suppressionFile(dir), "utf8")));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw err;
      }
    },
  };
}

/** Several sources as one. Two applications with the same name are refused, since a question could mean either. */
export async function combineSources(sources: ModelSource[]): Promise<ModelSource> {
  if (sources.length === 1) return sources[0]!;
  const owner = async (slug: string) => {
    for (const s of sources) if (await s.has(slug)) return s;
    return undefined;
  };
  const list = async () => (await Promise.all(sources.map((s) => s.list()))).flat();
  const importer = sources.find((s) => s.ingest);
  const seen = new Set<string>();
  for (const { slug } of await list()) {
    if (seen.has(slug)) throw new Error(`Two applications are named ${slug}. Leave one out with --app, or rename the folder.`);
    seen.add(slug);
  }
  return {
    list,
    has: async (slug) => !!(await owner(slug)),
    load: async (slug) => (await owner(slug))?.load(slug),
    evidence: async (slug) => (await (await owner(slug))?.evidence(slug)) ?? [],
    exchange: async (slug, hash) => (await owner(slug))?.exchange(slug, hash),
    suppressions: async (slug) => (await (await owner(slug))?.suppressions(slug)) ?? [],
    ...(sources.some((s) => s.write) && {
      reviewAll: sources.some((s) => s.reviewAll),
      writable: async (slug: string) => (await (await owner(slug))?.writable?.(slug)) ?? false,
      waiting: async (slug: string) => (await (await owner(slug))?.waiting?.(slug)) ?? [],
      write: async (slug: string, change: ChangeInput, meta: ChangeMeta, options?: ApplyOptions) => {
        const source = await owner(slug);
        if (!source?.write) throw new Error(`${slug} is served read-only.`);
        return source.write(slug, change, meta, options);
      },
      ...(importer && {
        captures: importer.captures!,
        ingest: async (slug: string, entries: HarEntry[], options: ImportCommonOptions & { format: ImportFormat }) => {
          const source = await owner(slug);
          if (source && source !== importer) throw new Error(`${slug} is served read-only.`);
          return importer.ingest!(slug, entries, options);
        },
      }),
    }),
  };
}
