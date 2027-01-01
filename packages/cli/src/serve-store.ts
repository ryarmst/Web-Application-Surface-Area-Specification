// `wasms serve --store` (M5 S2): the JSON API over a store's applications, under /api/store/.
// Every write becomes a changeset with source `explorer`. Folder workspaces are served
// by serve.ts as before; a server can hold both.
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseSuppressions, typeOfId, type Exchange, type WasmsDocument, type WireRecord } from "@wasms/core";
import { SqliteStore, StoreError, exportFolder, factsOfChange, mergeChange, slugify, type Change, type ChangeMeta, type ChangesetStatus, type Store, type StoredApp } from "@wasms/store";
import { defaultActor } from "./actor.js";
import { HttpError, openEvents, readBody, readChange, readDecisions, send } from "./serve-http.js";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const CHANGESET = /^chg_[0-9A-Z]{26}$/;
const STATUSES = new Set<ChangesetStatus>(["applied", "pending", "rejected", "reverted"]);
/** How often an application with open event streams is checked for writes by other programs. */
const POLL_MS = 1000;

export interface StoreApiOptions {
  /** The store folder (holding store.sqlite). It must exist. */
  dir: string;
  /** Serve only these applications; the explorer then cannot create or delete applications. */
  apps?: string[];
  /** Recorded on every changeset; defaults to the user running the server. */
  actor?: string;
  log?: (message: string) => void;
}

