import { exportPathFor, type Exchange, type Suppression, type WasmsDocument } from "@wasms/core";
import { countDocuments, slugify, type AppDocuments, type AppImport, type AppSummary, type WorkspaceBackend } from "./types";
import { withTechnologies } from "./upgrade";

const DB_NAME = "wasms-explorer";
const DB_VERSION = 1;

interface AppRecord {
  slug: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  counts: AppSummary["counts"];
}
interface DocumentRecord {
  slug: string;
  id: string;
  path: string;
  doc: WasmsDocument;
}
interface ExchangeRecord {
  slug: string;
  hash: string;
  exchange: Exchange;
}
interface WireRecord {
  slug: string;
  hash: string;
  wire: Record<string, unknown>;
}

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
  });

function open(factory: IDBFactory): Promise<IDBDatabase> {
  const r = factory.open(DB_NAME, DB_VERSION);
  r.onupgradeneeded = () => {
    const db = r.result;
    db.createObjectStore("apps", { keyPath: "slug" });
    db.createObjectStore("documents", { keyPath: ["slug", "id"] }).createIndex("slug", "slug");
    db.createObjectStore("exchanges", { keyPath: ["slug", "hash"] }).createIndex("slug", "slug");
    db.createObjectStore("wires", { keyPath: ["slug", "hash"] }).createIndex("slug", "slug");
    db.createObjectStore("kv");
  };
  return request(r);
}

const bySlug = (slug: string) => IDBKeyRange.only(slug);

/** Copies saved before `reviewStatus` was removed from the spec still open: the field is dropped, and gone once the document is saved. */
function withoutReviewStatus(doc: WasmsDocument): WasmsDocument {
  if (!("reviewStatus" in doc)) return doc;
  const { reviewStatus: _dropped, ...rest } = doc as WasmsDocument & { reviewStatus?: unknown };
  return rest as WasmsDocument;
}

/**
 * Applications kept in this browser's IndexedDB (plan D2). Used by the hosted
 * build, where there is no server to write to.
 */
export class BrowserBackend implements WorkspaceBackend {
  readonly kind = "browser" as const;
  readonly label = "This browser";
  readonly readOnly = false;
  readonly #db: Promise<IDBDatabase>;

  constructor(factory: IDBFactory = indexedDB) {
    this.#db = open(factory);
  }

