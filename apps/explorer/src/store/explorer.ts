import { ANALYSIS_RULES, analyzeGraph, exportPathFor, Graph, typeOfId, validateDocument, type AnalysisResult, type Exchange, type Suppression, type GraphProblem, type LintFinding, type LintLevel, type SchemaError, type Sourced, type WasmsDocument } from "@wasms/core";
import { notify } from "../actions/notice";
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { StaleSaveError, classifyFiles, type AppSummary, type WorkspaceBackend } from "../backends/types";
import { defaultWorkspace, type Workspace } from "../backends/workspace";
import { ValidationClient } from "../validation/client";
import type { FromWorker } from "../validation/protocol";

export interface LoadedApp {
  summary: AppSummary;
  backend: WorkspaceBackend;
  graph: Graph;
  problems: GraphProblem[];
  /** Files that could not be read (JSON syntax errors), as the backend last reported them. */
  fileProblems: GraphProblem[];
  /** Hashes of stored exchanges; bodies stay in the backend until a view asks. */
  evidence: string[];
  loadMs: number;
}

export interface Validation {
  status: "idle" | "running" | "done" | "failed";
  findings: LintFinding[];
  byId: Map<string, LintFinding[]>;
  counts: Record<LintLevel, number>;
  /** Analysis results from the model alone (docs/analysis-rules.md), suppressed ones included. */
  analysis: AnalysisResult[];
  ms?: number;
  message?: string;
}

/** The analysis rules that read stored exchanges (A001, A013), run when asked because every exchange must be loaded. */
export interface EvidenceCheck {
  status: "idle" | "running" | "done" | "failed";
  results: AnalysisResult[];
  /** The graph the check ran against; a different current graph means the results may be out of date. */
  graph?: Graph;
  exchanges?: number;
  ms?: number;
  message?: string;
}

/** One undoable edit: the stored documents it touched, before and after (null: absent). */
export interface EditEntry {
  label: string;
  before: Map<string, WasmsDocument | null>;
  after: Map<string, WasmsDocument | null>;
}

/** What an edit changes: documents written and ids removed (a Changeset has this shape). */
export interface Changes {
  upsert: WasmsDocument[];
  removed: string[];
}

/** A change as other windows receive it (plan E2: detached panes follow unsaved edits). */
export interface ChangeEvent {
  /** "evidence": exchanges were stored (their hashes are in `evidence`). */
  kind: "edit" | "saved" | "evidence";
  label: string;
  upsert: WasmsDocument[];
  remove: string[];
  evidence?: string[];
}

/** The open application with the pending count of a newer summary (the badge on Changes). The rest follows its reload. */
function withPending(app: LoadedApp, summary: AppSummary): LoadedApp {
  const { pending } = summary.counts;
  if (pending === app.summary.counts.pending) return app;
  return { ...app, summary: { ...app.summary, counts: { ...app.summary.counts, pending } } };
}

export interface ExplorerState {
  workspace: Workspace;
  apps: AppSummary[];
  appsStatus: "idle" | "loading" | "ready";
  app?: LoadedApp;
  appStatus: "idle" | "loading" | "ready" | "error";
  appError?: string;
  validation: Validation;
  /** Stored documents as they were at the last save, for every document changed since (null: did not exist). */
  baseline: Map<string, WasmsDocument | null>;
  /** Ids of stored documents that differ from the last save. */
  unsaved: Set<string>;
  /**
   * Unsaved documents that another program changed since the edit began. Their baseline is
   * the other program's version. Saving is refused until the user chooses (save, keepTheirs).
   */
  conflicts: Set<string>;
  /** Schema errors of changed documents, checked at once on the main thread (plan F2). */
  schemaErrors: Map<string, SchemaError[]>;
  history: { undo: EditEntry[]; redo: EditEntry[] };
  saveStatus: "idle" | "saving" | "error";
  saveError?: string;
  /** Accepted analysis results for the open application. */
  suppressions: Suppression[];
  evidenceCheck: EvidenceCheck;
  /**
   * Counts writes to a store-backed application (saves here, and writes by other programs the
   * server reports), so document history and the review queue know to read again.
   */
  changesVersion: number;

