// The SQLite store: one database file and a folder of evidence per workspace.
//
//   <dir>/store.sqlite          applications, documents, changesets, changes
//   <dir>/evidence/<hex>.json   exchanges, by hash (shared by every application)
//   <dir>/wire/<hex>.json       wire records, by hash
//
// Every write is a changeset. `changes` holds each document's part in one,
// so a document's history is its applied changes in revision order.
// `evidence_links` records which document (and which Observation) refers to
// which exchange; it is rewritten for each document a write touches.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile, stat } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  OBJECT_TYPES,
  canonicalJson,
  exportOrder,
  exportPathFor,
  hashEntry,
  isId,
  typeOfId,
  ulid,
  validateDocument,
  validateExchange,
  type Exchange,
  type HarEntry,
  type Suppression,
  type WasmsDocument,
  type WireRecord,
} from "@wasms/core";
import { dispositionChanges, duplicateKey, findEvidenceRefs, selectSamples, unlinkSamples, type Sample } from "./retention.js";
import { checkWriteRules, factsByPerson, factsOfChange, mergeChange, reviewOf, settleReview, takeFacts, type HeldFact } from "./rules.js";
import {
  StoreError,
  type ChangeSource,
  type AppContents,
  type AppPurge,
  type ApplyOptions,
  type ApplyResult,
  type Change,
  type ChangeInput,
  type ChangeMeta,
  type Changeset,
  type ChangesetStatus,
  type Conflict,
  type DecideResult,
  type Decisions,
  type DocumentInput,
  type EvidenceLink,
  type ObservationRetention,
  type PurgeOptions,
  type PurgeReport,
  type Revision,
  type Store,
  type StoredApp,
  type StoredDocument,
  type Verdict,
} from "./types.js";

const SCHEMA_VERSION = 4;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const STORED_TYPES = new Set(OBJECT_TYPES.filter((t) => t.exportPath).map((t) => t.type));

const DDL = `
CREATE TABLE applications (
  slug TEXT PRIMARY KEY,
  application_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE changesets (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL REFERENCES applications(slug) ON DELETE CASCADE,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  actor TEXT,
  tool TEXT,
  message TEXT,
  status TEXT NOT NULL,
  revert_of TEXT,
  reverted_by TEXT,
  put_count INTEGER NOT NULL,
  delete_count INTEGER NOT NULL
);
CREATE INDEX changesets_app ON changesets(app, status);
CREATE TABLE changes (
  changeset TEXT NOT NULL REFERENCES changesets(id) ON DELETE CASCADE,
  app TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  revision INTEGER,
  base_revision INTEGER NOT NULL,
  body TEXT,
  path TEXT,
  PRIMARY KEY (changeset, doc_id)
);
CREATE INDEX changes_doc ON changes(app, doc_id, revision);
-- A deleted document keeps its row (body NULL) so its revisions keep counting.
CREATE TABLE documents (
  app TEXT NOT NULL REFERENCES applications(slug) ON DELETE CASCADE,
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT,
  path TEXT NOT NULL,
  PRIMARY KEY (app, id)
);
CREATE TABLE exchanges (
  app TEXT NOT NULL REFERENCES applications(slug) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  method TEXT,
  url TEXT,
  status INTEGER,
  mime TEXT,
  started TEXT,
  wire TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  state TEXT,
  PRIMARY KEY (app, hash)
);
CREATE TABLE wires (
  app TEXT NOT NULL REFERENCES applications(slug) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  PRIMARY KEY (app, hash)
);
CREATE TABLE suppressions (
  app TEXT PRIMARY KEY REFERENCES applications(slug) ON DELETE CASCADE,
  body TEXT NOT NULL
);
`;

/** Schema 2: references from documents to exchanges. The pending column is '' for the current state, or a pending changeset's id. */
const DDL_LINKS = `
CREATE TABLE evidence_links (
  app TEXT NOT NULL REFERENCES applications(slug) ON DELETE CASCADE,
  pending TEXT NOT NULL DEFAULT '',
  doc_id TEXT NOT NULL,
  pointer TEXT NOT NULL,
  position INTEGER NOT NULL,
  hash TEXT NOT NULL,
  observation TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  role TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app, pending, doc_id, pointer)
);
CREATE INDEX evidence_links_hash ON evidence_links(app, hash);
`;

/** Schema 3: store-wide settings outside the model (what `.wasms/settings/` holds for a folder workspace). */
const DDL_SETTINGS = `
CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
`;

const SETTING = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The text a document is stored and exported as. */
export function documentText(doc: WasmsDocument): string {
  return `${JSON.stringify(exportOrder(doc), null, 2)}\n`;
}

const fileText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

let sqlite: Promise<typeof import("node:sqlite")> | undefined;
/** Loads node:sqlite without its one-time ExperimentalWarning (Node 22). */
function loadSqlite(): Promise<typeof import("node:sqlite")> {
  sqlite ??= (async () => {
    const emit = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const text = typeof warning === "string" ? warning : warning.message;
      if (/SQLite/.test(text)) return;
      return (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
    }) as typeof process.emitWarning;
    try {
      return await import("node:sqlite");
    } finally {
      process.emitWarning = emit;
    }
  })();
  return sqlite;
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** The document of a DocumentInput. */
function unwrap(input: DocumentInput): WasmsDocument {
  return !("id" in input) && "document" in input ? input.document : (input as WasmsDocument);
}

/** A safe relative path inside an application folder. */
function checkPath(path: string): string {
  const p = normalize(path).replace(/\\/g, "/");
  if (isAbsolute(p) || p.startsWith("../") || p === ".." || !p.endsWith(".json")) throw new StoreError("invalid", `Invalid document path: ${path}`);
  return p;
}

interface DocumentErrors {
  id: string;
  errors: Array<{ path: string; message: string }>;
}

function rulesError(source: ChangeSource, refused: DocumentErrors[]): StoreError {
  const first = refused[0]!;
  return new StoreError(
    "invalid",
    `${refused.length} document${refused.length === 1 ? " breaks" : "s break"} the provenance write rules for source ${source} (${first.id}${first.errors[0]?.path ?? ""}: ${first.errors[0]?.message ?? ""}).`,
    refused,
  );
}

interface ChangesetRow {
  id: string;
  app: string;
  at: string;
  source: string;
  actor: string | null;
  tool: string | null;
  message: string | null;
  status: string;
  revert_of: string | null;
  reverted_by: string | null;
  put_count: number;
  delete_count: number;
}

interface ChangeRow {
  doc_id: string;
  revision: number | null;
  base_revision: number;
  body: string | null;
  path: string | null;
}

interface DocRow {
  id: string;
  type: string;
  revision: number;
  body: string | null;
  path: string;
}

/** A change ready to write: the new text (null deletes) and where it is exported. */
interface Planned {
  id: string;
  type: string;
  body: string | null;
  path: string;
  base: number;
}

interface LinkRow {
  app: string;
  pending: string;
  doc_id: string;
  pointer: string;
  position: number;
  hash: string;
  observation: string;
  kind: string;
  role: string | null;
  pinned: number;
}

interface ExchangeRow {
  hash: string;
  started: string | null;
  pinned: number;
  wire: string | null;
}

