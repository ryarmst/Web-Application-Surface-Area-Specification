import { OBJECT_TYPES, parseSuppressions, typeOfId, type Exchange, type GraphProblem, type Sourced, type Suppression, type WasmsDocument } from "@wasms/core";

/** Types stored as their own files; Observations live inside Interactions. */
const STORED_TYPES = new Set(OBJECT_TYPES.filter((t) => t.exportPath).map((t) => t.type));

/** Where an application's files live. `store`: a WASMS store served by `wasms serve --store`, where every save is a changeset. */
export type BackendKind = "bundled" | "browser" | "server" | "store";

export interface AppSummary {
  /** Unique within its backend; part of the URL (`#/app/<slug>/…`). */
  slug: string;
  name: string;
  backend: BackendKind;
  readOnly: boolean;
  counts: { documents: number; interactions: number; states: number; findings: number; evidence: number; /** Changesets waiting for review (store backend). */ pending?: number };
  createdAt?: string;
  updatedAt?: string;
  /** The application's folder on disk (server backend). */
  path?: string;
}

/** An application's model documents, each with the path it is stored at. Evidence is not included. */
export interface AppDocuments {
  summary: AppSummary;
  documents: Array<Sourced<WasmsDocument>>;
  /** Hashes of stored exchanges, so lint can check evidence references without loading them. */
  evidence: string[];
  /** Files that could not be read, such as JSON with a syntax error (server backend). */
  problems?: GraphProblem[];
}

/** One file as read again after a change on disk: its JSON, a parse error, or neither when it is gone. */
export interface FileRead {
  path: string;
  json?: unknown;
  error?: string;
}

/** Files to create an application from: model documents, exchanges and wire records. */
export interface AppImport {
  name?: string;
  documents: WasmsDocument[];
  exchanges?: Exchange[];
  wires?: Array<{ hash: string } & Record<string, unknown>>;
  /** Accepted analysis results (`.wasms/suppressions.json`), stored after the application is created. */
  suppressions?: Suppression[];
}

/** Who or what made a change in a store. */
export type ChangeSource = "manual" | "explorer" | "cli" | "import" | "llm" | "scan";
export type ChangesetStatus = "applied" | "pending" | "rejected" | "reverted";

/** One write to a store (packages/store, `Changeset`). */
export interface ChangesetInfo {
  id: string;
  app: string;
  at: string;
  source: ChangeSource;
  actor?: string;
  tool?: string;
  message?: string;
  status: ChangesetStatus;
  revertOf?: string;
  revertedBy?: string;
  counts: { put: number; deleted: number };
}

/** One document's part in a changeset, with what it replaced and the document's revision now. */
export interface ChangeDetail {
  id: string;
  /** The revision the change became (absent while pending or rejected). */
  revision?: number;
  /** The document's revision when the change was made. */
  baseRevision: number;
  /** The facts it changes: the document itself, Observations in it, or both. Each can be accepted alone. */
  facts: string[];
  /** Absent for a delete. */
  document?: WasmsDocument;
  path?: string;
  /** For a pending change, the document at its base revision; for an applied one, what it replaced. Null: absent. */
  before: WasmsDocument | null;
  currentRevision: number;
  /** A pending change to something that has changed since: accepting it would overwrite that. */
  conflict?: boolean;
}

/** One version of a document from its history, newest first. */
export interface RevisionInfo {
  id: string;
  revision: number;
  changeset: string;
  at: string;
  source: ChangeSource;
  actor?: string;
  tool?: string;
  message?: string;
  status: ChangesetStatus;
  revertedBy?: string;
  revertOf?: string;
  /** Absent when the revision deleted the document. */
  document?: WasmsDocument;
}

/** A document changed by someone else since a changeset was made: accepting or reverting it would overwrite that. */
export interface ConflictInfo {
  id: string;
  expected: number;
  current: number;
}

/** The result of accepting or reverting: refused with conflicts (no changeset) unless forced. */
export interface ChangesetResult {
  changeset?: ChangesetInfo;
  conflicts: ConflictInfo[];
  /** What the user changed in what they accepted, as a changeset of their own. */
  edited?: ChangesetInfo;
  rejected?: ChangesetInfo;
  /** What was not decided about, under the id the changeset had. */
  waiting?: ChangesetInfo;
}

export type Verdict = "accept" | "reject";

/** Decisions about parts of a waiting changeset, by document and fact, and the accepted documents as the user wants them. */
export interface Decision {
  decisions: Record<string, Record<string, Verdict>>;
  edits: WasmsDocument[];
}

/** What a save writes, and the versions its edits started from (null: absent), so that newer ones are not overwritten. */
export interface SaveChange {
  put: WasmsDocument[];
  delete: string[];
  base?: Record<string, WasmsDocument | null>;
}

/** A save was refused because documents changed since they were loaded. Nothing was written. */
export class StaleSaveError extends Error {}

/**
 * Storage for applications (plan F3). Every backend can list, load and read
 * evidence; the optional methods exist only on writable backends.
 */
export interface WorkspaceBackend {
  readonly kind: BackendKind;
  readonly label: string;
  readonly readOnly: boolean;

  listApps(): Promise<AppSummary[]>;
  loadApp(slug: string): Promise<AppDocuments>;

