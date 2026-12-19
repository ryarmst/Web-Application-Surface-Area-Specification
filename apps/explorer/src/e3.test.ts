import type { Exchange, WasmsDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserBackend } from "./backends/browser";
import { BundledBackend } from "./backends/bundled";
import { ServerBackend, signIn } from "./backends/server";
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

  it("keeps an unsaved edit when the same document changed on disk, and saving writes the edit", async () => {
    const { s, doc, outside, backend, slug } = await watched();
    const original = doc(LOGIN);
    s().edit("Rename", { upsert: [{ ...original, name: "Mine" }], removed: [] });
    s().edit("Other", { upsert: [{ ...doc(GET_ORDER), name: "Also mine" }], removed: [] });
    await outside([{ ...original, name: "Theirs" }]);
    expect(doc(LOGIN).name).toBe("Mine");
    // The saved state is now what is on disk, so the edit is still unsaved against it.
    expect(s().baseline.get(LOGIN)).toMatchObject({ name: "Theirs" });
    expect([...s().unsaved].sort()).toEqual([LOGIN, GET_ORDER].sort());
    expect(await s().save()).toBe(true);
    const stored = await backend.loadApp(slug);
    expect(stored.documents.find((d) => d.doc.id === LOGIN)?.doc).toMatchObject({ name: "Mine" });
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
    expect(fetch).toHaveBeenCalledWith("/api/apps/app/documents", expect.objectContaining({ method: "PUT", body: JSON.stringify({ documents: [{ id: "x" }] }) }));
  });

  it("treats a missing exchange as absent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "No such exchange." }), { status: 404 })));
    expect(await new ServerBackend().getExchange("app", `sha256:${"a".repeat(64)}`)).toBeUndefined();
  });
});
