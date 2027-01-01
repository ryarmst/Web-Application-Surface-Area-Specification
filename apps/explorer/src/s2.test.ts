// M5 S2: the store backend, saves as changesets, history and the review queue.
import type { WasmsDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserBackend } from "./backends/browser";
import { BundledBackend } from "./backends/bundled";
import { ServerBackend, signIn } from "./backends/server";
import { StoreBackend } from "./backends/store";
import { StaleSaveError, type ChangesetResult, type ChangesetStatus, type RevisionInfo, type SaveChange, type WorkspaceBackend } from "./backends/types";
import { Workspace } from "./backends/workspace";
import { diffLines, diffStat, documentLines, hunks } from "./model/diff";
import { resolveChangeset } from "./store/changesets";
import { createExplorerStore, resetExplorerStore } from "./store/explorer";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";

describe("line diffs", () => {
  it("marks removed and added lines and keeps the rest", () => {
    const lines = diffLines(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]);
    expect(lines.map((l) => `${l.op === "same" ? " " : l.op === "add" ? "+" : "-"}${l.text}`)).toEqual([" a", "-b", "+x", " c", " d", "+e"]);
    expect(diffStat(lines)).toEqual({ added: 2, removed: 1 });
  });

  it("diffs an added or deleted document against nothing", () => {
    const doc = { id: "rol_1", name: "Customer" };
    expect(diffStat(diffLines(documentLines(null), documentLines(doc)))).toEqual({ added: 4, removed: 0 });
    expect(diffStat(diffLines(documentLines(doc), documentLines(null)))).toEqual({ added: 0, removed: 4 });
  });

  it("groups changes with three lines of context and counts what it leaves out", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const after = before.map((l, i) => (i === 2 || i === 17 ? `${l}!` : l));
    const groups = hunks(diffLines(before, after));
    expect(groups.map((h) => [h.skipped, h.lines.length])).toEqual([
      [0, 7],
      [8, 7],
    ]);
  });
});

describe("store backend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("holds nothing when the server has no store, and lists the store's applications when it has", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ root: "/ws", single: false, editor: false })));
    await signIn();
    expect(await new StoreBackend().listApps()).toEqual([]);
    expect(new StoreBackend().canCreate).toBe(false);
    expect(new ServerBackend().canCreate).toBe(true);

    const fetch = vi.fn(async (url: string) => (url === "/api/session" ? reply({ single: false, editor: false, store: { location: "/s" } }) : reply([{ slug: "shop", backend: "store" }])));
    vi.stubGlobal("fetch", fetch);
    await signIn();
    expect(await new StoreBackend().listApps()).toEqual([{ slug: "shop", backend: "store" }]);
    expect(fetch).toHaveBeenLastCalledWith("/api/store/apps", expect.objectContaining({ method: "GET" }));
    expect(new StoreBackend().canCreate).toBe(true);
    // With no workspace folder, the folder backend cannot create applications, so the store is where they go.
    expect(new ServerBackend().canCreate).toBe(false);
    const workspace = new Workspace([new ServerBackend(), new StoreBackend(), new BundledBackend()]);
    expect(workspace.writable?.kind).toBe("store");
    expect(workspace.copyTarget).toBe("the store");
  });

  it("sends a save as one change with its message, and reports schema refusals", async () => {
    const fetch = vi.fn(async () => reply({ error: "1 document does not match the schema (x/safety: bad)." }, 422));
    vi.stubGlobal("fetch", fetch);
    await expect(new StoreBackend().saveChanges("shop", { put: [{ id: "x" } as unknown as WasmsDocument], delete: ["y"] }, "Rename")).rejects.toThrow("does not match the schema");
    expect(fetch).toHaveBeenCalledWith("/api/store/apps/shop/changes", expect.objectContaining({ method: "POST", body: JSON.stringify({ put: [{ id: "x" }], delete: ["y"], message: "Rename" }) }));
  });

  it("tells a stale save from other refusals", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ error: "A document has changed since you read it: x." }, 409)));
    await expect(new StoreBackend().saveChanges("shop", { put: [], delete: ["x"], base: { x: null } })).rejects.toBeInstanceOf(StaleSaveError);
  });

  it("reads history and changesets, and accepts, rejects and reverts", async () => {
    const fetch = vi.fn(async () => reply({ conflicts: [] }));
    vi.stubGlobal("fetch", fetch);
    const b = new StoreBackend();
    await b.history("shop", LOGIN);
    await b.listChangesets("shop", "pending");
    await b.getChangeset("shop", "chg_1");
    await b.acceptChangeset("shop", "chg_1", true);
    await b.rejectChangeset("shop", "chg_2");
    await b.revertChangeset("shop", "chg_3");
    const calls = fetch.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
      ["GET", `/api/store/apps/shop/history/${LOGIN}`, undefined],
      ["GET", "/api/store/apps/shop/changesets?status=pending", undefined],
      ["GET", "/api/store/apps/shop/changesets/chg_1", undefined],
      ["POST", "/api/store/apps/shop/changesets/chg_1/accept", '{"force":true}'],
      ["POST", "/api/store/apps/shop/changesets/chg_2/reject", "{}"],
      ["POST", "/api/store/apps/shop/changesets/chg_3/revert", '{"force":false}'],
    ]);
  });
});