/** What a purge of one application removes, before it is written. */
interface PurgePlan {
  /** Interactions with exchanges removed from their Observations, and the revision they were planned from. */
  rewrites: Array<{ id: string; revision: number; document: WasmsDocument }>;
  result: AppPurge;
}

function toChangeset(row: ChangesetRow): Changeset {
  return {
    id: row.id,
    app: row.app,
    at: row.at,
    source: row.source as Changeset["source"],
    ...(row.actor !== null && { actor: row.actor }),
    ...(row.tool !== null && { tool: row.tool }),
    ...(row.message !== null && { message: row.message }),
    status: row.status as ChangesetStatus,
    ...(row.revert_of !== null && { revertOf: row.revert_of }),
    ...(row.reverted_by !== null && { revertedBy: row.reverted_by }),
    counts: { put: row.put_count, deleted: row.delete_count },
  };
}

export interface SqliteStoreOptions {
  /** Create the store if the folder holds none. Default true. */
  create?: boolean;
  /** Clock, for tests. */
  now?: () => Date;
}

export class SqliteStore implements Store {
  private readonly statements = new Map<string, StatementSync>();

  private constructor(
    readonly location: string,
    private readonly db: DatabaseSync,
    private readonly now: () => Date,
  ) {}

  /** Opens the store in `dir`, creating it unless `create` is false. */
  static async open(dir: string, options: SqliteStoreOptions = {}): Promise<SqliteStore> {
    const file = join(dir, "store.sqlite");
    if (!(await exists(file))) {
      if (options.create === false) throw new StoreError("not-found", `No store in ${dir} (expected store.sqlite).`);
      await mkdir(dir, { recursive: true });
      // The database is not for git: export folders are what gets committed (ADR 0002).
      if (!(await exists(join(dir, ".gitignore")))) await writeFile(join(dir, ".gitignore"), "# A WASMS store. Commit exported folders (wasms store export), not this.\n*\n");
    }
    await mkdir(join(dir, "evidence"), { recursive: true });
    await mkdir(join(dir, "wire"), { recursive: true });
    const { DatabaseSync } = await loadSqlite();
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version === 0) db.exec(`BEGIN; ${DDL} ${DDL_LINKS} ${DDL_SETTINGS} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
      else if (version > SCHEMA_VERSION) throw new StoreError("state", `The store in ${dir} was made by a newer version of WASMS (schema ${version}).`);
      const store = new SqliteStore(dir, db, options.now ?? (() => new Date()));
      if (version === 1) store.migrateFrom1();
      if (version === 1 || version === 2) store.migrateFrom2();
      if (version >= 1 && version <= 3) store.migrateFrom3();
      return store;
    } catch (err) {
      db.close();
      throw err;
    }
  }

  /** Schema 1 to 2: adds evidence_links and fills it from current documents and pending changesets. */
  private migrateFrom1(): void {
    this.transaction(() => {
      this.db.exec(DDL_LINKS);
      for (const d of this.sql("SELECT app, id, body FROM documents WHERE body IS NOT NULL").all() as Array<{ app: string; id: string; body: string }>) this.linkDocument(d.app, "", d.id, d.body);
      for (const c of this.sql("SELECT c.app, c.changeset, c.doc_id, c.body FROM changes c JOIN changesets s ON s.id = c.changeset WHERE s.status = 'pending' AND c.body IS NOT NULL").all() as Array<{
        app: string;
        changeset: string;
        doc_id: string;
        body: string;
      }>)
        this.linkDocument(c.app, c.changeset, c.doc_id, c.body);
      this.db.exec("PRAGMA user_version = 2");
    });
  }

  /** Schema 2 to 3: adds settings. */
  private migrateFrom2(): void {
    this.transaction(() => {
      this.db.exec(DDL_SETTINGS);
      this.db.exec("PRAGMA user_version = 3");
    });
  }

  /** Schema 3 to 4: adds the State name that a recording gives an exchange. */
  private migrateFrom3(): void {
    this.transaction(() => {
      this.db.exec("ALTER TABLE exchanges ADD COLUMN state TEXT");
      this.db.exec("PRAGMA user_version = 4");
    });
  }

  /** Replaces a document's evidence links with those in `body` (null: none). Inside a transaction. */
  private linkDocument(slug: string, pending: string, id: string, body: string | null): void {
    this.sql("DELETE FROM evidence_links WHERE app = ? AND pending = ? AND doc_id = ?").run(slug, pending, id);
    if (body === null) return;
    findEvidenceRefs(JSON.parse(body) as WasmsDocument).forEach((r, position) => {
      this.sql(
        "INSERT OR IGNORE INTO evidence_links (app, pending, doc_id, pointer, position, hash, observation, kind, role, pinned) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(slug, pending, id, r.pointer, position, r.hash, r.observation ?? "", r.kind, r.role ?? null, r.pinned ? 1 : 0);
    });
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private sql(text: string): StatementSync {
    let s = this.statements.get(text);
    if (!s) {
      s = this.db.prepare(text);
      this.statements.set(text, s);
    }
    return s;
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private requireApp(slug: string): { slug: string; application_id: string; created_at: string; updated_at: string } {
    const row = this.sql("SELECT * FROM applications WHERE slug = ?").get(slug) as { slug: string; application_id: string; created_at: string; updated_at: string } | undefined;
    if (!row) throw new StoreError("not-found", `No application "${slug}".`);
    return row;
  }

  private summary(row: { slug: string; application_id: string; created_at: string; updated_at: string }): StoredApp {
    const app = this.sql("SELECT body FROM documents WHERE app = ? AND id = ?").get(row.slug, row.application_id) as { body: string | null } | undefined;
    const name = app?.body ? ((JSON.parse(app.body) as { name?: string }).name ?? row.slug) : row.slug;
    const counts = { documents: 0, interactions: 0, states: 0, findings: 0, evidence: 0, pending: 0 };
    for (const r of this.sql("SELECT type, count(*) AS n FROM documents WHERE app = ? AND body IS NOT NULL GROUP BY type").all(row.slug) as Array<{ type: string; n: number }>) {
      counts.documents += r.n;
      if (r.type === "interaction") counts.interactions = r.n;
      else if (r.type === "state") counts.states = r.n;
      else if (r.type === "finding") counts.findings = r.n;
    }
    counts.evidence = (this.sql("SELECT count(*) AS n FROM exchanges WHERE app = ?").get(row.slug) as { n: number }).n;
    counts.pending = (this.sql("SELECT count(*) AS n FROM changesets WHERE app = ? AND status = 'pending'").get(row.slug) as { n: number }).n;
    return { slug: row.slug, applicationId: row.application_id, name, createdAt: row.created_at, updatedAt: row.updated_at, counts };
  }

  async listApps(): Promise<StoredApp[]> {
    const rows = this.sql("SELECT * FROM applications ORDER BY slug").all() as Array<{ slug: string; application_id: string; created_at: string; updated_at: string }>;
    return rows.map((r) => this.summary(r));
  }

  async getApp(slug: string): Promise<StoredApp | undefined> {
    const row = this.sql("SELECT * FROM applications WHERE slug = ?").get(slug) as { slug: string; application_id: string; created_at: string; updated_at: string } | undefined;
    return row && this.summary(row);
  }

  async createApp(slug: string, contents: AppContents, meta: ChangeMeta): Promise<{ app: StoredApp; changeset: Changeset }> {
    if (!SLUG.test(slug)) throw new StoreError("invalid", `Invalid application slug "${slug}".`);
    if (await this.getApp(slug)) throw new StoreError("exists", `An application "${slug}" already exists.`);
    const apps = contents.documents.map(unwrap).filter((d) => typeOfId(String((d as { id?: unknown }).id)) === "application");
    if (apps.length !== 1) throw new StoreError("invalid", `An application needs exactly one Application document (found ${apps.length}).`);
    const applicationId = apps[0]!.id;
    const exchanges = await Promise.all((contents.exchanges ?? []).map((e) => this.checkExchange(e)));
    const wires = (contents.wires ?? []).map((w) => this.checkWire(w));
    const at = this.now().toISOString();
    // Files first: content-addressed, so a failed transaction leaves only unreferenced files.
    for (const e of exchanges) await this.writeExchange(e);
    for (const w of wires) await this.writeEvidence("wire", w.hash, w);
    const changeset = this.transaction(() => {
      this.sql("INSERT INTO applications (slug, application_id, created_at, updated_at) VALUES (?, ?, ?, ?)").run(slug, applicationId, at, at);
      const planned = this.plan(slug, applicationId, contents.documents, [], meta.source);
      const cs = this.record(slug, planned, meta, at, "applied");
      for (const e of exchanges) this.linkExchange(slug, e);
      for (const w of wires) this.sql("INSERT OR IGNORE INTO wires (app, hash) VALUES (?, ?)").run(slug, w.hash);
      if (contents.suppressions?.length) this.sql("INSERT INTO suppressions (app, body) VALUES (?, ?)").run(slug, JSON.stringify(contents.suppressions));
      return cs;
    });
    return { app: (await this.getApp(slug))!, changeset: changeset! };
  }

  async deleteApp(slug: string): Promise<void> {
    this.requireApp(slug);
    this.transaction(() => {
      this.sql("DELETE FROM changes WHERE app = ?").run(slug);
      this.sql("DELETE FROM applications WHERE slug = ?").run(slug);
    });
  }

  async listDocuments(slug: string): Promise<StoredDocument[]> {
    this.requireApp(slug);
    const rows = this.sql("SELECT id, type, revision, body, path FROM documents WHERE app = ? AND body IS NOT NULL ORDER BY path, id").all(slug) as unknown as DocRow[];
    return rows.map((r) => ({ document: JSON.parse(r.body!) as WasmsDocument, revision: r.revision, path: r.path }));
  }

  async getDocument(slug: string, id: string): Promise<StoredDocument | undefined> {
    this.requireApp(slug);
    const r = this.sql("SELECT id, type, revision, body, path FROM documents WHERE app = ? AND id = ?").get(slug, id) as DocRow | undefined;
    return r?.body ? { document: JSON.parse(r.body) as WasmsDocument, revision: r.revision, path: r.path } : undefined;
  }

  async apply(slug: string, change: ChangeInput, meta: ChangeMeta, options: ApplyOptions = {}): Promise<ApplyResult> {
    const app = this.requireApp(slug);
    const at = this.now().toISOString();
    return this.transaction(() => {
      const planned = this.plan(slug, app.application_id, change.put ?? [], change.delete ?? [], meta.source, options.expected);
      const held = meta.source === "llm" ? this.review(slug, app.application_id, planned, !!options.pending) : [];
      const given = (change.put?.length ?? 0) + (change.delete?.length ?? 0);
      const changeset = options.dryRun ? undefined : this.record(slug, planned, meta, at, options.pending || held.length ? "pending" : "applied");
      return { ...(changeset && { changeset }), unchanged: given - planned.length, ...(held.length && { held }) };
    });
  }

  /** Refuses a write over documents that changed since the writer saw them. Inside a transaction. */
  private checkExpected(slug: string, planned: Array<{ id: string }>, expected: NonNullable<ApplyOptions["expected"]>): void {
    const stale = planned
      .filter((p) => Object.hasOwn(expected, p.id))
      .filter((p) => {
        const row = this.sql("SELECT body FROM documents WHERE app = ? AND id = ?").get(slug, p.id) as { body: string | null } | undefined;
        const now = row?.body ? canonicalJson(JSON.parse(row.body) as WasmsDocument) : null;
        const seen = expected[p.id];
        return now !== (seen ? canonicalJson(seen) : null);
      })
      .map((p) => p.id);
    if (stale.length) throw new StoreError("conflict", `${stale.length === 1 ? "A document has" : `${stale.length} documents have`} changed since you read ${stale.length === 1 ? "it" : "them"}: ${stale.join(", ")}.`, stale);
  }

  /** The facts of a language-model write that wait for a person. Refuses to mix them with others unless all of it is to wait. */
  private review(slug: string, applicationId: string, planned: Planned[], pending: boolean): HeldFact[] {
    const held: HeldFact[] = [];
    const free: string[] = [];
    for (const p of planned) {
      const row = this.sql("SELECT body FROM documents WHERE app = ? AND id = ?").get(slug, p.id) as { body: string | null } | undefined;
      if (!row?.body) {
        free.push(p.id);
        continue;
      }
      let edited: Set<string> | undefined;
      const result = reviewOf(JSON.parse(row.body) as WasmsDocument, p.body === null ? undefined : (JSON.parse(p.body) as WasmsDocument), (id) => (edited ??= this.editedByPerson(slug, applicationId, p.id)).has(id));
      held.push(...result.held);
      free.push(...result.free);
    }
    if (held.length && free.length && !pending)
      throw new StoreError("review", "This write changes facts that need a person's agreement together with facts that do not. Write them separately, or send all of it to review.", { held, free });
    return held;
  }

  /** For writes that cannot wait in the queue (reverts, purges): a language model may not make one that changes facts needing review. */
  private refuseHeld(slug: string, applicationId: string, planned: Planned[], meta: ChangeMeta): void {
    const held = meta.source === "llm" ? this.review(slug, applicationId, planned, true) : [];
    if (held.length) throw new StoreError("review", "This changes facts that need a person's agreement, so a person has to do it.", { held, free: [] });
  }

  /**
   * Facts of a document that a person added, changed or agreed to change, from its history.
   * The changeset that created the application does not count.
   */
  private editedByPerson(slug: string, applicationId: string, id: string): Set<string> {
    const created = (this.sql("SELECT changeset FROM changes WHERE app = ? AND doc_id = ? AND revision = 1").get(slug, applicationId) as { changeset: string } | undefined)?.changeset;
    const rows = this.sql(
      "SELECT c.changeset, c.body, s.source FROM changes c JOIN changesets s ON s.id = c.changeset WHERE c.app = ? AND c.doc_id = ? AND c.revision IS NOT NULL ORDER BY c.revision",
    ).all(slug, id) as Array<{ changeset: string; body: string | null; source: ChangeSource }>;
    // Copying a model into the store wrote its first version; who does that says nothing about who wrote the model.
    return factsByPerson(rows.map((r) => ({ source: r.changeset === created ? "import" : r.source, document: r.body === null ? null : (JSON.parse(r.body) as WasmsDocument) })));
  }

  /**
   * Validates the input and works out what actually changes. Throws StoreError("invalid") with every problem.
   * With a source, the provenance write rules (rules.ts) apply too. With `expected`, stale documents
   * are reported before those rules, which a write made from an old version can break by accident.
   */
  private plan(slug: string, applicationId: string, put: DocumentInput[], del: string[], source?: ChangeSource, expected?: ApplyOptions["expected"]): Planned[] {
    const invalid: DocumentErrors[] = [];
    const refused: DocumentErrors[] = [];
    const seen = new Set<string>();
    const planned: Planned[] = [];
    const current = (id: string) => this.sql("SELECT id, type, revision, body, path FROM documents WHERE app = ? AND id = ?").get(slug, id) as DocRow | undefined;
    for (const input of put) {
      let doc = unwrap(input);
      const requested = !("id" in input) && "document" in input ? input.path : undefined;
      const id = (doc as { id?: unknown })?.id;
      const type = typeof id === "string" ? typeOfId(id) : undefined;
      if (typeof id !== "string" || !isId(id) || !type || !STORED_TYPES.has(type)) {
        invalid.push({ id: String(id), errors: [{ path: "/id", message: "is not the id of a stored document" }] });
        continue;
      }
      if (seen.has(id)) {
        invalid.push({ id, errors: [{ path: "/id", message: "appears twice in one change" }] });
        continue;
      }
      seen.add(id);
      if (type === "application" && id !== applicationId) {
        invalid.push({ id, errors: [{ path: "/id", message: `is a second Application (this application is ${applicationId})` }] });
        continue;
      }
      const { errors } = validateDocument(doc);
      if (errors.length) {
        invalid.push({ id, errors: errors.map((e) => ({ path: e.path, message: e.message })) });
        continue;
      }
      let path: string;
      try {
        path = requested ? checkPath(requested) : (current(id)?.path ?? exportPathFor(id));
      } catch (err) {
        invalid.push({ id, errors: [{ path: "", message: (err as Error).message }] });
        continue;
      }
      const row = current(id);
      const before = row?.body ? (JSON.parse(row.body) as WasmsDocument) : undefined;
      if (source) doc = settleReview(source, before, doc);
      const body = documentText(doc);
      if (row?.body === body && row.path === path) continue;
      const violations = source ? checkWriteRules(source, before, doc) : [];
      if (violations.length) {
        refused.push({ id, errors: violations.map((v) => ({ path: v.path, message: v.id === id ? v.message : `${v.id}: ${v.message}` })) });
        continue;
      }
      planned.push({ id, type, body, path, base: row?.revision ?? 0 });
    }
    for (const id of del) {
      if (seen.has(id)) {
        invalid.push({ id, errors: [{ path: "/id", message: "is both written and deleted in one change" }] });
        continue;
      }
      seen.add(id);
      if (id === applicationId) {
        invalid.push({ id, errors: [{ path: "/id", message: "is the Application, which cannot be deleted" }] });
        continue;
      }
      const row = current(id);
      if (!row?.body) continue; // already gone
      planned.push({ id, type: row.type, body: null, path: row.path, base: row.revision });
    }
    if (expected && !invalid.length) this.checkExpected(slug, [...planned, ...refused], expected);
    if (refused.length && !invalid.length) throw rulesError(source!, refused);
    if (invalid.length) {
      invalid.push(...refused);
      const first = invalid[0]!;
      throw new StoreError(
        "invalid",
        `${invalid.length} document${invalid.length === 1 ? " does" : "s do"} not match the schema (${first.id}${first.errors[0]?.path ?? ""}: ${first.errors[0]?.message ?? ""}).`,
        invalid,
      );
    }
    return planned;
  }

  /** Records a changeset and, if it is applied, makes it the current state. Inside a transaction. */
  private record(slug: string, planned: Planned[], meta: ChangeMeta, at: string, status: ChangesetStatus, revertOf?: string): Changeset | undefined {
    if (!planned.length) return undefined;
    const id = `chg_${ulid(this.now().getTime())}`;
    this.sql(
      "INSERT INTO changesets (id, app, at, source, actor, tool, message, status, revert_of, put_count, delete_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)",
    ).run(id, slug, at, meta.source, meta.actor ?? null, meta.tool ?? null, meta.message ?? null, status, revertOf ?? null);
    this.fill(slug, id, planned, at, status);
    return toChangeset(this.sql("SELECT * FROM changesets WHERE id = ?").get(id) as unknown as ChangesetRow);
  }

  /** Gives a changeset its changes and its status. Inside a transaction. */
  private fill(slug: string, id: string, planned: Planned[], at: string, status: ChangesetStatus): void {
    const puts = planned.filter((p) => p.body !== null).length;
    this.sql("UPDATE changesets SET status = ?, put_count = ?, delete_count = ? WHERE id = ?").run(status, puts, planned.length - puts, id);
    for (const p of planned) {
      this.sql("INSERT INTO changes (changeset, app, doc_id, revision, base_revision, body, path) VALUES (?, ?, ?, NULL, ?, ?, ?)").run(id, slug, p.id, p.base, p.body, p.path);
      // A pending changeset's references hold their exchanges until it is accepted or rejected.
      if (status === "pending") this.linkDocument(slug, id, p.id, p.body);
    }
    if (status === "applied") this.makeCurrent(slug, id, planned, at);
  }

  /** Writes planned changes as the next revision of each document. Inside a transaction. */
  private makeCurrent(slug: string, changeset: string, planned: Planned[], at: string): void {
    for (const p of planned) {
      const row = this.sql("SELECT revision FROM documents WHERE app = ? AND id = ?").get(slug, p.id) as { revision: number } | undefined;
      const revision = (row?.revision ?? 0) + 1;
      this.sql(
        "INSERT INTO documents (app, id, type, revision, body, path) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (app, id) DO UPDATE SET revision = excluded.revision, body = excluded.body, path = excluded.path",
      ).run(slug, p.id, p.type, revision, p.body, p.path);
      this.sql("UPDATE changes SET revision = ? WHERE changeset = ? AND doc_id = ?").run(revision, changeset, p.id);
      this.linkDocument(slug, "", p.id, p.body);
    }
    this.sql("UPDATE applications SET updated_at = ? WHERE slug = ?").run(at, slug);
  }

  async listChangesets(slug: string, filter: { status?: ChangesetStatus; limit?: number } = {}): Promise<Changeset[]> {
    this.requireApp(slug);
    const limit = filter.limit ?? -1;
    const rows = filter.status
      ? this.sql("SELECT * FROM changesets WHERE app = ? AND status = ? ORDER BY rowid DESC LIMIT ?").all(slug, filter.status, limit)
      : this.sql("SELECT * FROM changesets WHERE app = ? ORDER BY rowid DESC LIMIT ?").all(slug, limit);
    return (rows as unknown as ChangesetRow[]).map(toChangeset);
  }

  private changesetRow(id: string): ChangesetRow {
    const row = this.sql("SELECT * FROM changesets WHERE id = ?").get(id) as ChangesetRow | undefined;
    if (!row) throw new StoreError("not-found", `No changeset "${id}".`);
    return row;
  }

  private changeRows(id: string): ChangeRow[] {
    return this.sql("SELECT doc_id, revision, base_revision, body, path FROM changes WHERE changeset = ? ORDER BY doc_id").all(id) as unknown as ChangeRow[];
  }

  async getChangeset(id: string): Promise<{ changeset: Changeset; changes: Change[] } | undefined> {
    const row = this.sql("SELECT * FROM changesets WHERE id = ?").get(id) as ChangesetRow | undefined;
    if (!row) return undefined;
    const changes = this.changeRows(id).map((c) => ({
      id: c.doc_id,
      ...(c.revision !== null && { revision: c.revision }),
      baseRevision: c.base_revision,
      ...(c.body !== null && { document: JSON.parse(c.body) as WasmsDocument }),
      ...(c.path !== null && { path: c.path }),
    }));
    return { changeset: toChangeset(row), changes };
  }

  private currentRevision(slug: string, id: string): number {
    return (this.sql("SELECT revision FROM documents WHERE app = ? AND id = ?").get(slug, id) as { revision: number } | undefined)?.revision ?? 0;
  }

  async acceptChangeset(id: string, options: { force?: boolean } = {}): Promise<{ changeset?: Changeset; conflicts: Conflict[] }> {
    return this.decide(id, () => "accept", options);
  }

  async rejectChangeset(id: string): Promise<Changeset> {
    return this.decide(id, () => "reject").rejected!;
  }

  async decideChangeset(id: string, decisions: Decisions, meta: ChangeMeta, options: { edits?: WasmsDocument[]; force?: boolean } = {}): Promise<DecideResult> {
    return this.decide(id, (doc) => (Object.hasOwn(decisions, doc) ? decisions[doc] : undefined), { ...options, meta, named: Object.keys(decisions) });
  }

  /** Splits a pending changeset into what a person accepts, what they reject and what waits. */
  private decide(
    id: string,
    verdictOn: (doc: string) => Verdict | Record<string, Verdict> | undefined,
    { force, edits = [], meta, named = [] }: { force?: boolean; edits?: WasmsDocument[]; meta?: ChangeMeta; named?: string[] } = {},
  ): DecideResult {
    const at = this.now().toISOString();
    return this.transaction(() => {
      const row = this.changesetRow(id);
      if (row.status !== "pending") throw new StoreError("state", `Changeset ${id} is ${row.status}, not pending.`);
      const rows = this.changeRows(id);
      const invalid = (doc: string, message: string) => new StoreError("invalid", `${doc}: ${message}`, [{ id: doc, errors: [{ path: "", message }] }]);
      for (const doc of [...named, ...edits.map((e) => e.id)]) if (!rows.some((c) => c.doc_id === doc)) throw invalid(doc, `is not in changeset ${id}`);

      const parse = (body: string | null | undefined) => (body ? (JSON.parse(body) as WasmsDocument) : null);
      const parts: Record<"accept" | "reject" | "wait", Planned[]> = { accept: [], reject: [], wait: [] };
      const proposals = new Map<string, WasmsDocument | null>();
      const conflicts: Conflict[] = [];
      for (const c of rows) {
        const verdict = verdictOn(c.doc_id);
        const proposed = parse(c.body);
        const current = this.sql("SELECT revision, body FROM documents WHERE app = ? AND id = ?").get(row.app, c.doc_id) as { revision: number; body: string | null } | undefined;
        const base = parse((this.sql("SELECT body FROM changes WHERE app = ? AND doc_id = ? AND revision = ?").get(row.app, c.doc_id, c.base_revision) as { body: string | null } | undefined)?.body);
        const facts = factsOfChange(base, proposed);
        if (typeof verdict === "object") for (const fact of Object.keys(verdict)) if (!facts.has(fact)) throw invalid(c.doc_id, `changeset ${id} does not change ${fact} in it`);
        const chosen = { accept: new Set<string>(), reject: new Set<string>(), wait: new Set<string>() };
        for (const fact of facts) chosen[(typeof verdict === "object" ? verdict[fact] : verdict) ?? "wait"].add(fact);
        const isNew = !base && !!proposed;
        if (isNew && !chosen.accept.has(c.doc_id) && chosen.accept.size) throw invalid(c.doc_id, "is new, so its Observations cannot be accepted without it");
        if (isNew && chosen.reject.has(c.doc_id) && chosen.wait.size) throw invalid(c.doc_id, "is new, so its Observations cannot wait once it is rejected");

        const part = (body: WasmsDocument | null, from = c.base_revision): Planned => ({ id: c.doc_id, type: typeOfId(c.doc_id)!, body: body && documentText(body), path: c.path!, base: from });
        const revision = current?.revision ?? 0;
        let accepted: WasmsDocument | null = null;
        if (chosen.accept.size) {
          const mine = takeFacts(base, proposed, chosen.accept);
          // Changed since, but not in the same facts: both changes are kept, forced or not.
          const merged = revision === c.base_revision ? mine : mergeChange(base, mine, parse(current?.body));
          if (merged === undefined) conflicts.push({ id: c.doc_id, expected: c.base_revision, current: revision });
          accepted = merged !== undefined ? merged : mine && takeFacts(parse(current?.body), mine, chosen.accept);
          parts.accept.push(part(accepted, revision));
          proposals.set(c.doc_id, proposed);
        }
        // The rest of a new document is a change to what was accepted of it. Any other rest stays a change to what its author saw.
        const [under, from] = isNew && accepted ? [accepted, revision + 1] : [base, c.base_revision];
        // While a new Interaction waits, what was rejected of it is recorded with it.
        if (isNew && !accepted && chosen.reject.size) chosen.reject.add(c.doc_id);
        for (const fate of ["reject", "wait"] as const) if (chosen[fate].size) parts[fate].push(part(takeFacts(under, proposed, chosen[fate]), from));
      }
      const blocked = edits.find((e) => !proposals.get(e.id));
      if (blocked) throw invalid(blocked.id, "was edited but not accepted");
      if (conflicts.length && !force) return { conflicts };

      // The id stays with what waits, then with what was accepted, so that its author can follow it.
      const keeps = (["wait", "accept", "reject"] as const).find((fate) => parts[fate].length)!;
      const author: ChangeMeta = { source: row.source as ChangeSource, ...(row.actor && { actor: row.actor }), ...(row.tool && { tool: row.tool }), ...(row.message && { message: row.message }) };
      const settle = (fate: keyof typeof parts, status: ChangesetStatus): Changeset | undefined => {
        if (!parts[fate].length) return undefined;
        if (keeps !== fate) return this.record(row.app, parts[fate], author, at, status);
        this.sql("DELETE FROM evidence_links WHERE app = ? AND pending = ?").run(row.app, id);
        this.sql("DELETE FROM changes WHERE changeset = ?").run(id);
        this.fill(row.app, id, parts[fate], at, status);
        return toChangeset(this.changesetRow(id));
      };
      const waiting = settle("wait", "pending");
      const rejected = settle("reject", "rejected");
      const changeset = settle("accept", "applied");
      const edited = edits.length ? this.applyEdits(row, edits, proposals, meta!, at) : undefined;
      return { ...(changeset && { changeset }), ...(edited && { edited }), ...(rejected && { rejected }), ...(waiting && { waiting }), conflicts };
    });
  }

  /** What a person changed in documents that were just accepted, on top of them. Inside a transaction. */
  private applyEdits(row: ChangesetRow, edits: WasmsDocument[], proposals: Map<string, WasmsDocument | null>, meta: ChangeMeta, at: string): Changeset | undefined {
    const put = edits.map((edit) => {
      const { body } = this.sql("SELECT body FROM documents WHERE app = ? AND id = ?").get(row.app, edit.id) as { body: string };
      const merged = mergeChange(proposals.get(edit.id)!, edit, JSON.parse(body) as WasmsDocument);
      if (!merged) throw new StoreError("conflict", `The edit of ${edit.id} changes a part of it that was not accepted, or that somebody else changed since.`, [edit.id]);
      return merged;
    });
    const planned = this.plan(row.app, this.requireApp(row.app).application_id, put, [], meta.source);
    return this.record(row.app, planned, { ...meta, message: meta.message ?? `Edited while accepting${row.message ? `: ${row.message}` : ""}` }, at, "applied");
  }

  async revertChangeset(id: string, meta: ChangeMeta, options: { force?: boolean } = {}): Promise<{ changeset?: Changeset; conflicts: Conflict[] }> {
    const at = this.now().toISOString();
    return this.transaction(() => {
      const row = this.changesetRow(id);
      if (row.status !== "applied") throw new StoreError("state", `Changeset ${id} is ${row.status}; only an applied changeset can be reverted.`);
      const rows = this.changeRows(id);
      const conflicts = rows.map((c) => ({ id: c.doc_id, expected: c.revision!, current: this.currentRevision(row.app, c.doc_id) })).filter((c) => c.expected !== c.current);
      if (conflicts.length && !options.force) return { conflicts };
      const applicationId = this.requireApp(row.app).application_id;
      const refused: DocumentErrors[] = [];
      const planned: Planned[] = [];
      for (const c of rows) {
        // What the document was before this changeset: its latest applied change below this revision.
        const before = this.sql("SELECT body, path FROM changes WHERE app = ? AND doc_id = ? AND revision < ? ORDER BY revision DESC LIMIT 1").get(row.app, c.doc_id, c.revision!) as
          | { body: string | null; path: string | null }
          | undefined;
        const current = this.sql("SELECT body, path FROM documents WHERE app = ? AND id = ?").get(row.app, c.doc_id) as { body: string | null; path: string };
        const body = before?.body ?? null;
        if (body === current.body) continue;
        if (body === null && c.doc_id === applicationId)
          throw new StoreError("invalid", `Changeset ${id} created the application, so it cannot be reverted. Delete the application instead.`);
        if (body !== null) {
          const violations = checkWriteRules(meta.source, current.body === null ? undefined : (JSON.parse(current.body) as WasmsDocument), JSON.parse(body) as WasmsDocument);
          if (violations.length) refused.push({ id: c.doc_id, errors: violations.map((v) => ({ path: v.path, message: v.message })) });
        }
        planned.push({ id: c.doc_id, type: typeOfId(c.doc_id)!, body, path: before?.path ?? current.path, base: this.currentRevision(row.app, c.doc_id) });
      }
      if (refused.length) throw rulesError(meta.source, refused);
      this.refuseHeld(row.app, applicationId, planned, meta);
      const changeset = this.record(row.app, planned, { ...meta, message: meta.message ?? `Revert ${id}` }, at, "applied", id);
      this.sql("UPDATE changesets SET status = 'reverted', reverted_by = ? WHERE id = ?").run(changeset?.id ?? null, id);
      return { ...(changeset && { changeset }), conflicts };
    });
  }

  async history(slug: string, id: string): Promise<Revision[]> {
    this.requireApp(slug);
    const rows = this.sql(
      `SELECT c.doc_id, c.revision, c.body, s.id AS changeset, s.at, s.source, s.actor, s.tool, s.message, s.status, s.revert_of, s.reverted_by
       FROM changes c JOIN changesets s ON s.id = c.changeset
       WHERE c.app = ? AND c.doc_id = ? AND c.revision IS NOT NULL ORDER BY c.revision DESC`,
    ).all(slug, id) as Array<{
      doc_id: string;
      revision: number;
      body: string | null;
      changeset: string;
      at: string;
      source: string;
      actor: string | null;
      tool: string | null;
      message: string | null;
      status: string;
      revert_of: string | null;
      reverted_by: string | null;
    }>;
    return rows.map((r) => ({
      id: r.doc_id,
      revision: r.revision,
      changeset: r.changeset,
      at: r.at,
      source: r.source as Revision["source"],
      ...(r.actor !== null && { actor: r.actor }),
      ...(r.tool !== null && { tool: r.tool }),
      ...(r.message !== null && { message: r.message }),
      status: r.status as ChangesetStatus,
      ...(r.reverted_by !== null && { revertedBy: r.reverted_by }),
      ...(r.revert_of !== null && { revertOf: r.revert_of }),
      ...(r.body !== null && { document: JSON.parse(r.body) as WasmsDocument }),
    }));
  }

  async documentAt(slug: string, id: string, revision: number): Promise<WasmsDocument | null | undefined> {
    this.requireApp(slug);
    if (revision === 0) return null;
    const row = this.sql("SELECT body FROM changes WHERE app = ? AND doc_id = ? AND revision = ?").get(slug, id, revision) as { body: string | null } | undefined;
    if (!row) return undefined;
    return row.body === null ? null : (JSON.parse(row.body) as WasmsDocument);
  }

  // Evidence ------------------------------------------------------------------

  private async checkExchange(value: unknown): Promise<Exchange> {
    const { errors } = validateExchange(value);
    if (errors.length) throw new StoreError("invalid", `The exchange does not match the schema (${errors[0]!.path}: ${errors[0]!.message}).`, errors);
    const exchange = value as Exchange;
    if (!HASH.test(exchange.hash) || (await hashEntry(exchange.entry)) !== exchange.hash) throw new StoreError("invalid", `The exchange's hash does not match its entry (${exchange.hash}).`);
    return exchange;
  }

