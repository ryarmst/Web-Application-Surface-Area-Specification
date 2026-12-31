import { exportPathFor, type Exchange, type GraphProblem, type WasmsDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserBackend } from "./backends/browser";
import { BundledBackend } from "./backends/bundled";
import { ServerBackend, signIn } from "./backends/server";
import type { AppSummary, FileRead, WorkspaceBackend } from "./backends/types";
import { Workspace } from "./backends/workspace";
import { createExplorerStore } from "./store/explorer";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";

/** Browser storage standing in for a folder: writes made through `disk` are "another program". */
class WatchedBackend extends BrowserBackend {
  changed?: () => void;
  watch(_slug: string, onChange: () => void) {
    this.changed = onChange;
    return () => (this.changed = undefined);
  }
}

async function watched() {
  const backend = new WatchedBackend(new IDBFactory());
  const store = createExplorerStore(new Workspace([new BundledBackend(), backend]));
  const copy = await store.getState().copyApp("simple-spa");
  await store.getState().openApp(copy.slug);
  const s = () => store.getState();
  const doc = (id: string) => s().app!.graph.get(id) as WasmsDocument & { name: string };
  /** Changes the stored files without the store, then reports it, as the server's watcher would. */
  const outside = async (upsert: WasmsDocument[], remove: string[] = []) => {
    if (remove.length) await backend.deleteDocuments(copy.slug, remove);
    if (upsert.length) await backend.saveDocuments(copy.slug, upsert);
    backend.changed?.();
    await s().reloadFromDisk();
  };
  return { backend, store, s, doc, outside, slug: copy.slug };
}