/** Browser storage with a store's changeset methods: every save is recorded, and accepting can conflict. */
class ChangesetBackend extends BrowserBackend {
  saves: Array<{ put: string[]; delete: string[]; message?: string }> = [];
  conflicts: ChangesetResult["conflicts"] = [];
  accepted: Array<{ id: string; force: boolean }> = [];
  /** What accepting writes, as another program would. */
  pendingDocs: WasmsDocument[] = [];
  /** Changesets waiting for review, as the store counts them. */
  pending = 0;

  async listApps() {
    return (await super.listApps()).map((a) => ({ ...a, counts: { ...a.counts, pending: this.pending } }));
  }
  async loadApp(slug: string) {
    const loaded = await super.loadApp(slug);
    return { ...loaded, summary: { ...loaded.summary, counts: { ...loaded.summary.counts, pending: this.pending } } };
  }
  async rejectChangeset(slug: string, id: string): Promise<ChangesetResult> {
    this.pending--;
    return { changeset: { id, app: slug, at: "", source: "llm", status: "rejected", counts: { put: 1, deleted: 0 } }, conflicts: [] };
  }

  async saveChanges(slug: string, change: SaveChange, message?: string) {
    // As the server does: a document that is no longer what the edit started from is not overwritten.
    const now = new Map((await this.loadApp(slug)).documents.map((d) => [d.doc.id, d.doc]));
    for (const [id, base] of Object.entries(change.base ?? {})) if (JSON.stringify(now.get(id) ?? null) !== JSON.stringify(base)) throw new StaleSaveError(id);
    this.saves.push({ put: change.put.map((d) => d.id), delete: change.delete, ...(message && { message }) });
    if (change.delete.length) await this.deleteDocuments(slug, change.delete);
    if (change.put.length) await this.saveDocuments(slug, change.put);
  }
  async history(): Promise<RevisionInfo[]> {
    return [];
  }
  async listChangesets(_slug: string, _status?: ChangesetStatus) {
    return [];
  }
  async acceptChangeset(slug: string, id: string, force = false): Promise<ChangesetResult> {
    this.accepted.push({ id, force });
    if (this.conflicts.length && !force) return { conflicts: this.conflicts };
    await this.saveDocuments(slug, this.pendingDocs);
    return { changeset: { id, app: slug, at: "", source: "import", status: "applied", counts: { put: 1, deleted: 0 } }, conflicts: force ? this.conflicts : [] };
  }
}