  private checkWire(value: WireRecord): WireRecord {
    if (!value || typeof value !== "object" || typeof value.hash !== "string" || !HASH.test(value.hash)) throw new StoreError("invalid", "A wire record needs a sha256 hash.");
    return value;
  }

  private async writeEvidence(folder: "evidence" | "wire", hash: string, value: unknown): Promise<void> {
    const file = join(this.location, folder, `${hash.slice(7)}.json`);
    if (await exists(file)) return; // content-addressed: the same hash is the same record
    await writeAtomic(file, fileText(value));
  }

  /** Applications share the file, so the name of a State, which is one application's, is only in the database. */
  private async writeExchange({ state: _state, ...exchange }: Exchange): Promise<void> {
    await this.writeEvidence("evidence", exchange.hash, exchange);
  }

  private linkExchange(slug: string, e: Exchange): void {
    // Putting an exchange again with pinned, wireRef or state set records them; nothing takes them away here.
    this.sql(
      "INSERT INTO exchanges (app, hash, method, url, status, mime, started, wire, pinned, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, hash) DO UPDATE SET pinned = max(pinned, excluded.pinned), wire = coalesce(excluded.wire, wire), state = coalesce(excluded.state, state)",
    ).run(
      slug,
      e.hash,
      e.entry.request.method ?? null,
      e.entry.request.url ?? null,
      (e.entry.response as { status?: number } | undefined)?.status ?? null,
      (e.entry.response as { content?: { mimeType?: string } } | undefined)?.content?.mimeType ?? null,
      e.entry.startedDateTime ?? null,
      e.wireRef ?? null,
      e.pinned ? 1 : 0,
      e.state ?? null,
    );
  }

