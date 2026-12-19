import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { BrowserBackend } from "../backends/browser";
import { BundledBackend } from "../backends/bundled";
import { Workspace } from "../backends/workspace";
import { createExplorerStore } from "./explorer";

const until = async (check: () => boolean, ms = 5000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const fresh = () => createExplorerStore(new Workspace([new BundledBackend(), new BrowserBackend(new IDBFactory())]));

describe("explorer store", () => {
  it("opens an application and validates it off the main path", async () => {
    const store = fresh();
    await store.getState().openApp("simple-spa");
    const { app, appStatus } = store.getState();
    expect(appStatus).toBe("ready");
    expect(app?.graph.application?.name).toBe("Acme Store");
    expect(app?.backend.kind).toBe("bundled");
    await until(() => store.getState().validation.status === "done");
    expect(store.getState().validation.counts.error).toBe(0);
  });

  it("ignores validation results that arrive after the application is closed", async () => {
    const store = fresh();
    await store.getState().openApp("simple-spa");
    expect(store.getState().validation.status).toBe("running");
    store.getState().closeApp();
    await new Promise((r) => setTimeout(r, 300));
    expect(store.getState().validation.status).toBe("idle");
  });

  it("reports an unknown application", async () => {
    const store = fresh();
    await store.getState().openApp("nope");
    expect(store.getState()).toMatchObject({ appStatus: "error", appError: expect.stringContaining("nope") });
  });

  it("applies changes to the graph, tracks unsaved ids and re-validates", async () => {
    const store = fresh();
    await store.getState().openApp("simple-spa");
    await until(() => store.getState().validation.status === "done");
    const interaction = store.getState().app!.graph.interactions[0]!;
    store.getState().applyChanges([{ ...interaction, interfaceRef: "ifc_01M8QEDC0000000000000000ZZ" }]);
    expect(store.getState().app!.graph.get(interaction.id)).toMatchObject({ interfaceRef: "ifc_01M8QEDC0000000000000000ZZ" });
    expect(store.getState().app!.graph.sourceOf(interaction.id)).toMatch(/^interactions\//);
    expect([...store.getState().unsaved]).toEqual([interaction.id]);
    await until(() => store.getState().validation.status === "done" && store.getState().validation.counts.error > 0);
    expect(store.getState().validation.byId.get(interaction.id)?.some((f) => f.rule === "WASMS-L002")).toBe(true);
  });

  it("copies an example into browser storage, renames and deletes it", async () => {
    const store = fresh();
    const copy = await store.getState().copyToBrowser("oauth-flow");
    expect(copy.backend).toBe("browser");
    expect(copy.counts.evidence).toBeGreaterThan(0);
    expect(store.getState().apps.some((a) => a.slug === copy.slug)).toBe(true);
    await store.getState().openApp(copy.slug);
    await store.getState().renameApp(copy.slug, "Renamed");
    expect(store.getState().app?.graph.application?.name).toBe("Renamed");
    await store.getState().deleteApp(copy.slug);
    expect(store.getState().app).toBeUndefined();
    expect(store.getState().apps.some((a) => a.slug === copy.slug)).toBe(false);
  });

  it("imports parsed files", async () => {
    const store = fresh();
    const docs = (await new BundledBackend().loadApp("soap-service")).documents;
    const summary = await store.getState().importFiles(docs.map((d) => ({ path: `soap/${d.source}`, json: d.doc })));
    expect(summary.counts.documents).toBe(docs.length);
    await expect(store.getState().importFiles([{ path: "x.json", json: { a: 1 } }])).rejects.toThrow(/None of the files/);
  });
});
