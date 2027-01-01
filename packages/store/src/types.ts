// The store interface (notes/m5-plan.md). The SQLite store implements it; a
// Postgres store could implement it later and run the same tests. Methods are
// async for that reason, although SQLite answers synchronously.
import type { Exchange, Suppression, WasmsDocument, WireRecord } from "@wasms/core";
import type { HeldFact } from "./rules.js";

/** Who or what made a change. */
export type ChangeSource = "manual" | "explorer" | "cli" | "import" | "llm" | "scan";

/**
 * `applied`: its documents are the current state (or were, until later changes).
 * `pending`: waiting in the review queue; nothing in it is current yet.
 * `rejected`: refused from the queue. `reverted`: undone by a later changeset.
 */
export type ChangesetStatus = "applied" | "pending" | "rejected" | "reverted";

export interface ChangeMeta {
  source: ChangeSource;
  /** A person, a model or a tool run, as the caller names it. */
  actor?: string;
  /** The program that made the change, such as `wasms import har`. */
  tool?: string;
  message?: string;
}

export interface Changeset extends ChangeMeta {
  id: string;
  app: string;
  /** ISO 8601 time the changeset was recorded. */
  at: string;
  status: ChangesetStatus;
  /** The changeset this one undid (set on a revert). */
  revertOf?: string;
  /** The changeset that undid this one. */
  revertedBy?: string;
  /** Documents written and deleted. */
  counts: { put: number; deleted: number };
}

/** One document's part in a changeset. */
export interface Change {
  id: string;
  /** The revision this change became; absent while its changeset is pending or rejected. */
  revision?: number;
  /** The current revision when the change was made (0: the document did not exist). */
  baseRevision: number;
  /** The document after the change; absent for a delete. */
  document?: WasmsDocument;
  /** Where the document is exported, relative to the application folder. */
  path?: string;
}

/** One version of a document, from its history. */
export interface Revision {
  id: string;
  revision: number;
  changeset: string;
  at: string;
  source: ChangeSource;
  actor?: string;
  tool?: string;
  message?: string;
  /** The changeset's status now: `applied`, or `reverted` once a later changeset undid it. */
  status: ChangesetStatus;
  /** The changeset that undid this revision's changeset. */
  revertedBy?: string;
  /** The changeset this revision's changeset undid (it was a revert). */
  revertOf?: string;
  /** Absent when this revision deleted the document. */
  document?: WasmsDocument;
}

export interface StoredDocument {
  document: WasmsDocument;
  revision: number;
  /** Where the document is exported, relative to the application folder. */
  path: string;
}

export interface StoredApp {
  slug: string;
  applicationId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  counts: { documents: number; interactions: number; states: number; findings: number; evidence: number; pending: number };
}

/** A document to write, with the path it should be exported to (default: its export path). */
export type DocumentInput = WasmsDocument | { document: WasmsDocument; path?: string };

export interface ChangeInput {
  put?: DocumentInput[];
  delete?: string[];
}

export interface ApplyOptions {
  /** Put the changeset in the review queue instead of applying it. */
  pending?: boolean;
  /**
   * The documents as the writer last saw them, by id (null: absent). When one that this write
   * changes is different now, nothing is written: StoreError "conflict" with the ids.
   */
  expected?: Readonly<Record<string, WasmsDocument | null>>;
  /** Check everything and report what would happen, without writing. */
  dryRun?: boolean;
}

/** The result of a write. Without `changeset`, nothing differed from the current state. */
export interface ApplyResult {
  changeset?: Changeset;
  /** Documents given that already matched the current state. */
  unchanged: number;
  /**
   * For a language-model write: the facts it changes or deletes that need a person's agreement
   * (ADR 0030). With any, the changeset is pending although `pending` was not asked for.
   */
  held?: HeldFact[];
}

/** Documents changed by someone else since a pending changeset was made, or since the changeset being reverted. */
export interface Conflict {
  id: string;
  expected: number;
  current: number;
}

export type Verdict = "accept" | "reject";

/**
 * What a person decides about a pending changeset, by document: about all of its change, or about
 * each fact in it (the document itself, and its Observations). What is not named goes on waiting.
 */
export type Decisions = Record<string, Verdict | Record<string, Verdict>>;

/** What became of a pending changeset. The parts that were decided differently are changesets of their own. */
export interface DecideResult {
  /** What was accepted. */
  changeset?: Changeset;
  /** What the person changed in it, as a changeset of theirs. */
  edited?: Changeset;
  rejected?: Changeset;
  /** What still waits, under the id it had. */
  waiting?: Changeset;
  /** Accepted documents that changed since. Nothing is decided unless `force`. */
  conflicts: Conflict[];
}

export interface AppContents {
  documents: DocumentInput[];
  exchanges?: Exchange[];
  wires?: WireRecord[];
  suppressions?: Suppression[];
}

/** A reference from a document to an exchange (the store's `evidence_links`). */
export interface EvidenceLink {
  hash: string;
  /** The document that refers to the exchange. */
  doc: string;
  /** JSON Pointer of the reference in the document. */
  pointer: string;
  /** The Observation the reference sits in, inside an Interaction. */
  observation?: string;
  /** `sample`: an Observation's evidence entry; `provenance`: a provenance list; `reference`: anything else. */
  kind: "sample" | "provenance" | "reference";
  role?: string;
  /** The Observation evidence entry is pinned. */
  pinned: boolean;
  /** Set when the reference is in a pending changeset, not the current state. */
  pending?: string;
}