  async putExchange(slug: string, exchange: Exchange): Promise<void> {
    this.requireApp(slug);
    const e = await this.checkExchange(exchange);
    await this.writeExchange(e);
    this.linkExchange(slug, e);
  }

  async getExchange(slug: string, hash: string): Promise<Exchange | undefined> {
    this.requireApp(slug);
    const row = HASH.test(hash) ? (this.sql("SELECT pinned, wire, state FROM exchanges WHERE app = ? AND hash = ?").get(slug, hash) as { pinned: number; wire: string | null; state: string | null } | undefined) : undefined;
    if (!row) return undefined;
    const exchange = JSON.parse(await readFile(join(this.location, "evidence", `${hash.slice(7)}.json`), "utf8")) as Exchange;
    // The hash covers only the entry, and applications share the file: the pin, the wire record and the State are the application's own.
    if (row.pinned === 1) exchange.pinned = true;
    else if (exchange.pinned) delete exchange.pinned;
    if (row.wire) exchange.wireRef = row.wire;
    else delete exchange.wireRef;
    if (row.state) exchange.state = row.state;
    else delete exchange.state;
    return exchange;
  }

  async listEvidence(slug: string): Promise<string[]> {
    this.requireApp(slug);
    return (this.sql("SELECT hash FROM exchanges WHERE app = ? ORDER BY hash").all(slug) as Array<{ hash: string }>).map((r) => r.hash);
  }