  refreshApps(): Promise<AppSummary[]>;
  /** Marks the store's changesets as changed, so history and the review queue read them again. */
  bumpChanges(): void;
  openApp(slug: string): Promise<void>;
  closeApp(): void;
  applyChanges(upsert: WasmsDocument[], remove?: string[]): void;
  /** Applies a change as one undoable step. Returns false when the application is read-only or nothing changed. */
  edit(label: string, changes: Changes): boolean;
  /** Applies a change made in another window. */
  applyRemote(event: ChangeEvent): void;
  undo(): void;
  redo(): void;
  /**
   * Writes every unsaved document to the backend. Resolves false when nothing could be saved,
   * which includes `conflicts` unless `overwrite` says to replace the other versions.
   */
  save(options?: { overwrite?: boolean }): Promise<boolean>;
  /** Drops the edits to conflicting documents in favour of the other versions (undoable). */
  keepTheirs(): void;
  /** Returns every changed document to its saved state (undoable). */
  discard(): void;
  /** Stores exchanges at once (they are content-addressed, so storing is safe before the model is saved). */
  addEvidence(exchanges: Exchange[]): Promise<void>;
  /** Changed documents and removed ids since the last save, for a window that has just opened. */
  pendingChanges(): ChangeEvent;
  /** Listens for local changes, to pass them to other windows. */
  onChange(listener: (event: ChangeEvent) => void): () => void;
  importFiles(files: Array<{ path: string; json: unknown }>, name?: string): Promise<AppSummary>;
  copyApp(slug: string, name?: string): Promise<AppSummary>;
  renameApp(slug: string, name: string): Promise<void>;
  deleteApp(slug: string): Promise<void>;
  /**
   * Reloads documents changed on disk by other programs (plan E3). Unsaved edits are
   * kept; a document changed both here and on disk keeps the edit and becomes a conflict.
   */
  reloadFromDisk(paths?: string[]): Promise<void>;
  /** Loads every stored exchange and runs the evidence rules. */
  checkEvidence(): Promise<void>;
  /** Records results as accepted. Resolves false when the backend cannot store suppressions. */
  suppress(results: AnalysisResult[], reason?: string): Promise<boolean>;
  unsuppress(keys: string[]): Promise<void>;
}

/**
 * Compiles the schemas an edit checks against, one document type per idle
 * moment, so the first edit of a session shows its field errors at once
 * (compiling takes about 150 ms; plan F7 allows 50 ms).
 */
function warmSchemas(graph: Graph): void {
  const idle = (work: () => void) => ("requestIdleCallback" in globalThis ? requestIdleCallback(() => work()) : setTimeout(work, 50));
  const bySchema = new Map<string, WasmsDocument>();
  for (const { doc } of graph.documents.values()) if (!bySchema.has(doc.$schema)) bySchema.set(doc.$schema, doc);
  const queue = [...bySchema.values()];
  const next = () => {
    const doc = queue.shift();
    if (!doc) return;
    validateDocument(doc);
    idle(next);
  };
  idle(next);
}

const emptyValidation = (): Validation => ({ status: "idle", findings: [], analysis: [], byId: new Map(), counts: { error: 0, mapped: 0, "scan-ready": 0 } });
const EVIDENCE_RULES = Object.keys(ANALYSIS_RULES).filter((id) => ANALYSIS_RULES[id]!.evidence);

function summarise(findings: LintFinding[]): Pick<Validation, "byId" | "counts"> {
  const byId = new Map<string, LintFinding[]>();
  const counts: Record<LintLevel, number> = { error: 0, mapped: 0, "scan-ready": 0 };
  for (const f of findings) {
    counts[f.level]++;
    if (f.id) (byId.get(f.id) ?? byId.set(f.id, []).get(f.id)!).push(f);
  }
  return { byId, counts };
}