  /** False when this backend cannot create applications just now (a server holding one application folder). */
  readonly canCreate?: boolean;
  /** `reserved` holds slugs taken in other backends, so URLs stay unique across the workspace. */
  createApp?(input: AppImport, reserved?: Iterable<string>): Promise<AppSummary>;
  /** Renames the Application object; the slug stays, so links keep working. */
  renameApp?(slug: string, name: string): Promise<AppSummary>;
  deleteApp?(slug: string): Promise<void>;

  saveDocuments?(slug: string, documents: WasmsDocument[]): Promise<void>;
  deleteDocuments?(slug: string, ids: string[]): Promise<void>;

  /** Evidence is loaded only when a view opens it, never held in the store. */
  listEvidence(slug: string): Promise<string[]>;
  getExchange(slug: string, hash: string): Promise<Exchange | undefined>;
  saveExchange?(slug: string, exchange: Exchange): Promise<void>;
  getWire(slug: string, wireRef: string): Promise<Record<string, unknown> | undefined>;

  openInEditor?(slug: string, path: string): Promise<void>;
  /**
   * Reports files changed by other programs (their paths, when known), and calls `onLost`
   * when the connection ends for good, such as when the server stopped.
   */
  watch?(slug: string, onChange: (paths?: string[]) => void, onLost?: (message: string) => void): () => void;
  /** Accepted analysis results (docs/analysis-rules.md). A backend without `saveSuppressions` cannot record new ones. */
  getSuppressions?(slug: string): Promise<Suppression[]>;
  saveSuppressions?(slug: string, suppressions: Suppression[]): Promise<void>;
  /** Reads the given files again, for reloading only what changed. */
  readFiles?(slug: string, paths: string[]): Promise<{ files: FileRead[]; summary?: AppSummary }>;

  /** Writes and deletes documents in one step, refusing to overwrite newer versions. Preferred over saveDocuments and deleteDocuments where present. A store records it as one changeset with the message. */
  saveChanges?(slug: string, change: SaveChange, message?: string): Promise<void>;
  // A store records every write (M5 S2). These exist only on the store backend.
  /** A document's applied revisions, newest first. */
  history?(slug: string, id: string): Promise<RevisionInfo[]>;
  listChangesets?(slug: string, status?: ChangesetStatus): Promise<ChangesetInfo[]>;
  getChangeset?(slug: string, id: string): Promise<{ changeset: ChangesetInfo; changes: ChangeDetail[] }>;
  acceptChangeset?(slug: string, id: string, force?: boolean): Promise<ChangesetResult>;
  rejectChangeset?(slug: string, id: string): Promise<ChangesetResult>;
  decideChangeset?(slug: string, id: string, decision: Decision, force?: boolean): Promise<ChangesetResult>;
  revertChangeset?(slug: string, id: string, force?: boolean): Promise<ChangesetResult>;
}

/** Splits a list of parsed JSON files into model documents, exchanges and wire records. */
export function classifyFiles(files: Array<{ path: string; json: unknown }>): AppImport & { skipped: string[] } {
  const out: AppImport & { skipped: string[] } = { documents: [], exchanges: [], wires: [], skipped: [] };
  for (const { path, json } of files) {
    const obj = json as Record<string, unknown> | null;
    const schema = typeof obj?.$schema === "string" ? obj.$schema : "";
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) out.skipped.push(path);
    else if (/(^|\/)\.wasms\/suppressions\.json$/.test(path)) out.suppressions = parseSuppressions(obj);
    else if (schema.endsWith("/evidence/exchange.json") || (typeof obj.hash === "string" && "entry" in obj)) out.exchanges!.push(obj as unknown as Exchange);
    else if (schema.endsWith("/evidence/wire.json")) out.wires!.push(obj as { hash: string });
    else if (typeof obj.id === "string" && STORED_TYPES.has(typeOfId(obj.id)!)) out.documents.push(obj as unknown as WasmsDocument);
    else out.skipped.push(path);
  }
  return out;
}

/**
 * Splits files that hold several applications, such as an "Export all" zip, by
 * the folder each application.json is in. Files outside those folders are
 * dropped; with fewer than two applications the files are one import.
 */
export function splitApplications<T extends { path: string }>(files: T[]): T[][] {
  const roots = files.flatMap((f) => /^(|.*\/)application\.json$/.exec(f.path)?.[1] ?? []);
  if (roots.length < 2) return [files];
  const groups = new Map(roots.map((root) => [root, [] as T[]]));
  const deepestFirst = [...groups.keys()].sort((a, b) => b.length - a.length);
  for (const file of files) {
    const root = deepestFirst.find((r) => file.path.startsWith(r));
    if (root !== undefined) groups.get(root)!.push(file);
  }
  return [...groups.values()];
}

/** Counts shown in application lists. */
export function countDocuments(documents: WasmsDocument[], evidence: number): AppSummary["counts"] {
  const counts = { documents: documents.length, interactions: 0, states: 0, findings: 0, evidence };
  for (const d of documents) {
    const prefix = d.id.slice(0, d.id.indexOf("_"));
    if (prefix === "int") counts.interactions++;
    else if (prefix === "st") counts.states++;
    else if (prefix === "fnd") counts.findings++;
  }
  return counts;
}

/** A URL-safe slug from a name. */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "application"
  );
}