  async putWire(slug: string, wire: WireRecord): Promise<void> {
    this.requireApp(slug);
    const w = this.checkWire(wire);
    await this.writeEvidence("wire", w.hash, w);
    this.sql("INSERT OR IGNORE INTO wires (app, hash) VALUES (?, ?)").run(slug, w.hash);
  }

  async getWire(slug: string, hash: string): Promise<WireRecord | undefined> {
    this.requireApp(slug);
    if (!HASH.test(hash) || !this.sql("SELECT 1 FROM wires WHERE app = ? AND hash = ?").get(slug, hash)) return undefined;
    return JSON.parse(await readFile(join(this.location, "wire", `${hash.slice(7)}.json`), "utf8")) as WireRecord;
  }

  async listWires(slug: string): Promise<string[]> {
    this.requireApp(slug);
    return (this.sql("SELECT hash FROM wires WHERE app = ? ORDER BY hash").all(slug) as Array<{ hash: string }>).map((r) => r.hash);
  }

  async listEvidenceLinks(slug: string, hash?: string): Promise<EvidenceLink[]> {
    this.requireApp(slug);
    const rows = (
      hash
        ? this.sql("SELECT * FROM evidence_links WHERE app = ? AND hash = ? ORDER BY pending, doc_id, position").all(slug, hash)
        : this.sql("SELECT * FROM evidence_links WHERE app = ? ORDER BY pending, doc_id, position").all(slug)
    ) as unknown as LinkRow[];
    return rows.map((r) => ({
      hash: r.hash,
      doc: r.doc_id,
      pointer: r.pointer,
      ...(r.observation && { observation: r.observation }),
      kind: r.kind as EvidenceLink["kind"],
      ...(r.role !== null && { role: r.role }),
      pinned: r.pinned === 1,
      ...(r.pending && { pending: r.pending }),
    }));
  }