describe("saving to a store and resolving changesets", () => {
  async function open() {
    const backend = new ChangesetBackend(new IDBFactory());
    const store = createExplorerStore(new Workspace([new BundledBackend(), backend as WorkspaceBackend]));
    resetExplorerStore(store);
    const copy = await store.getState().copyApp("simple-spa");
    await store.getState().openApp(copy.slug);
    const s = () => store.getState();
    const doc = (id: string) => s().app!.graph.get(id) as WasmsDocument & { name: string };
    return { backend, s, doc, slug: copy.slug };
  }

  it("saves every edit as one changeset named by its edits, and marks history as changed", async () => {
    const { backend, s, doc } = await open();
    const version = s().changesVersion;
    s().edit("Rename login", { upsert: [{ ...doc(LOGIN), name: "Sign in" }], removed: [] });
    s().edit("Delete order lookup", { upsert: [], removed: [GET_ORDER] });
    expect(await s().save()).toBe(true);
    expect(backend.saves).toEqual([{ put: [LOGIN], delete: [GET_ORDER], message: "Rename login; Delete order lookup" }]);
    expect(s().unsaved.size).toBe(0);
    expect(s().changesVersion).toBe(version + 1);
  });

  it("a second save while one is under way waits for it, and then saves only what is left", async () => {
    const { backend, s, doc } = await open();
    s().edit("Rename login", { upsert: [{ ...doc(LOGIN), name: "Sign in" }], removed: [] });
    const first = s().save();
    s().edit("Rename order lookup", { upsert: [{ ...doc(GET_ORDER), name: "Read order" }], removed: [] });
    const again = s().save();
    expect(await Promise.all([first, again])).toEqual([true, true]);
    expect(backend.saves.map((x) => x.put)).toEqual([[LOGIN], [GET_ORDER]]);
    expect(s().unsaved.size).toBe(0);
  });

  it("finds the conflict when the server refuses a stale save, although nothing had been reported yet", async () => {
    const { backend, s, doc, slug } = await open();
    const original = doc(LOGIN);
    s().edit("Rename login", { upsert: [{ ...original, name: "Mine" }], removed: [] });
    // Written by another program, and saved here before the server's next look.
    await backend.saveDocuments(slug, [{ ...original, name: "Theirs" } as WasmsDocument]);
    expect(await s().save()).toBe(false);
    expect(backend.saves).toEqual([]);
    expect([...s().conflicts]).toEqual([LOGIN]);
    expect(doc(LOGIN).name).toBe("Mine");
    expect(await s().save({ overwrite: true })).toBe(true);
    // Saves in a row, a rename included, do not conflict with each other.
    s().edit("Rename login", { upsert: [{ ...doc(LOGIN), name: "Mine again" }], removed: [] });
    expect(await s().save()).toBe(true);
    await s().renameApp(slug, "Renamed shop");
    const application = s().app!.graph.application as unknown as WasmsDocument;
    s().edit("Describe", { upsert: [{ ...application, description: "x" } as WasmsDocument], removed: [] });
    expect(await s().save()).toBe(true);
  });

  it("reports conflicts without changing anything, and reloads once forced", async () => {
    const { backend, s, doc } = await open();
    backend.conflicts = [{ id: LOGIN, expected: 1, current: 2 }];
    backend.pendingDocs = [{ ...doc(LOGIN), name: "Imported" }];
    const version = s().changesVersion;
    expect(await resolveChangeset("accept", "chg_1")).toEqual({ conflicts: backend.conflicts });
    expect(doc(LOGIN).name).not.toBe("Imported");
    expect(s().changesVersion).toBe(version);

    const forced = await resolveChangeset("accept", "chg_1", true);
    expect(forced.changeset?.status).toBe("applied");
    expect(backend.accepted).toEqual([
      { id: "chg_1", force: false },
      { id: "chg_1", force: true },
    ]);
    expect(doc(LOGIN).name).toBe("Imported");
    expect(s().changesVersion).toBe(version + 1);
  });

  it("keeps the open application's pending count up to date when nothing else changed", async () => {
    const { backend, s } = await open();
    const pending = () => s().app!.summary.counts.pending;
    expect(pending()).toBe(0);
    const { graph } = s().app!;
    backend.pending = 2; // queued by another program
    await s().reloadFromDisk();
    expect(pending()).toBe(2);
    await resolveChangeset("reject", "chg_1");
    await vi.waitFor(() => expect(pending()).toBe(1));
    expect(s().app!.graph).toBe(graph);
  });
});
