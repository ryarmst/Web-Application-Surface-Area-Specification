// Applies an import plan: to a store as one `import` changeset, or to a plain
// application folder when there is no store.
import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Graph, type Exchange, type HarEntry, type WasmsDocument } from "@wasms/core";
import { loadEvidence, loadFolder, writeFolder } from "@wasms/core/node";
import { StoreError, type ApplyResult, type ChangeMeta, type Store } from "@wasms/store";
import { ImportError, parseHar } from "./har.js";
import { parseBurpXml } from "./burp.js";
import { planImport, type ImportFormat, type ImportPlan, type ImportReport, type PlanOptions } from "./plan.js";
import { OPENAPI_SOURCE, planOpenApi, type OpenApiDocument, type OpenApiPlanOptions, type OpenApiReport } from "./openapi.js";

/** Reads a capture file as HAR entries. */
export async function readCapture(file: string, format: ImportFormat): Promise<HarEntry[]> {
  return parseCapture(await readFile(file, "utf8"), format);
}

export const parseCapture = (text: string, format: ImportFormat): HarEntry[] => (format === "har" ? parseHar(text) : parseBurpXml(text));

/** The name of the file beside a HAR that says who sent each entry. */
export const contextName = (file: string) => `${file.replace(/\.har$/i, "")}.context.jsonl`;

/**
 * The States that a recording tool noted for the entries of a HAR file, from the file beside it that ends in
 * `.context.jsonl`: one JSON object per line with `entry`, the index of the entry, and `state`, the name of the State.
 */
export async function readContext(file: string): Promise<Array<string | undefined> | undefined> {
  const path = contextName(file);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  return parseContext(text, path);
}

/** `path` is named in errors. */
export function parseContext(text: string, path: string): Array<string | undefined> {
  const states: Array<string | undefined> = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      const { entry, state } = JSON.parse(line) as { entry?: unknown; state?: unknown };
      if (!Number.isSafeInteger(entry) || (entry as number) < 0) throw new Error("entry is not an index");
      if (typeof state === "string" && state.trim()) states[entry as number] = state;
    } catch (err) {
      throw new ImportError(`${path}, line ${i + 1}: ${(err as Error).message}`);
    }
  }
  return states;
}

export interface ImportCommonOptions extends Omit<PlanOptions, "format" | "slug"> {
  /** Actor and message recorded on the changeset. */
  actor?: string;
  message?: string;
  /** Recorded in place of `wasms import har` or `burp`. */
  tool?: string;
}

export interface StoreImportResult {
  report: ImportReport;
  /** Absent when the store already held everything the capture shows. */
  changeset?: ApplyResult["changeset"];
  /** The application did not exist and was created. */
  createdApp: boolean;
  /** Where each exchange went, by hash. */
  placed: ImportPlan["placed"];
}

/**
 * Imports traffic into an application in a store. Documents go in one changeset
 * with source `import`; with `pending` it waits in the review queue. Exchanges are
 * stored at once: the store keeps evidence outside changesets.
 */
export async function importIntoStore(
  store: Store,
  slug: string,
  entries: HarEntry[],
  options: ImportCommonOptions & { format: ImportFormat; pending?: boolean },
): Promise<StoreImportResult> {
  const app = await store.getApp(slug);
  const existing: WasmsDocument[] = app ? (await store.listDocuments(slug)).map((d) => d.document) : [];
  const plan = await planImport(existing, entries, { ...options, slug });
  const meta: ChangeMeta = {
    source: "import",
    tool: options.tool ?? `wasms import ${options.format}`,
    ...(options.actor ? { actor: options.actor } : {}),
    message: options.message ?? `Import ${options.sourceRef ?? options.format} (${plan.report.imported} requests)`,
  };
  if (!plan.documents.length && !plan.exchanges.length) return { report: plan.report, placed: plan.placed, createdApp: false };
  if (!app) {
    const application = plan.documents.find((d) => d.id.startsWith("app_"));
    if (!application) throw new ImportError("the plan has no Application for a new application");
    if (!options.pending) {
      const { changeset } = await store.createApp(slug, { documents: plan.documents, exchanges: plan.exchanges }, meta);
      return { report: plan.report, placed: plan.placed, changeset, createdApp: true };
    }
    // A store creates an application with a changeset that is applied at once, so a pending
    // import into a new application creates it from the Application alone and queues the rest.
    await store.createApp(slug, { documents: [application] }, { ...meta, message: `Create ${slug} for a pending import` });
    for (const e of plan.exchanges) await store.putExchange(slug, e);
    const rest = plan.documents.filter((d) => d !== application);
    const result = await store.apply(slug, { put: rest }, meta, { pending: true });
    return { report: plan.report, placed: plan.placed, ...(result.changeset && { changeset: result.changeset }), createdApp: true };
  }
  for (const e of plan.exchanges) await store.putExchange(slug, e);
  const result = plan.documents.length || plan.deleted.length ? await store.apply(slug, { put: plan.documents, ...(plan.deleted.length ? { delete: plan.deleted } : {}) }, meta, { pending: !!options.pending }) : { unchanged: 0 };
  return { report: plan.report, placed: plan.placed, ...(result.changeset && { changeset: result.changeset }), createdApp: false };
}