  // Retention -------------------------------------------------------------------

  async purgeEvidence(options: PurgeOptions = {}): Promise<PurgeReport> {
    const dryRun = options.dryRun === true;
    const slugs = options.app ? [this.requireApp(options.app).slug] : (this.sql("SELECT slug FROM applications ORDER BY slug").all() as Array<{ slug: string }>).map((r) => r.slug);
    const meta: ChangeMeta = options.meta ?? { source: "cli", tool: "wasms evidence purge", message: "Apply the evidence retention policy" };
    const apps: AppPurge[] = [];
    const removed = new Set<string>(); // `${slug} ${hash}` of exchange and wire rows dropped (for a dry run's file count)
    for (const slug of slugs) {
      const plan = await this.planPurge(slug);
      if (!dryRun) {
        const changeset = this.commitPurge(slug, plan, meta);
        if (changeset) plan.result.changeset = changeset;
      }
      for (const h of [...plan.result.exchanges, ...plan.result.wires]) removed.add(`${slug} ${h}`);
      apps.push(plan.result);
    }
    const files = await this.orphanFiles(removed);
    if (!dryRun) {
      for (const h of files.evidence) await rm(join(this.location, "evidence", `${h.slice(7)}.json`), { force: true });
      for (const h of files.wire) await rm(join(this.location, "wire", `${h.slice(7)}.json`), { force: true });
    }
    return { dryRun, apps, files };
  }