export interface StoreApi {
  readonly location: string;
  /** The applications served, when limited by `apps`. */
  readonly only?: string[];
  handle(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<void>;
  getSetting(name: string): Promise<unknown>;
  setSetting(name: string, value: unknown): Promise<void>;
  /** Slugs of the applications served (for warnings about folder applications of the same name). */
  slugs(): Promise<string[]>;
  close(): Promise<void>;
}

/** The application summary the explorer lists (its AppSummary, with backend `store`). */
function toSummary(app: StoredApp, location: string) {
  return { slug: app.slug, name: app.name, backend: "store" as const, readOnly: false, counts: app.counts, createdAt: app.createdAt, updatedAt: app.updatedAt, path: location };
}

/** A store error as the HTTP status the explorer expects (422 for documents that do not match the schema, as for folders). */
function httpError(err: unknown): unknown {
  if (!(err instanceof StoreError)) return err;
  const status = { "not-found": 404, exists: 409, invalid: 422, conflict: 409, state: 409, review: 409 }[err.code];
  return new HttpError(status, err.message, err.details);
}

export async function openStoreApi(options: StoreApiOptions): Promise<StoreApi> {
  const store: Store = await SqliteStore.open(options.dir, { create: false });
  const location = store.location;
  const log = options.log ?? (() => {});
  const only = options.apps?.length ? [...new Set(options.apps)] : undefined;
  const actor = options.actor ?? defaultActor();
  const meta = (message?: string): ChangeMeta => ({ source: "explorer", tool: "wasms serve", ...(actor && { actor }), ...(message?.trim() && { message: message.trim() }) });

  if (only) {
    const held = new Set((await store.listApps()).map((a) => a.slug));
    const missing = only.filter((s) => !held.has(s));
    if (missing.length) {
      await store.close();
      throw new Error(`The store in ${location} has no application ${missing.join(", ")}.`);
    }
  }

  const served = async () => (await store.listApps()).filter((a) => !only || only.includes(a.slug));
  async function requireApp(slug: string): Promise<StoredApp> {
    if (!SLUG.test(slug)) throw new HttpError(400, "Invalid application.");
    const app = only && !only.includes(slug) ? undefined : await store.getApp(slug);
    if (!app) throw new HttpError(404, `There is no application ${slug} in the store.`);
    return app;
  }

  // ----- writes by other programs -----
  // SQLite has no change notification across processes, so applications with open event
  // streams are checked once a second. A write through this server updates the
  // signature it compares with, so only other programs' writes are reported.

  const signatures = new Map<string, string>();
  async function signature(slug: string): Promise<string> {
    const app = await store.getApp(slug);
    if (!app) return "gone";
    const [latest] = await store.listChangesets(slug, { limit: 1 });
    return [latest?.id, latest?.status, app.updatedAt, app.counts.pending, app.counts.evidence].join(" ");
  }
  /** Runs a write of this server, and keeps its own clients from hearing of it as another program's. */
  async function writing<T>(slug: string, write: () => Promise<T>): Promise<T> {
    // Another program may have written since the last poll; that must not be lost with ours.
    await poll(slug);
    try {
      return await write();
    } finally {
      if (watches.has(slug)) signatures.set(slug, await signature(slug));
    }
  }
  /** Tells an application's clients when another program changed it since the last look. */
  async function poll(slug: string): Promise<void> {
    const w = watches.get(slug);
    if (!w) return;
    const now = await signature(slug);
    if (signatures.get(slug) === now) return;
    signatures.set(slug, now);
    for (const client of w.clients) client.write(`event: change\ndata: ${JSON.stringify({})}\n\n`);
  }

  const watches = new Map<string, { clients: Set<ServerResponse>; timer: NodeJS.Timeout }>();
  async function subscribe(slug: string, res: ServerResponse) {
    let w = watches.get(slug);
    if (!w) {
      signatures.set(slug, await signature(slug));
      const entry = {
        clients: new Set<ServerResponse>(),
        timer: setInterval(() => void poll(slug).catch((err: unknown) => log(`watching ${slug}: ${String(err)}`)), POLL_MS),
      };
      watches.set(slug, entry);
      w = entry;
    }
    w.clients.add(res);
    res.on("close", () => {
      w!.clients.delete(res);
      if (!w!.clients.size) {
        clearInterval(w!.timer);
        watches.delete(slug);
        signatures.delete(slug);
      }
    });
  }

  function unwatch(slug: string) {
    const w = watches.get(slug);
    if (!w) return;
    clearInterval(w.timer);
    for (const client of w.clients) client.end();
    watches.delete(slug);
    signatures.delete(slug);
  }

  // ----- requests -----

  function documentList(value: unknown, what: string): unknown[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new HttpError(400, `Expected a list of ${what}.`);
    return value;
  }

  async function createApp(body: unknown) {
    if (only) throw new HttpError(409, `This server holds only ${only.join(", ")} from the store; serve the whole store to create applications.`);
    const input = (body ?? {}) as { name?: string; documents?: unknown; exchanges?: unknown; wires?: unknown; suppressions?: unknown; reserved?: unknown };
    const documents = documentList(input.documents, "documents") as WasmsDocument[];
    const app = documents.find((d) => typeof d?.id === "string" && typeOfId(d.id) === "application") as (WasmsDocument & { name?: string }) | undefined;
    if (!app) throw new HttpError(422, "An application needs an Application document.");
    const name = (typeof input.name === "string" && input.name.trim()) || app.name || "Application";
    const reserved = Array.isArray(input.reserved) ? input.reserved.filter((s): s is string => typeof s === "string") : [];
    const taken = new Set([...(await store.listApps()).map((a) => a.slug), ...reserved]);
    let slug = slugify(name);
    for (let i = 2; taken.has(slug); i++) slug = `${slugify(name)}-${i}`;
    const docs = documents.map((d) => (d === app ? ({ ...d, name } as WasmsDocument) : d));
    const wires = (documentList(input.wires, "wire records") as WireRecord[]).filter((w) => typeof w?.hash === "string" && HASH.test(w.hash));
    const suppressions = input.suppressions === undefined ? undefined : parseSuppressions({ suppressions: input.suppressions });
    const created = await store.createApp(slug, { documents: docs, exchanges: documentList(input.exchanges, "exchanges") as Exchange[], wires, ...(suppressions?.length && { suppressions }) }, meta(`Create ${name}`));
    log(`created ${slug} in the store`);
    return toSummary(created.app, location);
  }

  /** A changeset, which must be this application's. */
  async function requireChangeset(slug: string, id: string) {
    if (!CHANGESET.test(id)) throw new HttpError(400, "Invalid changeset.");
    const found = await store.getChangeset(id);
    if (!found || found.changeset.app !== slug) throw new HttpError(404, `There is no changeset ${id} in ${slug}.`);
    return found;
  }

  /** A changeset with each document as it was before (for a diff) and its current revision (for conflicts). */
  async function changesetDetail(slug: string, id: string) {
    const found = await requireChangeset(slug, id);
    const changes = await Promise.all(
      found.changes.map(async (c: Change) => {
        // A pending change is shown against what its author saw; an applied one against what it replaced.
        const at = c.revision !== undefined ? c.revision - 1 : c.baseRevision;
        const before = (await store.documentAt(slug, c.id, at)) ?? null;
        const current = await store.getDocument(slug, c.id);
        const history = current ? current.revision : ((await store.history(slug, c.id))[0]?.revision ?? 0);
        // Only a waiting change to the same facts as a later one is a conflict.
        const conflict = c.revision === undefined && history !== c.baseRevision && mergeChange(before, c.document ?? null, current?.document ?? null) === undefined;
        return { ...c, facts: [...factsOfChange(before, c.document ?? null)], before, currentRevision: history, ...(conflict && { conflict }) };
      }),
    );
    return { changeset: found.changeset, changes };
  }

  async function handle(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<void> {
    const method = req.method ?? "GET";
    if (parts[0] !== "apps") throw new HttpError(404, "Not found.");
    if (parts.length === 1) {
      if (method === "GET") return send(res, 200, (await served()).map((a) => toSummary(a, location)));
      if (method === "POST") return send(res, 201, await createApp(await readBody(req)));
      throw new HttpError(405, "Method not allowed.");
    }

    const slug = parts[1]!;
    const app = await requireApp(slug);
    const rest = parts.slice(2);
    const url = new URL(req.url ?? "/", "http://x");

    if (!rest.length) {
      if (method === "GET") {
        const documents = (await store.listDocuments(slug)).map((d) => ({ doc: d.document, source: d.path }));
        return send(res, 200, { summary: toSummary(app, location), documents, evidence: await store.listEvidence(slug), problems: [] });
      }
      if (method === "PATCH") {
        const name = ((await readBody(req)) as { name?: unknown } | undefined)?.name;
        if (typeof name !== "string" || !name.trim()) throw new HttpError(400, "A name is required.");
        const current = await store.getDocument(slug, app.applicationId);
        if (!current) throw new HttpError(409, `${slug} has no Application document.`);
        await writing(slug, () => store.apply(slug, { put: [{ ...current.document, name: name.trim() } as WasmsDocument] }, meta(`Rename to ${name.trim()}`)));
        return send(res, 200, toSummary((await store.getApp(slug))!, location));
      }
      if (method === "DELETE") {
        if (only) throw new HttpError(409, "This server holds only some of the store's applications; it cannot delete them.");
        // The current state is exported first, so the application can be imported again; its history is not kept.
        const trash = join(location, "trash", `${slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
        await exportFolder(store, slug, trash);
        unwatch(slug);
        await store.deleteApp(slug);
        log(`deleted ${slug} from the store; its current state is in ${trash}`);
        return send(res, 200, { trash });
      }
      throw new HttpError(405, "Method not allowed.");
    }

    const [what, arg, action] = rest;
    if (what === "changes" && rest.length === 1 && method === "POST") {
      const { put, delete: del, base, message } = readChange(await readBody(req));
      if (del.includes(app.applicationId)) throw new HttpError(422, "The Application document cannot be deleted.");
      // A document that has changed since the edits started is not overwritten (409).
      const result = await writing(slug, () => store.apply(slug, { put, delete: del }, meta(message), base && { expected: base }));
      return send(res, 200, { ...(result.changeset && { changeset: result.changeset }), unchanged: result.unchanged });
    }
    if (what === "evidence") {
      if (!arg && method === "GET") return send(res, 200, await store.listEvidence(slug));
      if (!arg && method === "POST") {
        const exchange = (await readBody(req)) as Exchange;
        await writing(slug, () => store.putExchange(slug, exchange));
        return send(res, 201, { hash: exchange.hash });
      }
      if (arg && method === "GET") {
        if (!HASH.test(arg)) throw new HttpError(400, "Invalid hash.");
        const exchange = await store.getExchange(slug, arg);
        return exchange ? send(res, 200, exchange) : send(res, 404, { error: "No such exchange." });
      }
    }
    if (what === "wire" && arg && method === "GET") {
      if (!HASH.test(arg)) throw new HttpError(400, "Invalid hash.");
      const wire = await store.getWire(slug, arg);
      return wire ? send(res, 200, wire) : send(res, 404, { error: "No such wire record." });
    }
    if (what === "suppressions" && rest.length === 1) {
      if (method === "GET") return send(res, 200, { suppressions: await store.getSuppressions(slug) });
      if (method === "PUT") {
        const body = (await readBody(req)) as { suppressions?: unknown } | undefined;
        if (!Array.isArray(body?.suppressions)) throw new HttpError(400, "Expected a suppressions list.");
        const list = parseSuppressions(body);
        if (list.length !== body.suppressions.length) throw new HttpError(400, "Every suppression needs a key and a rule.");
        await store.setSuppressions(slug, list);
        return send(res, 200, { saved: list.length });
      }
      throw new HttpError(405, "Method not allowed.");
    }
    if (what === "history" && arg && rest.length === 2 && method === "GET") return send(res, 200, await store.history(slug, arg));
    if (what === "changesets") {
      if (!arg && method === "GET") {
        const status = url.searchParams.get("status") ?? undefined;
        if (status && !STATUSES.has(status as ChangesetStatus)) throw new HttpError(400, "Invalid status.");
        const limit = Number(url.searchParams.get("limit") ?? 200);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new HttpError(400, "The limit must be between 1 and 1000.");
        return send(res, 200, await store.listChangesets(slug, { ...(status && { status: status as ChangesetStatus }), limit }));
      }
      if (arg && !action && method === "GET") return send(res, 200, await changesetDetail(slug, arg));
      if (arg && action && rest.length === 3 && method === "POST") {
        await requireChangeset(slug, arg);
        const body = ((await readBody(req)) ?? {}) as { force?: unknown; message?: unknown; decisions?: unknown; edits?: unknown };
        const force = body.force === true;
        const result = await writing<unknown>(slug, async () => {
          if (action === "accept") return store.acceptChangeset(arg, { force });
          if (action === "reject") return { changeset: await store.rejectChangeset(arg), conflicts: [] };
          if (action === "decide") {
            const { decisions, edits } = readDecisions(body);
            return store.decideChangeset(arg, decisions, meta(), { edits, force });
          }
          if (action === "revert") return store.revertChangeset(arg, meta(typeof body.message === "string" ? body.message : undefined), { force });
          throw new HttpError(404, "Not found.");
        });
        log(`${action} ${arg}${force ? " (forced)" : ""}`);
        return send(res, 200, result);
      }
    }
    if (what === "events" && rest.length === 1 && method === "GET") {
      openEvents(res);
      await subscribe(slug, res);
      return;
    }
    throw new HttpError(404, "Not found.");
  }

  return {
    location,
    ...(only && { only }),
    handle: (req, res, parts) => handle(req, res, parts).catch((err: unknown) => Promise.reject(httpError(err))),
    getSetting: (name) => store.getSetting(name),
    setSetting: (name, value) => store.setSetting(name, value),
    slugs: async () => (await served()).map((a) => a.slug),
    close: async () => {
      for (const slug of [...watches.keys()]) unwatch(slug);
      await store.close();
    },
  };
}