export interface FolderImportResult {
  report: ImportReport;
  /** Files written, relative to the folder. */
  written: string[];
}

/** Imports traffic into an application folder, creating it when it does not exist. */
export async function importIntoFolder(dir: string, entries: HarEntry[], options: ImportCommonOptions & { format: ImportFormat; slug?: string }): Promise<FolderImportResult> {
  const exists = await stat(join(dir, "application.json")).then(
    () => true,
    () => false,
  );
  let existing: WasmsDocument[] = [];
  let evidence = new Map<string, Exchange>();
  let previous: Graph | undefined;
  if (exists) {
    const { graph, problems } = await loadFolder(dir);
    evidence = await loadEvidence(dir, problems);
    const all = [...problems, ...graph.problems];
    if (all.length) throw new StoreError("invalid", `${dir}: ${all.map((p) => p.message).join("; ")}`, all);
    existing = graph.all();
    previous = graph;
  }
  const plan = await planImport(existing, entries, { ...options, slug: options.slug ?? basename(resolve(dir)) });
  if (!plan.documents.length && !plan.deleted.length && plan.exchanges.every((e) => evidence.has(e.hash))) return { report: plan.report, written: [] };
  const changed = new Map(plan.documents.map((d) => [d.id, d]));
  const deleted = new Set(plan.deleted);
  const graph = new Graph([...existing.filter((d) => !changed.has(d.id) && !deleted.has(d.id)), ...plan.documents]);
  const written = await writeFolder(graph, dir, { ...(previous && { previous }), exchanges: plan.exchanges.filter((e) => !evidence.has(e.hash)) });
  return { report: plan.report, written };
}

export interface OpenApiImportOptions extends Omit<OpenApiPlanOptions, "slug"> {
  actor?: string;
  message?: string;
}

export interface OpenApiStoreResult {
  report: OpenApiReport;
  /** Absent when the store already held everything the spec documents. */
  changeset?: ApplyResult["changeset"];
  createdApp: boolean;
}

/**
 * Imports an OpenAPI document into an application in a store, as one changeset with
 * source `import`; with `pending` it waits in the review queue.
 */
export async function importOpenApiIntoStore(store: Store, slug: string, spec: OpenApiDocument, options: OpenApiImportOptions & { pending?: boolean } = {}): Promise<OpenApiStoreResult> {
  const app = await store.getApp(slug);
  const existing: WasmsDocument[] = app ? (await store.listDocuments(slug)).map((d) => d.document) : [];
  const plan = planOpenApi(existing, spec, { ...options, slug });
  if (!plan.documents.length) return { report: plan.report, createdApp: false };
  const meta: ChangeMeta = {
    source: "import",
    tool: OPENAPI_SOURCE,
    ...(options.actor ? { actor: options.actor } : {}),
    message: options.message ?? `Import ${options.sourceRef ?? "an OpenAPI document"} (${plan.report.operations} operations)`,
  };
  if (!app) {
    const application = plan.documents.find((d) => d.id.startsWith("app_"));
    if (!application) throw new ImportError("the plan has no Application for a new application");
    if (!options.pending) {
      const { changeset } = await store.createApp(slug, { documents: plan.documents }, meta);
      return { report: plan.report, changeset, createdApp: true };
    }
    // As for traffic: a store creates an application with an applied changeset, so the rest is queued after it.
    await store.createApp(slug, { documents: [application] }, { ...meta, message: `Create ${slug} for a pending import` });
    const result = await store.apply(slug, { put: plan.documents.filter((d) => d !== application) }, meta, { pending: true });
    return { report: plan.report, ...(result.changeset && { changeset: result.changeset }), createdApp: true };
  }
  const result = await store.apply(slug, { put: plan.documents }, meta, { pending: !!options.pending });
  return { report: plan.report, ...(result.changeset && { changeset: result.changeset }), createdApp: false };
}

/** Imports an OpenAPI document into an application folder, creating it when it does not exist. */
export async function importOpenApiIntoFolder(dir: string, spec: OpenApiDocument, options: OpenApiImportOptions & { slug?: string } = {}): Promise<{ report: OpenApiReport; written: string[] }> {
  const previous = await readModel(dir);
  const existing = previous?.all() ?? [];
  const plan = planOpenApi(existing, spec, { ...options, slug: options.slug ?? basename(resolve(dir)) });
  if (!plan.documents.length) return { report: plan.report, written: [] };
  const changed = new Map(plan.documents.map((d) => [d.id, d]));
  const graph = new Graph([...existing.filter((d) => !changed.has(d.id)), ...plan.documents]);
  return { report: plan.report, written: await writeFolder(graph, dir, previous && { previous }) };
}

/** The model in an application folder; undefined when the folder holds no application yet. */
async function readModel(dir: string): Promise<Graph | undefined> {
  const exists = await stat(join(dir, "application.json")).then(
    () => true,
    () => false,
  );
  if (!exists) return undefined;
  const { graph, problems } = await loadFolder(dir);
  const all = [...problems, ...graph.problems];
  if (all.length) throw new StoreError("invalid", `${dir}: ${all.map((p) => p.message).join("; ")}`, all);
  return graph;
}