  /** Works out what a purge removes from one application, without writing. */
  private async planPurge(slug: string): Promise<PurgePlan> {
    const links = this.sql("SELECT * FROM evidence_links WHERE app = ? ORDER BY doc_id, position").all(slug) as unknown as LinkRow[];
    const held = new Map((this.sql("SELECT hash, started, pinned, wire FROM exchanges WHERE app = ?").all(slug) as unknown as ExchangeRow[]).map((r) => [r.hash, r]));
    const pinned = new Set([...[...held.values()].filter((r) => r.pinned === 1).map((r) => r.hash), ...links.filter((l) => l.pinned === 1).map((l) => l.hash)]);
    const finding = new Set(links.filter((l) => typeOfId(l.doc_id) === "finding").map((l) => l.hash));
    const pending = new Set(links.filter((l) => l.pending !== "").map((l) => l.hash));
    const time = (hash: string) => {
      const t = Date.parse(held.get(hash)?.started ?? "");
      return Number.isNaN(t) ? undefined : t;
    };

    // The exchanges each Observation samples, in reference order, that the application holds.
    const groups = new Map<string, Map<string, Array<{ hash: string; order: number }>>>();
    for (const l of links) {
      if (l.pending !== "" || l.kind !== "sample" || !l.observation || !held.has(l.hash)) continue;
      if (!groups.has(l.doc_id)) groups.set(l.doc_id, new Map());
      const byObs = groups.get(l.doc_id)!;
      if (!byObs.has(l.observation)) byObs.set(l.observation, []);
      const list = byObs.get(l.observation)!;
      if (!list.some((s) => s.hash === l.hash)) list.push({ hash: l.hash, order: l.position });
    }

    const keys = new Map<string, string>();
    const keyOf = async (hash: string) => {
      if (!keys.has(hash)) {
        // An unreadable exchange counts as distinct, so it is never dropped as a duplicate.
        const exchange = await readFile(join(this.location, "evidence", `${hash.slice(7)}.json`), "utf8").then((t) => JSON.parse(t) as Exchange, () => undefined);
        keys.set(hash, exchange?.entry ? await duplicateKey(exchange as Exchange & { entry: HarEntry }) : hash);
      }
      return keys.get(hash)!;
    };

    const observations: ObservationRetention[] = [];
    const drops = new Map<string, Map<string, Set<string>>>();
    for (const [doc, byObs] of groups) {
      if (![...byObs.values()].some((s) => s.length > 1)) continue;
      const history = (this.sql("SELECT body FROM changes WHERE app = ? AND doc_id = ? AND revision IS NOT NULL ORDER BY revision").all(slug, doc) as Array<{ body: string | null }>).map((r) =>
        r.body ? (JSON.parse(r.body) as WasmsDocument) : null,
      );
      const changes = dispositionChanges(history, time);
      for (const [observation, entries] of byObs) {
        if (entries.length < 2) continue;
        const samples: Sample[] = [];
        for (const e of entries) {
          const t = time(e.hash);
          samples.push({
            hash: e.hash,
            order: e.order,
            ...(t !== undefined && { time: t }),
            // With two exchanges or fewer, both are first or latest.
            ...(entries.length > 2 && { duplicateKey: await keyOf(e.hash) }),
            protectedBy: [...(pinned.has(e.hash) ? (["pinned"] as const) : []), ...(finding.has(e.hash) ? (["finding"] as const) : []), ...(pending.has(e.hash) ? (["pending"] as const) : [])],
            dispositionChange: changes.get(observation)?.has(e.hash) ?? false,
          });
        }
        const decisions = selectSamples(samples);
        const dropped = decisions.filter((d) => !d.keep);
        observations.push({
          doc,
          observation,
          kept: decisions.filter((d) => d.keep).map((d) => ({ hash: d.hash, reasons: d.reasons })),
          dropped: dropped.map((d) => ({ hash: d.hash, duplicateOf: d.duplicateOf! })),
        });
        if (!dropped.length) continue;
        if (!drops.has(doc)) drops.set(doc, new Map());
        drops.get(doc)!.set(observation, new Set(dropped.map((d) => d.hash)));
      }
    }

    const rewrites: PurgePlan["rewrites"] = [];
    for (const [doc, byObs] of drops) {
      const row = this.sql("SELECT revision, body FROM documents WHERE app = ? AND id = ?").get(slug, doc) as { revision: number; body: string };
      rewrites.push({ id: doc, revision: row.revision, document: unlinkSamples(JSON.parse(row.body) as WasmsDocument, byObs) });
    }

    // What is still referenced once the rewrites are made: pending references, documents left alone, and the rewritten documents.
    const rewritten = new Set(rewrites.map((r) => r.id));
    const referenced = new Set(links.filter((l) => l.pending !== "" || !rewritten.has(l.doc_id)).map((l) => l.hash));
    for (const r of rewrites) for (const ref of findEvidenceRefs(r.document)) referenced.add(ref.hash);
    const exchanges = [...held.keys()].filter((h) => !referenced.has(h) && !pinned.has(h)).sort();
    const gone = new Set(exchanges);
    const keptWires = new Set([...held.values()].filter((r) => !gone.has(r.hash) && r.wire).map((r) => r.wire!));
    const wires = (this.sql("SELECT hash FROM wires WHERE app = ? ORDER BY hash").all(slug) as Array<{ hash: string }>).map((r) => r.hash).filter((h) => !keptWires.has(h));
    return { rewrites, result: { slug, observations, exchanges, wires } };
  }