describe("reloading changes made on disk (plan E3)", () => {
  it("subscribes when an application opens and stops when it closes", async () => {
    const { backend, s } = await watched();
    expect(backend.changed).toBeTypeOf("function");
    s().closeApp();
    expect(backend.changed).toBeUndefined();
  });

  it("replaces documents changed elsewhere without marking them unsaved, and drops undo steps that touch them", async () => {
    const { s, doc, outside } = await watched();
    s().edit("Rename", { upsert: [{ ...doc(LOGIN), name: "Here" }], removed: [] });
    await s().save();
    expect(s().history.undo).toHaveLength(1);
    await outside([{ ...doc(LOGIN), name: "From the IDE" }]);
    expect(doc(LOGIN).name).toBe("From the IDE");
    expect(s().unsaved.size).toBe(0);
    expect(s().history.undo).toHaveLength(0);
  });

  it("keeps an unsaved edit when the same document changed on disk, and saves over that only when told to", async () => {
    const { s, doc, outside, backend, slug } = await watched();
    const original = doc(LOGIN);
    s().edit("Rename", { upsert: [{ ...original, name: "Mine" }], removed: [] });
    s().edit("Other", { upsert: [{ ...doc(GET_ORDER), name: "Also mine" }], removed: [] });
    await outside([{ ...original, name: "Theirs" }]);
    expect(doc(LOGIN).name).toBe("Mine");
    // The saved state is now what is on disk, so the edit is still unsaved against it.
    expect(s().baseline.get(LOGIN)).toMatchObject({ name: "Theirs" });
    expect([...s().unsaved].sort()).toEqual([LOGIN, GET_ORDER].sort());
    const stored = async (id: string) => (await backend.loadApp(slug)).documents.find((d) => d.doc.id === id)?.doc;
    expect([...s().conflicts]).toEqual([LOGIN]);
    expect(await s().save()).toBe(false);
    expect(s().saveError).toContain("changed by another program");
    expect(await stored(LOGIN)).toMatchObject({ name: "Theirs" });
    expect(await s().save({ overwrite: true })).toBe(true);
    expect(await stored(LOGIN)).toMatchObject({ name: "Mine" });
    expect(await stored(GET_ORDER)).toMatchObject({ name: "Also mine" });
    expect(s().conflicts.size).toBe(0);
  });

  it("can take the other version instead, and forgets a conflict once the edit is gone", async () => {
    const { s, doc, outside } = await watched();
    const original = doc(LOGIN);
    s().edit("Rename", { upsert: [{ ...original, name: "Mine" }], removed: [] });
    await outside([{ ...original, name: "Theirs" }]);
    expect(await s().save()).toBe(false);
    expect(s().saveStatus).toBe("error");
    s().keepTheirs();
    // Nothing is left to save, so nothing is wrong with saving either.
    expect(s()).toMatchObject({ saveStatus: "idle", saveError: undefined });
    expect(doc(LOGIN).name).toBe("Theirs");
    expect(s().unsaved.size).toBe(0);
    expect(s().conflicts.size).toBe(0);
    // A later edit starts from their version, so nothing stands in its way.
    s().edit("Rename again", { upsert: [{ ...doc(LOGIN), name: "Later" }], removed: [] });
    expect(await s().save()).toBe(true);
  });

  it("an edit that matches what is now on disk is no longer unsaved", async () => {
    const { s, doc, outside } = await watched();
    const original = doc(LOGIN);
    s().edit("Rename", { upsert: [{ ...original, name: "Same" }], removed: [] });
    await outside([{ ...original, name: "Same" }]);
    expect(s().unsaved.size).toBe(0);
  });

  it("adds and removes documents, and adds stored evidence", async () => {
    const { s, doc, outside, backend, slug } = await watched();
    const added = { ...doc(GET_ORDER), id: "int_01M8QEDC0W00000000000000ZZ", name: "Added in the IDE" };
    const finding = s().app!.graph.findings[0]!.id;
    const before = s().app!.evidence.length;
    const exchange = (await backend.getExchange(slug, s().app!.evidence[0]!))!;
    const entry = { ...exchange.entry, request: { ...exchange.entry.request, url: `${exchange.entry.request.url}?again` } };
    const { toExchange } = await import("@wasms/core");
    await backend.saveExchange(slug, (await toExchange(entry)) as Exchange);
    await outside([added], [finding]);
    expect(doc(added.id).name).toBe("Added in the IDE");
    expect(s().app!.graph.get(finding)).toBeUndefined();
    expect(s().app!.evidence).toHaveLength(before + 1);
    expect(s().unsaved.size).toBe(0);
  });

  it("does nothing when nothing changed", async () => {
    const { s, outside } = await watched();
    const graph = s().app!.graph;
    await outside([]);
    expect(s().app!.graph).toBe(graph);
  });
});

describe("workspace", () => {
  it("lists a slug once, from the first backend that has it", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const first = await browser.createApp({ documents: (await new BundledBackend().loadApp("simple-spa")).documents.map((d) => d.doc) }, []);
    const shadowed = { listApps: async () => [{ ...first, backend: "bundled" as const, readOnly: true }] } as unknown as BundledBackend;
    const apps = await new Workspace([browser, shadowed]).listApps();
    expect(apps.filter((a) => a.slug === first.slug).map((a) => a.backend)).toEqual(["browser"]);
    expect(new Workspace([browser]).copyTarget).toBe("this browser");
  });
});