  #summary(r: AppRecord): AppSummary {
    return { slug: r.slug, name: r.name, backend: "browser", readOnly: false, counts: r.counts, createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  async listApps(): Promise<AppSummary[]> {
    const db = await this.#db;
    const apps = await request(db.transaction("apps").objectStore("apps").getAll() as IDBRequest<AppRecord[]>);
    return apps.map((r) => this.#summary(r)).sort((a, b) => a.name.localeCompare(b.name));
  }

  async #record(slug: string): Promise<AppRecord> {
    const db = await this.#db;
    const record = await request(db.transaction("apps").objectStore("apps").get(slug) as IDBRequest<AppRecord | undefined>);
    if (!record) throw new Error(`No application ${slug} in this browser`);
    return record;
  }

  async loadApp(slug: string): Promise<AppDocuments> {
    const record = await this.#record(slug);
    const db = await this.#db;
    const tx = db.transaction(["documents", "exchanges"]);
    const [docs, hashes] = await Promise.all([
      request(tx.objectStore("documents").index("slug").getAll(bySlug(slug)) as IDBRequest<DocumentRecord[]>),
      request(tx.objectStore("exchanges").index("slug").getAllKeys(bySlug(slug))),
    ]);
    const { documents, changed } = withTechnologies(docs.map((d) => withoutReviewStatus(d.doc)));
    if (changed.length) {
      // Stored at once: the new Technologies need the same ids the next time.
      record.counts = countDocuments(documents, hashes.length);
      const write = db.transaction(["apps", "documents"], "readwrite");
      write.objectStore("apps").put(record);
      for (const doc of changed) write.objectStore("documents").put({ slug, id: doc.id, path: exportPathFor(doc.id), doc } satisfies DocumentRecord);
      await done(write);
    }
    const paths = new Map(docs.map((d) => [d.id, d.path]));
    return {
      summary: this.#summary(record),
      documents: documents.map((doc) => ({ doc, source: paths.get(doc.id) ?? exportPathFor(doc.id) })),
      evidence: hashes.map((k) => (k as [string, string])[1]),
    };
  }

  async createApp(input: AppImport, reserved: Iterable<string> = []): Promise<AppSummary> {
    const application = input.documents.find((d) => d.id.startsWith("app_"));
    if (!application) throw new Error("No Application document (app_…) among the files.");
    const name = input.name ?? application.name;
    const existing = new Set([...reserved, ...(await this.listApps()).map((a) => a.slug)]);
    const base = slugify((application as { slug?: string }).slug ?? name);
    let slug = base;
    for (let n = 2; existing.has(slug); n++) slug = `${base}-${n}`;
    // A new name is written into the Application document before anything is stored.
    const documents = name === application.name ? input.documents : input.documents.map((d) => (d.id === application.id ? ({ ...d, name } as WasmsDocument) : d));
    const now = new Date().toISOString();
    const record: AppRecord = { slug, name, createdAt: now, updatedAt: now, counts: countDocuments(input.documents, input.exchanges?.length ?? 0) };
    const db = await this.#db;
    const tx = db.transaction(["apps", "documents", "exchanges", "wires"], "readwrite");
    tx.objectStore("apps").put(record);
    const store = tx.objectStore("documents");
    for (const doc of documents) store.put({ slug, id: doc.id, path: exportPathFor(doc.id), doc } satisfies DocumentRecord);
    for (const exchange of input.exchanges ?? []) tx.objectStore("exchanges").put({ slug, hash: exchange.hash, exchange } satisfies ExchangeRecord);
    for (const wire of input.wires ?? []) tx.objectStore("wires").put({ slug, hash: wire.hash, wire } satisfies WireRecord);
    await done(tx);
    return this.#summary(record);
  }

  async renameApp(slug: string, name: string): Promise<AppSummary> {
    const record = await this.#record(slug);
    const db = await this.#db;
    const tx = db.transaction(["apps", "documents"], "readwrite");
    const docs = await request(tx.objectStore("documents").index("slug").getAll(bySlug(slug)) as IDBRequest<DocumentRecord[]>);
    const app = docs.find((d) => d.id.startsWith("app_"));
    if (app) tx.objectStore("documents").put({ ...app, doc: { ...app.doc, name } });
    const next = { ...record, name, updatedAt: new Date().toISOString() };
    tx.objectStore("apps").put(next);
    await done(tx);
    return this.#summary(next);
  }

  async deleteApp(slug: string): Promise<void> {
    const db = await this.#db;
    const tx = db.transaction(["apps", "documents", "exchanges", "wires", "kv"], "readwrite");
    tx.objectStore("apps").delete(slug);
    tx.objectStore("kv").delete(`suppressions:${slug}`);
    for (const store of ["documents", "exchanges", "wires"]) {
      const s = tx.objectStore(store);
      for (const key of await request(s.index("slug").getAllKeys(bySlug(slug)))) s.delete(key);
    }
    await done(tx);
  }

  async saveDocuments(slug: string, documents: WasmsDocument[]): Promise<void> {
    await this.#change(slug, (tx) => {
      for (const doc of documents) tx.objectStore("documents").put({ slug, id: doc.id, path: exportPathFor(doc.id), doc } satisfies DocumentRecord);
    });
  }

  async deleteDocuments(slug: string, ids: string[]): Promise<void> {
    await this.#change(slug, (tx) => {
      for (const id of ids) tx.objectStore("documents").delete([slug, id]);
    });
  }

  async saveExchange(slug: string, exchange: Exchange): Promise<void> {
    await this.#change(slug, (tx) => {
      tx.objectStore("exchanges").put({ slug, hash: exchange.hash, exchange } satisfies ExchangeRecord);
    });
  }

  /** Runs a write and refreshes the application's counts and timestamp in the same transaction. */
  async #change(slug: string, write: (tx: IDBTransaction) => void): Promise<void> {
    const record = await this.#record(slug);
    const db = await this.#db;
    const tx = db.transaction(["apps", "documents", "exchanges"], "readwrite");
    write(tx);
    const docs = await request(tx.objectStore("documents").index("slug").getAll(bySlug(slug)) as IDBRequest<DocumentRecord[]>);
    const evidence = await request(tx.objectStore("exchanges").index("slug").count(bySlug(slug)));
    tx.objectStore("apps").put({
      ...record,
      // Keep the listed name in step with a saved Application document.
      name: docs.find((d) => d.id.startsWith("app_"))?.doc.name ?? record.name,
      updatedAt: new Date().toISOString(),
      counts: countDocuments(
        docs.map((d) => d.doc),
        evidence,
      ),
    } satisfies AppRecord);
    await done(tx);
  }

  async listEvidence(slug: string): Promise<string[]> {
    const db = await this.#db;
    const keys = await request(db.transaction("exchanges").objectStore("exchanges").index("slug").getAllKeys(bySlug(slug)));
    return keys.map((k) => (k as [string, string])[1]);
  }

  async getExchange(slug: string, hash: string): Promise<Exchange | undefined> {
    const db = await this.#db;
    const r = await request(db.transaction("exchanges").objectStore("exchanges").get([slug, hash]) as IDBRequest<ExchangeRecord | undefined>);
    return r?.exchange;
  }

  async getWire(slug: string, wireRef: string): Promise<Record<string, unknown> | undefined> {
    const db = await this.#db;
    const r = await request(db.transaction("wires").objectStore("wires").get([slug, wireRef]) as IDBRequest<WireRecord | undefined>);
    return r?.wire;
  }

  /** Kept in the settings store under the application's slug, so the database needs no new version. */
  async getSuppressions(slug: string): Promise<Suppression[]> {
    return (await this.getSetting<Suppression[]>(`suppressions:${slug}`)) ?? [];
  }

  saveSuppressions(slug: string, suppressions: Suppression[]): Promise<void> {
    return this.setSetting(`suppressions:${slug}`, suppressions);
  }

  /** Small settings (layouts, preferences) kept beside the applications (plan D8). */
  async getSetting<T>(key: string): Promise<T | undefined> {
    const db = await this.#db;
    return request(db.transaction("kv").objectStore("kv").get(key) as IDBRequest<T | undefined>);
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    const db = await this.#db;
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    await done(tx);
  }
}