export interface PurgeOptions {
  /** Only this application. Evidence and wire files no application holds are deleted either way. */
  app?: string;
  /** Work out and report what would be removed, and change nothing. */
  dryRun?: boolean;
  /** Recorded on the changeset that unlinks dropped exchanges (default: source cli, tool `wasms evidence purge`). */
  meta?: ChangeMeta;
}

/** Why an exchange stays in an Observation. */
export type KeepReason = "first" | "latest" | "disposition-change" | "representative" | "pinned" | "finding" | "pending";

export interface ObservationRetention {
  /** The Interaction. */
  doc: string;
  observation: string;
  kept: Array<{ hash: string; reasons: KeepReason[] }>;
  /** Exchanges removed from the Observation, each with the kept exchange it duplicates. */
  dropped: Array<{ hash: string; duplicateOf: string }>;
}

export interface AppPurge {
  slug: string;
  /** Every Observation holding more than one exchange the application has. */
  observations: ObservationRetention[];
  /** Exchanges the application no longer holds: dropped and not referenced elsewhere, or referenced by nothing. */
  exchanges: string[];
  /** Wire records the application no longer holds: no exchange it keeps refers to them. */
  wires: string[];
  /** The changeset that removed the dropped references (absent on a dry run or when nothing was dropped). */
  changeset?: Changeset;
}

export interface PurgeReport {
  dryRun: boolean;
  apps: AppPurge[];
  /** Files deleted (or, on a dry run, to be deleted) because no application holds them. Hashes. */
  files: { evidence: string[]; wire: string[] };
}

export interface Store {
  readonly location: string;
  close(): Promise<void>;

  listApps(): Promise<StoredApp[]>;
  getApp(slug: string): Promise<StoredApp | undefined>;
  /** Creates an application from its documents (which must include one Application) in one changeset. */
  createApp(slug: string, contents: AppContents, meta: ChangeMeta): Promise<{ app: StoredApp; changeset: Changeset }>;
  /** Removes the application, its history and its links to evidence. */
  deleteApp(slug: string): Promise<void>;

  listDocuments(slug: string): Promise<StoredDocument[]>;
  getDocument(slug: string, id: string): Promise<StoredDocument | undefined>;

  /**
   * Validates every document, then writes all of them or none. A language-model write (source
   * `llm`) that changes facts needing review goes to the queue; one that mixes such changes with
   * others is refused (StoreError "review"), so that the others need not wait. `pending` queues both.
   */
  apply(slug: string, change: ChangeInput, meta: ChangeMeta, options?: ApplyOptions): Promise<ApplyResult>;
  listChangesets(slug: string, filter?: { status?: ChangesetStatus; limit?: number }): Promise<Changeset[]>;
  getChangeset(id: string): Promise<{ changeset: Changeset; changes: Change[] } | undefined>;
  /**
   * Applies a pending changeset. A document that changed since keeps both changes when they are to
   * different facts; otherwise it is a conflict, refused unless `force`.
   */
  acceptChangeset(id: string, options?: { force?: boolean }): Promise<{ changeset?: Changeset; conflicts: Conflict[] }>;
  rejectChangeset(id: string): Promise<Changeset>;
  /**
   * Accepts and rejects parts of a pending changeset, all at once. Its id stays with what still waits, or
   * else with what was accepted. `edits` are accepted documents as the person wants them: the proposal is
   * recorded as it was made, and the edit after it, as the person's (`meta`).
   */
  decideChangeset(id: string, decisions: Decisions, meta: ChangeMeta, options?: { edits?: WasmsDocument[]; force?: boolean }): Promise<DecideResult>;
  /** Restores what an applied changeset replaced, as a new changeset. Refused with conflicts unless `force`. */
  revertChangeset(id: string, meta: ChangeMeta, options?: { force?: boolean }): Promise<{ changeset?: Changeset; conflicts: Conflict[] }>;
  history(slug: string, id: string): Promise<Revision[]>;
  /** A document as it was at a revision: null when that revision deleted it or the revision is 0, undefined when there is no such revision. */
  documentAt(slug: string, id: string, revision: number): Promise<WasmsDocument | null | undefined>;

  /** Stores an exchange (content-addressed) and links it to the application. */
  putExchange(slug: string, exchange: Exchange): Promise<void>;
  getExchange(slug: string, hash: string): Promise<Exchange | undefined>;
  listEvidence(slug: string): Promise<string[]>;
  putWire(slug: string, wire: WireRecord): Promise<void>;
  getWire(slug: string, hash: string): Promise<WireRecord | undefined>;
  listWires(slug: string): Promise<string[]>;
  /** References from the application's documents (current and pending) to exchanges, optionally to one exchange. */
  listEvidenceLinks(slug: string, hash?: string): Promise<EvidenceLink[]>;
  /**
   * Applies the retention policy (ADR 0006): removes duplicate exchanges from
   * Observations as one changeset, drops exchanges and wire records nothing
   * refers to, and deletes files no application holds.
   */
  purgeEvidence(options?: PurgeOptions): Promise<PurgeReport>;

  getSuppressions(slug: string): Promise<Suppression[]>;
  setSuppressions(slug: string, suppressions: Suppression[]): Promise<void>;

  /** Store-wide settings outside the model, such as explorer layouts (what `.wasms/settings/` holds for a folder workspace). */
  getSetting(name: string): Promise<unknown>;
  /** Stores a JSON value; undefined removes the setting. */
  setSetting(name: string, value: unknown): Promise<void>;
}

export class StoreError extends Error {
  constructor(
    readonly code: "not-found" | "exists" | "invalid" | "conflict" | "state" | "review",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "StoreError";
  }
}