describe("server backend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("exchanges the token in the fragment once and removes it from the address", async () => {
    history.replaceState(null, "", "/#auth=abc_DEF-123");
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      // By the time the request is sent, the token is gone from the address bar.
      expect(window.location.hash).toBe("");
      expect(JSON.parse(String(init?.body))).toEqual({ token: "abc_DEF-123" });
      return new Response(JSON.stringify({ root: "/ws", single: false, editor: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    expect(await signIn()).toEqual({ root: "/ws", single: false, editor: true });
    expect(fetch).toHaveBeenCalledWith("/api/session", expect.objectContaining({ method: "POST", credentials: "same-origin" }));
  });

  it("checks the session cookie when there is no token, and reports the server's errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Not signed in." }), { status: 401 })));
    await expect(signIn()).rejects.toThrow("Not signed in.");
  });

  it("sends saves as JSON and reports schema refusals with their message", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "1 document does not match the schema (x/safety: bad)." }), { status: 422 }));
    vi.stubGlobal("fetch", fetch);
    await expect(new ServerBackend().saveDocuments("app", [{ id: "x" } as unknown as WasmsDocument])).rejects.toThrow("does not match the schema");
    expect(fetch).toHaveBeenCalledWith("/api/apps/app/changes", expect.objectContaining({ method: "POST", body: JSON.stringify({ put: [{ id: "x" }], delete: [] }) }));
  });

  it("treats a missing exchange as absent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "No such exchange." }), { status: 404 })));
    expect(await new ServerBackend().getExchange("app", `sha256:${"a".repeat(64)}`)).toBeUndefined();
  });
});

/** An application folder kept in memory: what `wasms serve` reports, without a server. */
class FolderBackend {
  readonly kind = "server" as const;
  readonly label = "Workspace folder";
  readonly readOnly = false;
  canCreate = true;
  files = new Map<string, string>();
  changed?: (paths?: string[]) => void;
  reads: Array<"all" | string[]> = [];

  constructor(documents: WasmsDocument[], evidence: string[]) {
    for (const doc of documents) this.files.set(exportPathFor(doc.id), JSON.stringify(doc));
    for (const hash of evidence) this.files.set(`evidence/${hash.slice(7)}.json`, JSON.stringify({ hash }));
  }
  summary(): AppSummary {
    return { slug: "folder", name: "Folder", backend: "server", readOnly: false, counts: { documents: 0, interactions: 0, states: 0, findings: 0, evidence: 0 } };
  }
  async listApps() {
    return [this.summary()];
  }
  async loadApp() {
    this.reads.push("all");
    const documents: Array<{ doc: WasmsDocument; source: string }> = [];
    const problems: GraphProblem[] = [];
    const evidence: string[] = [];
    for (const [path, text] of this.files) {
      if (path.startsWith("evidence/")) {
        evidence.push(`sha256:${path.slice(9, 73)}`);
        continue;
      }
      try {
        documents.push({ doc: JSON.parse(text) as WasmsDocument, source: path });
      } catch (err) {
        problems.push({ code: "parse-error", message: `${path}: ${(err as Error).message}`, source: path });
      }
    }
    return { summary: this.summary(), documents, evidence, problems };
  }
  async readFiles(_slug: string, paths: string[]) {
    this.reads.push(paths);
    return {
      summary: this.summary(),
      files: paths.map((path): FileRead => {
        const text = this.files.get(path);
        if (text === undefined) return { path };
        try {
          return { path, json: JSON.parse(text) as unknown };
        } catch (err) {
          return { path, error: (err as Error).message };
        }
      }),
    };
  }
  async saveDocuments(_slug: string, docs: WasmsDocument[]) {
    for (const doc of docs) this.files.set(exportPathFor(doc.id), JSON.stringify(doc));
  }
  async deleteDocuments(_slug: string, ids: string[]) {
    for (const id of ids) this.files.delete(exportPathFor(id));
  }
  async listEvidence() {
    return [];
  }
  async getExchange() {
    return undefined;
  }
  async getWire() {
    return undefined;
  }
  watch(_slug: string, onChange: (paths?: string[]) => void) {
    this.changed = onChange;
    return () => (this.changed = undefined);
  }
}