  /** Writes a purge plan: the rewritten documents as one changeset, then drops exchange and wire rows. */
  private commitPurge(slug: string, plan: PurgePlan, meta: ChangeMeta): Changeset | undefined {
    const app = this.requireApp(slug);
    const at = this.now().toISOString();
    return this.transaction(() => {
      const conflicts = plan.rewrites.map((r) => ({ id: r.id, expected: r.revision, current: this.currentRevision(slug, r.id) })).filter((c) => c.expected !== c.current);
      if (conflicts.length) throw new StoreError("conflict", `Documents changed while the purge was planned (${conflicts.map((c) => c.id).join(", ")}). Run it again.`, conflicts);
      const planned = this.plan(slug, app.application_id, plan.rewrites.map((r) => r.document), [], meta.source);
      this.refuseHeld(slug, app.application_id, planned, meta);
      const changeset = this.record(slug, planned, meta, at, "applied");
      // A write since the plan (another process, or while files were read) may have pinned or referenced one of these: it stays.
      const deleted = (table: "exchanges" | "wires", unused: string, hashes: string[]) =>
        hashes.filter((h) => this.sql(`DELETE FROM ${table} WHERE app = ? AND hash = ? AND ${unused}`).run(slug, h).changes > 0);
      plan.result.exchanges = deleted("exchanges", "pinned = 0 AND NOT EXISTS (SELECT 1 FROM evidence_links l WHERE l.app = exchanges.app AND l.hash = exchanges.hash)", plan.result.exchanges);
      plan.result.wires = deleted("wires", "NOT EXISTS (SELECT 1 FROM exchanges e WHERE e.app = wires.app AND e.wire = wires.hash)", plan.result.wires);
      return changeset;
    });
  }

  /** Evidence and wire files that no application holds, leaving out the rows in `removed` (`${slug} ${hash}`). */
  private async orphanFiles(removed: Set<string>): Promise<PurgeReport["files"]> {
    const exchanges = (this.sql("SELECT app, hash, wire FROM exchanges").all() as Array<{ app: string; hash: string; wire: string | null }>).filter((r) => !removed.has(`${r.app} ${r.hash}`));
    const wires = (this.sql("SELECT app, hash FROM wires").all() as Array<{ app: string; hash: string }>).filter((r) => !removed.has(`${r.app} ${r.hash}`));
    const heldEvidence = new Set(exchanges.map((r) => r.hash));
    const heldWires = new Set([...wires.map((r) => r.hash), ...exchanges.filter((r) => r.wire).map((r) => r.wire!)]);
    const orphans = async (folder: "evidence" | "wire", held: Set<string>) =>
      (await readdir(join(this.location, folder)).catch(() => [] as string[]))
        .filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
        .map((name) => `sha256:${name.slice(0, 64)}`)
        .filter((h) => !held.has(h))
        .sort();
    return { evidence: await orphans("evidence", heldEvidence), wire: await orphans("wire", heldWires) };
  }

  // Suppressions --------------------------------------------------------------

  async getSuppressions(slug: string): Promise<Suppression[]> {
    this.requireApp(slug);
    const row = this.sql("SELECT body FROM suppressions WHERE app = ?").get(slug) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as Suppression[]) : [];
  }

  async setSuppressions(slug: string, suppressions: Suppression[]): Promise<void> {
    this.requireApp(slug);
    this.sql("INSERT INTO suppressions (app, body) VALUES (?, ?) ON CONFLICT (app) DO UPDATE SET body = excluded.body").run(slug, JSON.stringify(suppressions));
  }

  // Settings ------------------------------------------------------------------

  async getSetting(name: string): Promise<unknown> {
    if (!SETTING.test(name)) throw new StoreError("invalid", `Invalid setting name "${name}".`);
    const row = this.sql("SELECT body FROM settings WHERE name = ?").get(name) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as unknown) : undefined;
  }

  async setSetting(name: string, value: unknown): Promise<void> {
    if (!SETTING.test(name)) throw new StoreError("invalid", `Invalid setting name "${name}".`);
    if (value === undefined) this.sql("DELETE FROM settings WHERE name = ?").run(name);
    else this.sql("INSERT INTO settings (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body").run(name, JSON.stringify(value));
  }
}