export function createExplorerStore(workspace: Workspace = defaultWorkspace()): StoreApi<ExplorerState> {
  let validator: ValidationClient | undefined;
  let loadToken = 0;
  let unwatch: (() => void) | undefined;
  let reloading: Promise<void> | undefined;
  /** Paths waiting to be reloaded; "all" for a full reload. */
  let pendingReload: Set<string> | "all" | undefined;
  const listeners = new Set<(event: ChangeEvent) => void>();
  const emit = (event: ChangeEvent) => listeners.forEach((l) => l(event));
  const same = (a: WasmsDocument | null | undefined, b: WasmsDocument | null | undefined) => (a ?? null) === (b ?? null) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const fresh = () => ({ baseline: new Map<string, WasmsDocument | null>(), unsaved: new Set<string>(), conflicts: new Set<string>(), schemaErrors: new Map<string, SchemaError[]>(), history: { undo: [], redo: [] }, saveStatus: "idle" as const, saveError: undefined });

  return createStore<ExplorerState>()((set, get) => {
    /** The state that follows from a new baseline. A document that is no longer unsaved is no longer in conflict. */
    const unsavedState = (baseline: Map<string, WasmsDocument | null>, conflicts: Iterable<string> = get().conflicts) => ({
      baseline,
      unsaved: new Set(baseline.keys()),
      conflicts: new Set([...conflicts].filter((id) => baseline.has(id))),
      // With nothing left to save, an earlier refusal no longer matters.
      ...(!baseline.size && get().saveStatus === "error" && { saveStatus: "idle" as const, saveError: undefined }),
    });
    const onResult = (result: FromWorker) => {
      if (result.type === "failed") set({ validation: { ...get().validation, status: "failed", message: result.message } });
      else set({ validation: { status: "done", findings: result.findings, analysis: result.analysis, ...summarise(result.findings), ms: result.ms } });
    };
    const validation = () => (validator ??= new ValidationClient(onResult));

    const toChanges = (docs: Map<string, WasmsDocument | null>) => {
      const upsert: WasmsDocument[] = [];
      const remove: string[] = [];
      for (const [id, doc] of docs) if (doc) upsert.push(doc);
      else remove.push(id);
      return { upsert, remove };
    };

    /** The save under way, if any. */
    let saving: Promise<unknown> | undefined;
    const save = async (overwrite: boolean): Promise<boolean> => {
      const { app, baseline, schemaErrors, conflicts } = get();
      if (!app || !baseline.size) return true;
      const backend = app.backend;
      if (backend.readOnly || !backend.saveDocuments || !backend.deleteDocuments) {
        set({ saveStatus: "error", saveError: `${backend.label} are read-only.` });
        return false;
      }
      // The server backend rejects schema-invalid documents (plan F4); the browser backend keeps to the same rule.
      const invalid = [...baseline.keys()].filter((id) => schemaErrors.get(id)?.length);
      if (invalid.length) {
        set({ saveStatus: "error", saveError: `${invalid.length} changed ${invalid.length === 1 ? "document does" : "documents do"} not match the schema. Fix ${invalid.length === 1 ? "it" : "them"} before saving.` });
        return false;
      }
      const stale = () => {
        const n = get().conflicts.size;
        set({ saveStatus: "error", saveError: `${n === 1 ? "A document you edited was" : `${n || "Some"} documents you edited were`} changed by another program. Nothing was saved.` });
        return false;
      };
      if (conflicts.size && !overwrite) return stale();
      const upsert: WasmsDocument[] = [];
      const remove: string[] = [];
      for (const id of baseline.keys()) {
        const doc = app.graph.get(id) as WasmsDocument | undefined;
        if (doc) upsert.push(doc);
        else remove.push(id);
      }
      set({ saveStatus: "saving", saveError: undefined });
      try {
        if (backend.saveChanges) {
          // One changeset, described by the edits it holds (newest last).
          const touched = new Set(baseline.keys());
          const labels = [...new Set(get().history.undo.filter((e) => [...e.after.keys()].some((id) => touched.has(id))).map((e) => e.label))];
          const message = labels.length > 4 ? `${labels.slice(-4).join("; ")} and ${labels.length - 4} more` : labels.join("; ");
          await backend.saveChanges(app.summary.slug, { put: upsert, delete: remove, base: Object.fromEntries(baseline) }, message || undefined);
        } else {
          if (remove.length) await backend.deleteDocuments(app.summary.slug, remove);
          if (upsert.length) await backend.saveDocuments(app.summary.slug, upsert);
        }
      } catch (err) {
        if (err instanceof StaleSaveError) {
          // Written elsewhere a moment ago, before the server could report it. Reading it finds the conflicts.
          await get().reloadFromDisk();
          return stale();
        }
        set({ saveStatus: "error", saveError: err instanceof Error ? err.message : String(err) });
        return false;
      }
      // Edits made while saving stay unsaved.
      const current = get().app!.graph;
      const next = new Map(get().baseline);
      for (const d of upsert) if (same(current.get(d.id) as WasmsDocument | undefined, d)) next.delete(d.id);
      else next.set(d.id, d);
      for (const id of remove) if (!current.get(id)) next.delete(id);
      else next.set(id, null);
      // What was in conflict is now overwritten; a conflict found while saving is not.
      set({ ...unsavedState(next, [...get().conflicts].filter((id) => !conflicts.has(id))), saveStatus: "idle" });
      if (backend.history) get().bumpChanges();
      emit({ kind: "saved", label: "Save", upsert, remove });
      notify(`Saved ${upsert.length + remove.length} ${upsert.length + remove.length === 1 ? "document" : "documents"}`);
      void get().refreshApps();
      return true;
    };

    /** Replaces documents in the graph, tracks what differs from the last save, and re-validates. */
    const apply = (upsert: WasmsDocument[], remove: string[], label = "Change"): EditEntry => {
      const app = get().app!;
      const before = new Map<string, WasmsDocument | null>();
      const after = new Map<string, WasmsDocument | null>();
      const removed = new Set(remove);
      const replaced = new Map(upsert.map((d) => [d.id, d]));
      for (const id of [...replaced.keys(), ...removed]) before.set(id, (app.graph.get(id) as WasmsDocument | undefined) ?? null);
      const docs: Array<Sourced<WasmsDocument>> = [];
      for (const [id, entry] of app.graph.documents) {
        if (removed.has(id)) continue;
        const next = replaced.get(id);
        docs.push(next ? { doc: next, source: entry.source } : entry);
        replaced.delete(id);
      }
      for (const doc of replaced.values()) docs.push({ doc });
      // Unchanged documents keep their references from the previous graph (documents are never mutated in place).
      const graph = new Graph(docs, { reuse: app.graph });
      const baseline = new Map(get().baseline);
      const schemaErrors = new Map(get().schemaErrors);
      for (const [id, prev] of before) {
        const now = (graph.get(id) as WasmsDocument | undefined) ?? null;
        after.set(id, now);
        if (!baseline.has(id)) baseline.set(id, prev);
        if (same(baseline.get(id), now)) baseline.delete(id);
        const errors = now ? validateDocument(now).errors : [];
        if (errors.length) schemaErrors.set(id, errors);
        else schemaErrors.delete(id);
      }
      set({ app: { ...app, graph, problems: graph.problems }, ...unsavedState(baseline), schemaErrors, validation: { ...get().validation, status: "running" } });
      validation().change(upsert, remove);
      return { label, before, after };
    };

    const locate = async (slug: string) => {
      // The listed applications already say where each is kept; ask the backends only when the slug is new.
      const known = get().apps.find((a) => a.slug === slug);
      const backend = (known && workspace.backend(known.backend)) || (await workspace.locate(slug));
      if (!backend) throw new Error(`There is no application named “${slug}”.`);
      return backend;
    };

    return {
      workspace,
      apps: [],
      appsStatus: "idle",
      appStatus: "idle",
      validation: emptyValidation(),
      suppressions: [],
      evidenceCheck: { status: "idle", results: [] },
      changesVersion: 0,
      ...fresh(),

      bumpChanges() {
        set({ changesVersion: get().changesVersion + 1 });
      },

      async refreshApps() {
        set({ appsStatus: "loading" });
        const apps = await workspace.listApps();
        const app = get().app;
        const summary = apps.find((a) => a.slug === app?.summary.slug && a.backend === app.summary.backend);
        set({ apps, appsStatus: "ready", ...(app && summary && { app: withPending(app, summary) }) });
        return apps;
      },

      async openApp(slug) {
        if (get().app?.summary.slug === slug && get().appStatus === "ready") return;
        const token = ++loadToken;
        set({ appStatus: "loading", appError: undefined });
        try {
          const started = performance.now();
          const backend = await locate(slug);
          const loaded = await backend.loadApp(slug);
          const graph = new Graph(loaded.documents);
          if (token !== loadToken) return;
          set({
            app: { summary: loaded.summary, backend, graph, problems: graph.problems, fileProblems: loaded.problems ?? [], evidence: loaded.evidence, loadMs: Math.round(performance.now() - started) },
            appStatus: "ready",
            ...fresh(),
            validation: { ...emptyValidation(), status: "running" },
            suppressions: [],
            evidenceCheck: { status: "idle", results: [] },
          });
          backend
            .getSuppressions?.(slug)
            .then((suppressions) => token === loadToken && set({ suppressions }))
            .catch((err: unknown) => notify(`Suppressions could not be read: ${err instanceof Error ? err.message : String(err)}`));
          validation().load(
            loaded.documents.map((d) => d.doc),
            loaded.evidence,
          );
          if (!backend.readOnly) warmSchemas(graph);
          unwatch?.();
          unwatch = backend.watch?.(
            slug,
            (paths) => {
              if (backend.history) get().bumpChanges();
              // Suppressions edited elsewhere (a git pull, say) are read again on their own.
              const SUPPRESSIONS = ".wasms/suppressions.json";
              if (paths?.includes(SUPPRESSIONS)) {
                void backend
                  .getSuppressions?.(slug)
                  .then((suppressions) => get().app?.summary.slug === slug && set({ suppressions }))
                  .catch((err: unknown) => notify(`Suppressions could not be read: ${err instanceof Error ? err.message : String(err)}`));
                paths = paths.filter((p) => p !== SUPPRESSIONS);
                if (!paths.length) return;
              }
              void get().reloadFromDisk(paths);
            },
            (message) => notify(message),
          );
          const unreadable = loaded.problems?.filter((p) => p.code === "parse-error") ?? [];
          if (unreadable.length) notify(`${unreadable.length} ${unreadable.length === 1 ? "file is" : "files are"} not valid JSON and ${unreadable.length === 1 ? "was" : "were"} left out: ${unreadable.map((p) => p.source).join(", ")}`);
        } catch (err) {
          if (token === loadToken) set({ appStatus: "error", appError: err instanceof Error ? err.message : String(err) });
        }
      },

      closeApp() {
        loadToken++;
        unwatch?.();
        unwatch = undefined;
        validator?.cancel();
        set({ app: undefined, appStatus: "idle", validation: emptyValidation(), suppressions: [], evidenceCheck: { status: "idle", results: [] }, ...fresh() });
      },

      applyChanges(upsert, remove = []) {
        apply(upsert, remove);
      },

      edit(label, changes) {
        const app = get().app;
        if (!app) return false;
        if (app.backend.readOnly) {
          notify("Switch to Edit Mode to change a template");
          return false;
        }
        const upsert = changes.upsert.filter((d) => !same(app.graph.get(d.id) as WasmsDocument | undefined, d));
        const removed = changes.removed.filter((id) => app.graph.get(id));
        if (!upsert.length && !removed.length) return false;
        const entry = apply(upsert, removed, label);
        set({ history: { undo: [...get().history.undo.slice(-199), entry], redo: [] } });
        emit({ kind: "edit", label, upsert, remove: removed });
        return true;
      },

      applyRemote(event) {
        const app = get().app;
        if (!app) return;
        if (event.kind === "evidence") {
          const added = (event.evidence ?? []).filter((h) => !app.evidence.includes(h));
          if (!added.length) return;
          set({ app: { ...app, evidence: [...app.evidence, ...added] } });
          validation().change([], [], added);
          return;
        }
        if (event.kind === "saved") {
          const baseline = new Map(get().baseline);
          for (const d of event.upsert) if (same(get().app!.graph.get(d.id) as WasmsDocument | undefined, d)) baseline.delete(d.id);
          for (const id of event.remove) if (!get().app!.graph.get(id)) baseline.delete(id);
          set(unsavedState(baseline));
          return;
        }
        const entry = apply(event.upsert, event.remove, event.label);
        set({ history: { undo: [...get().history.undo.slice(-199), entry], redo: [] } });
      },

      undo() {
        const { undo, redo } = get().history;
        const entry = undo.at(-1);
        if (!entry) return;
        const { upsert, remove } = toChanges(entry.before);
        apply(upsert, remove);
        set({ history: { undo: undo.slice(0, -1), redo: [...redo, entry] } });
        emit({ kind: "edit", label: `Undo ${entry.label}`, upsert, remove });
        notify(`Undid ${entry.label}`);
      },

      redo() {
        const { undo, redo } = get().history;
        const entry = redo.at(-1);
        if (!entry) return;
        const { upsert, remove } = toChanges(entry.after);
        apply(upsert, remove);
        set({ history: { undo: [...undo, entry], redo: redo.slice(0, -1) } });
        emit({ kind: "edit", label: `Redo ${entry.label}`, upsert, remove });
        notify(`Redid ${entry.label}`);
      },

      save({ overwrite = false } = {}) {
        // One at a time: a second save would send what the first is still writing, and look like another program's change.
        const next = saving ? saving.then(() => save(overwrite)) : save(overwrite);
        const done = next.catch(() => {}).finally(() => {
          if (saving === done) saving = undefined;
        });
        saving = done;
        return next;
      },

      keepTheirs() {
        const { baseline, conflicts } = get();
        const { upsert, remove } = toChanges(new Map([...conflicts].map((id) => [id, baseline.get(id) ?? null])));
        get().edit("Use the other version", { upsert, removed: remove });
      },

      discard() {
        const { baseline } = get();
        if (!baseline.size) return;
        const { upsert, remove } = toChanges(baseline);
        get().edit("Discard changes", { upsert, removed: remove });
      },

      async addEvidence(exchanges) {
        const app = get().app;
        if (!app?.backend.saveExchange) throw new Error(`${app?.backend.label ?? "This backend"} cannot store evidence.`);
        const added: string[] = [];
        for (const e of exchanges) {
          await app.backend.saveExchange(app.summary.slug, e);
          if (!app.evidence.includes(e.hash)) added.push(e.hash);
        }
        if (!added.length) return;
        const latest = get().app!;
        set({ app: { ...latest, evidence: [...latest.evidence, ...added] } });
        validation().change([], [], added);
        emit({ kind: "evidence", label: "Store evidence", upsert: [], remove: [], evidence: added });
      },

      pendingChanges() {
        const { upsert, remove } = toChanges(new Map([...get().baseline.keys()].map((id) => [id, (get().app?.graph.get(id) as WasmsDocument | undefined) ?? null])));
        return { kind: "edit", label: "Unsaved changes", upsert, remove };
      },

      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },


      async importFiles(files, name) {
        const input = classifyFiles(files);
        if (!input.documents.length) throw new Error("None of the files is a WASMS document.");
        const summary = await workspace.createApp({ ...input, name });
        if (input.suppressions?.length) await workspace.backend(summary.backend)?.saveSuppressions?.(summary.slug, input.suppressions);
        await get().refreshApps();
        return summary;
      },

      async checkEvidence() {
        const app = get().app;
        if (!app) return;
        const token = loadToken;
        set({ evidenceCheck: { ...get().evidenceCheck, status: "running" } });
        try {
          const started = performance.now();
          const exchanges = new Map<string, Exchange>();
          // Only exchanges an Observation links as evidence are read by the rules.
          const stored = new Set(app.evidence);
          const linked = [...new Set(app.graph.interactions.flatMap((i) => (i.observations ?? []).flatMap((o) => (o.evidence ?? []).map((link) => link.ref))))].filter((h) => stored.has(h));
          // A few at a time: a large application has thousands of exchanges.
          for (let i = 0; i < linked.length; i += 32) {
            const batch = await Promise.all(linked.slice(i, i + 32).map((h) => app.backend.getExchange(app.summary.slug, h)));
            for (const e of batch) if (e) exchanges.set(e.hash, e);
          }
          if (token !== loadToken) return;
          const graph = get().app!.graph;
          const results = analyzeGraph(graph, { rules: EVIDENCE_RULES, exchanges });
          set({ evidenceCheck: { status: "done", results, graph, exchanges: exchanges.size, ms: Math.round(performance.now() - started) } });
        } catch (err) {
          if (token === loadToken) set({ evidenceCheck: { status: "failed", results: [], message: err instanceof Error ? err.message : String(err) } });
        }
      },

      async suppress(results, reason) {
        const app = get().app;
        if (!app?.backend.saveSuppressions) return false;
        const createdAt = new Date().toISOString();
        const keys = new Set(results.map((r) => r.key));
        const next = [
          ...get().suppressions.filter((s) => !keys.has(s.key)),
          ...results.map((r): Suppression => ({ key: r.key, rule: r.rule, id: r.id, ...(reason?.trim() ? { reason: reason.trim() } : {}), createdAt })),
        ];
        await app.backend.saveSuppressions(app.summary.slug, next);
        if (get().app === app || get().app?.summary.slug === app.summary.slug) set({ suppressions: next });
        return true;
      },

      async unsuppress(keys) {
        const app = get().app;
        if (!app?.backend.saveSuppressions) return;
        const drop = new Set(keys);
        const next = get().suppressions.filter((s) => !drop.has(s.key));
        await app.backend.saveSuppressions(app.summary.slug, next);
        if (get().app?.summary.slug === app.summary.slug) set({ suppressions: next });
      },

      async copyApp(slug, name) {
        const source = await locate(slug);
        const loaded = await source.loadApp(slug);
        const exchanges = (await Promise.all(loaded.evidence.map((h) => source.getExchange(slug, h)))).filter((e) => !!e);
        // Wire records are reached through their exchanges' wireRef.
        const wireRefs = [...new Set(exchanges.map((e) => e.wireRef).filter((r): r is string => !!r))];
        const wires = (await Promise.all(wireRefs.map(async (ref) => ({ ref, wire: await source.getWire(slug, ref) }))))
          .filter((w): w is { ref: string; wire: Record<string, unknown> } => !!w.wire)
          .map(({ ref, wire }) => ({ ...wire, hash: ref }));
        const suppressions = (await source.getSuppressions?.(slug)) ?? [];
        const summary = await workspace.createApp({ name: name ?? `${loaded.summary.name} (copy)`, documents: loaded.documents.map((d) => d.doc), exchanges, wires });
        if (suppressions.length) await workspace.backend(summary.backend)?.saveSuppressions?.(summary.slug, suppressions);
        await get().refreshApps();
        return summary;
      },

      async renameApp(slug, name) {
        const backend = await locate(slug);
        if (!backend.renameApp) throw new Error(`${backend.label} is read-only.`);
        await backend.renameApp(slug, name);
        await get().refreshApps();
        const app = get().app;
        if (app?.summary.slug !== slug) return;
        // Rename in memory rather than reloading, which would drop unsaved edits. The stored
        // Application document now has the new name, so the baseline gets it too.
        const appId = app.graph.application?.id;
        const summary = get().apps.find((a) => a.slug === slug) ?? { ...app.summary, name };
        if (!appId) return set({ app: { ...app, summary } });
        const renamed = { ...app.graph.get(appId)!, name } as WasmsDocument;
        const graph = new Graph(
          [...app.graph.documents.values()].map((e) => (e.doc.id === appId ? { doc: renamed, source: e.source } : e)),
          { reuse: app.graph },
        );
        const baseline = new Map(get().baseline);
        const saved = baseline.get(appId);
        if (saved) {
          baseline.set(appId, { ...saved, name } as WasmsDocument);
          if (same(baseline.get(appId), renamed)) baseline.delete(appId);
        }
        set({ app: { ...app, summary, graph, problems: graph.problems }, ...unsavedState(baseline) });
        validation().change([renamed], []);
      },

      async reloadFromDisk(paths) {
        pendingReload = !paths || pendingReload === "all" ? "all" : new Set([...(pendingReload ?? []), ...paths]);
        if (reloading) return reloading;

        /** A document as last loaded or saved: the baseline for edited ones, the graph's for the rest. */
        const savedEntries = (app: LoadedApp) => {
          const { baseline } = get();
          const out = new Map<string, Sourced<WasmsDocument>>();
          for (const [id, entry] of app.graph.documents) if (!baseline.has(id)) out.set(id, entry);
          for (const [id, saved] of baseline) if (saved) out.set(id, { doc: saved, source: app.graph.documents.get(id)?.source });
          return out;
        };
        const pathOf = (id: string, entry: Sourced<WasmsDocument>) => entry.source ?? exportPathFor(id);

        /** What is on disk now: every document, the evidence hashes and the unreadable files. */
        const readDisk = async (app: LoadedApp, only?: string[]) => {
          const slug = app.summary.slug;
          if (only && app.backend.readFiles && only.length <= 200) {
            // Only the files the watcher reported; everything else is as last loaded or saved.
            const { files, summary } = await app.backend.readFiles(slug, only);
            const disk = savedEntries(app);
            const byPath = new Map([...disk].map(([id, e]) => [pathOf(id, e), id]));
            let evidence = [...app.evidence];
            const fileProblems = app.fileProblems.filter((p) => !only.includes(p.source ?? ""));
            for (const file of files) {
              const hash = /^evidence\/([0-9a-f]{64})\.json$/.exec(file.path);
              if (hash) {
                const h = `sha256:${hash[1]}`;
                if (file.json !== undefined && !evidence.includes(h)) evidence.push(h);
                else if (file.json === undefined && !file.error) evidence = evidence.filter((e) => e !== h);
                continue;
              }
              const previous = byPath.get(file.path);
              if (file.error) {
                // Mid-edit in another program: keep the last version that could be read.
                fileProblems.push({ code: "parse-error", message: `${file.path}: ${file.error}`, source: file.path });
                continue;
              }
              if (file.json === undefined) {
                if (previous) disk.delete(previous);
                continue;
              }
              const doc = file.json as WasmsDocument;
              if (typeof doc?.id !== "string" || !typeOfId(doc.id)) continue; // not a model document
              if (previous && previous !== doc.id) disk.delete(previous);
              disk.set(doc.id, { doc, source: file.path });
            }
            return { disk, evidence, fileProblems, summary: summary ?? app.summary };
          }
          const loaded = await app.backend.loadApp(slug);
          const disk = new Map(loaded.documents.map((e) => [e.doc.id, e]));
          const fileProblems = loaded.problems ?? [];
          // A file that no longer parses keeps its last readable version rather than vanishing.
          const unreadable = new Set(fileProblems.filter((p) => p.code === "parse-error").map((p) => p.source));
          for (const [id, entry] of savedEntries(app)) if (!disk.has(id) && unreadable.has(pathOf(id, entry))) disk.set(id, entry);
          return { disk, evidence: loaded.evidence, fileProblems, summary: loaded.summary };
        };

        const run = async (only?: string[]) => {
          const start = get().app;
          if (!start) return;
          const read = await readDisk(start, only);
          const current = get().app;
          if (current?.summary.slug !== start.summary.slug) return;
          const { disk } = read;
          const { unsaved } = get();
          const docs: Array<Sourced<WasmsDocument>> = [];
          for (const [id, entry] of disk) {
            if (!unsaved.has(id)) docs.push(entry);
            else if (current.graph.get(id)) docs.push({ doc: current.graph.get(id) as WasmsDocument, source: entry.source });
          }
          for (const [id, entry] of current.graph.documents) if (!disk.has(id) && unsaved.has(id)) docs.push(entry);
          const graph = new Graph(docs, { reuse: current.graph });
          const upsert: WasmsDocument[] = [];
          const remove: string[] = [];
          for (const [id, { doc }] of graph.documents) if (!same(current.graph.get(id) as WasmsDocument | undefined, doc)) upsert.push(doc);
          for (const id of current.graph.documents.keys()) if (!graph.get(id)) remove.push(id);
          // The saved state of an edited document is now what is on disk.
          const baseline = new Map(get().baseline);
          const conflicts: string[] = [];
          for (const id of unsaved) {
            const onDisk = disk.get(id)?.doc ?? null;
            if (!same(baseline.get(id), onDisk)) {
              conflicts.push(id);
              baseline.set(id, onDisk);
            }
            if (same(baseline.get(id), (graph.get(id) as WasmsDocument | undefined) ?? null)) baseline.delete(id);
          }
          const added = read.evidence.filter((h) => !current.evidence.includes(h));
          const dropped = current.evidence.filter((h) => !read.evidence.includes(h));
          const before = new Set(current.fileProblems.map((p) => p.source));
          const newlyUnreadable = read.fileProblems.filter((p) => !before.has(p.source));
          const problemsChanged = newlyUnreadable.length > 0 || read.fileProblems.length !== current.fileProblems.length;
          // The Applications list follows this application's counts and name without rescanning the workspace.
          const apps = get().apps.map((a) => (a.slug === read.summary.slug ? read.summary : a));
          if (!upsert.length && !remove.length && !added.length && !dropped.length && !conflicts.length && !problemsChanged && read.summary.name === current.summary.name) {
            // A changeset queued or resolved elsewhere changes the counts and nothing else.
            set({ apps, app: withPending(current, read.summary) });
            return;
          }
          // Undo steps that touch reloaded documents would bring back what another program replaced.
          const touched = new Set([...upsert.map((d) => d.id), ...remove].filter((id) => !unsaved.has(id)));
          const keep = (e: EditEntry) => ![...e.before.keys()].some((id) => touched.has(id));
          const { undo, redo } = get().history;
          set({
            apps,
            app: { ...current, summary: read.summary, graph, problems: graph.problems, fileProblems: read.fileProblems, evidence: read.evidence },
            ...unsavedState(baseline, [...get().conflicts, ...conflicts]),
            history: { undo: undo.filter(keep), redo: redo.filter(keep) },
            validation: { ...get().validation, status: "running" },
          });
          // The worker can add evidence to its copy but not take it away; removals reload it.
          if (dropped.length) validation().load([...graph.documents.values()].map((e) => e.doc), read.evidence);
          else validation().change(upsert, remove, added);
          const n = upsert.length + remove.length;
          const where = current.backend.kind === "store" ? "in the store" : "on disk";
          if (newlyUnreadable.length) {
            notify(`${newlyUnreadable.map((p) => p.source).join(", ")} ${newlyUnreadable.length === 1 ? "is" : "are"} not valid JSON; showing the last version that could be read`);
          } else if (conflicts.length) {
            const names = conflicts.map((id) => (graph.get(id) as { name?: string } | undefined)?.name ?? id);
            notify(`${names.join(", ")} changed ${where} while you were editing ${conflicts.length === 1 ? "it" : "them"}. Your version is kept; saving will ask which to use.`);
          } else if (n) notify(`Reloaded ${n} ${n === 1 ? "document" : "documents"} changed ${where}`);
        };

        reloading = (async () => {
          try {
            while (pendingReload) {
              const take = pendingReload;
              pendingReload = undefined;
              await run(take === "all" ? undefined : [...take]);
            }
          } catch (err) {
            pendingReload = undefined;
            notify(`Could not reload changes from disk: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            reloading = undefined;
          }
        })();
        return reloading;
      },

      async deleteApp(slug) {
        const backend = await locate(slug);
        if (!backend.deleteApp) throw new Error(`${backend.label} is read-only.`);
        await backend.deleteApp(slug);
        if (get().app?.summary.slug === slug) get().closeApp();
        await get().refreshApps();
      },
    };
  });
}

let store = createExplorerStore();

/** Replace the store, for tests and for the server backend's start-up (E3). */
export function resetExplorerStore(next: StoreApi<ExplorerState>): void {
  store = next;
}

export function explorerStore(): StoreApi<ExplorerState> {
  return store;
}

const Scope = createContext<StoreApi<ExplorerState> | undefined>(undefined);
/** Gives the editors inside it another state to read and change: a proposed version of the model (views/changes). */
export const ExplorerScope = Scope.Provider;
export const useScope = (): StoreApi<ExplorerState> | undefined => useContext(Scope);

export function useExplorer<T>(selector: (state: ExplorerState) => T): T {
  return useStore(useScope() ?? store, selector);
}