describe("reloading only the files that changed (review P1, B2, B8)", () => {
  async function folder() {
    const example = await new BundledBackend().loadApp("simple-spa");
    const backend = new FolderBackend(
      example.documents.map((d) => d.doc),
      example.evidence,
    );
    const store = createExplorerStore(new Workspace([backend as unknown as WorkspaceBackend, new BundledBackend()]));
    await store.getState().refreshApps();
    await store.getState().openApp("folder");
    const s = () => store.getState();
    const doc = (id: string) => s().app!.graph.get(id) as (WasmsDocument & { name: string }) | undefined;
    const path = (id: string) => exportPathFor(id);
    /** Changes files as another program would, then reports their paths. */
    const outside = async (change: Record<string, string | null>) => {
      for (const [p, text] of Object.entries(change)) if (text === null) backend.files.delete(p);
      else backend.files.set(p, text);
      await s().reloadFromDisk(Object.keys(change));
    };
    return { backend, s, doc, path, outside };
  }

  it("reads only the reported files", async () => {
    const { backend, s, doc, path, outside } = await folder();
    backend.reads = [];
    await outside({ [path(LOGIN)]: JSON.stringify({ ...doc(LOGIN), name: "From the IDE" }) });
    expect(backend.reads).toEqual([[path(LOGIN)]]);
    expect(doc(LOGIN)?.name).toBe("From the IDE");
    expect(s().unsaved.size).toBe(0);
  });

  it("keeps the last readable version of a file with a JSON syntax error, and reports it", async () => {
    const { s, doc, path, outside } = await folder();
    await outside({ [path(LOGIN)]: '{ "id": "half typed' });
    expect(doc(LOGIN)?.name).toBe("Log in");
    expect(s().app!.fileProblems).toEqual([expect.objectContaining({ code: "parse-error", source: path(LOGIN) })]);
    await outside({ [path(LOGIN)]: JSON.stringify({ ...doc(LOGIN), name: "Fixed" }) });
    expect(doc(LOGIN)?.name).toBe("Fixed");
    expect(s().app!.fileProblems).toEqual([]);
  });

  it("keeps it on a full reload too, and reports unreadable files when the application opens", async () => {
    const { backend, s, doc, path } = await folder();
    backend.files.set(path(LOGIN), "{ broken");
    await s().reloadFromDisk();
    expect(doc(LOGIN)?.name).toBe("Log in");
    expect(s().app!.fileProblems).toHaveLength(1);
  });

  it("removes a deleted file's document and a deleted exchange, and adds new ones", async () => {
    const { s, doc, path, outside } = await folder();
    const finding = s().app!.graph.findings[0]!.id;
    const [gone, ...rest] = s().app!.evidence;
    const added = { ...doc(GET_ORDER)!, id: "int_01M8QEDC0W00000000000000ZZ", name: "New" };
    await outside({ [path(finding)]: null, [`evidence/${gone!.slice(7)}.json`]: null, [path(added.id)]: JSON.stringify(added) });
    expect(s().app!.graph.get(finding)).toBeUndefined();
    expect(s().app!.evidence).toEqual(rest);
    expect(doc(added.id)?.name).toBe("New");
  });

  it("collects paths reported while a reload is running into the next one", async () => {
    const { backend, s, doc, path } = await folder();
    backend.reads = [];
    backend.files.set(path(LOGIN), JSON.stringify({ ...doc(LOGIN), name: "One" }));
    backend.files.set(path(GET_ORDER), JSON.stringify({ ...doc(GET_ORDER), name: "Two" }));
    const first = s().reloadFromDisk([path(LOGIN)]);
    void s().reloadFromDisk([path(GET_ORDER)]);
    void s().reloadFromDisk([path(GET_ORDER)]);
    await first;
    expect(backend.reads).toEqual([[path(LOGIN)], [path(GET_ORDER)]]);
    expect(doc(GET_ORDER)?.name).toBe("Two");
  });

  it("a server holding one folder offers no copies and lists no examples (review B6, S2)", async () => {
    const { backend } = await folder();
    backend.canCreate = false;
    const workspace = new Workspace([backend as unknown as WorkspaceBackend, new BundledBackend()]);
    expect(workspace.writable).toBeUndefined();
    expect((await workspace.listApps()).map((a) => a.slug)).toEqual(["folder"]);
  });
});
