import { validateDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import type { WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
import { BrowserBackend } from "./browser";
import { BundledBackend } from "./bundled";
import { classifyFiles, slugify, splitApplications } from "./types";
import { Workspace } from "./workspace";

describe("BundledBackend", () => {
  const bundled = new BundledBackend();

  it("lists every example with counts", async () => {
    const apps = await bundled.listApps();
    expect(apps.map((a) => a.slug)).toEqual(["graphql-api", "oauth-flow", "simple-spa", "soap-service"]);
    const spa = apps.find((a) => a.slug === "simple-spa")!;
    expect(spa).toMatchObject({ backend: "bundled", readOnly: true });
    expect(spa.counts.interactions).toBeGreaterThan(5);
    expect(spa.counts.evidence).toBeGreaterThan(0);
  });

  it("loads documents with their export paths and lists evidence without loading it", async () => {
    const app = await bundled.loadApp("simple-spa");
    expect(app.documents.find((d) => d.doc.id.startsWith("app_"))?.source).toBe("application.json");
    expect(app.documents.every((d) => !d.source?.startsWith("evidence/"))).toBe(true);
    expect(app.evidence[0]).toMatch(/^sha256:[0-9a-f]{64}$/);
    const exchange = await bundled.getExchange("simple-spa", app.evidence[0]!);
    expect(exchange?.hash).toBe(app.evidence[0]);
    expect(await bundled.getExchange("simple-spa", "sha256:0")).toBeUndefined();
  });
});

describe("BrowserBackend", async () => {
  const source = await new BundledBackend().loadApp("simple-spa");
  const documents = source.documents.map((d) => d.doc);
  const exchange = (await new BundledBackend().getExchange("simple-spa", source.evidence[0]!))!;

  it("creates, loads, renames and deletes an application", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const created = await browser.createApp({ documents, exchanges: [exchange] });
    expect(created).toMatchObject({ backend: "browser", readOnly: false, name: "Acme Store" });
    expect(created.counts).toMatchObject({ documents: documents.length, evidence: 1 });

    const loaded = await browser.loadApp(created.slug);
    expect(loaded.documents).toHaveLength(documents.length);
    expect(loaded.documents.find((d) => d.doc.id.startsWith("int_"))?.source).toMatch(/^interactions\/int_.+\.json$/);
    expect(loaded.evidence).toEqual([exchange.hash]);
    expect((await browser.getExchange(created.slug, exchange.hash))?.entry).toEqual(exchange.entry);

    const renamed = await browser.renameApp(created.slug, "Acme staging");
    expect(renamed.slug).toBe(created.slug);
    const app = (await browser.loadApp(created.slug)).documents.find((d) => d.doc.id.startsWith("app_"))!;
    expect(app.doc.name).toBe("Acme staging");

    await browser.deleteApp(created.slug);
    expect(await browser.listApps()).toEqual([]);
    expect(await browser.listEvidence(created.slug)).toEqual([]);
  });

  it("turns the technology lists of an older copy into Technologies, once", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const hash = source.evidence[0]!;
    const older = documents
      .filter((d) => !d.id.startsWith("tec_"))
      .map((d) => {
        if (d.id.startsWith("app_")) return { ...d, technologies: [{ name: "express" }, { name: "cloudflare", evidence: [hash] }] };
        if (d.id === "ifc_01M8QEDC040000000000000004") return { ...d, technologies: [{ name: "express", version: "4" }] };
        if (d.id === "ctl_01M8QEDC130000000000000013") return { ...Object.fromEntries(Object.entries(d).filter(([k]) => k !== "technologyRef")), technology: "cloudflare" };
        return Object.fromEntries(Object.entries(d).filter(([k]) => k !== "technologyRef"));
      }) as unknown as typeof documents;
    const { slug } = await browser.createApp({ documents: older });
    const loaded = (await browser.loadApp(slug)).documents.map((d) => d.doc);
    for (const doc of loaded) expect(validateDocument(doc).errors, doc.id).toEqual([]);
    const technologies = loaded.filter((d) => d.id.startsWith("tec_"));
    expect(technologies).toHaveLength(2);
    expect(technologies.find((t) => t.name === "express")).toMatchObject({ version: "4", appliesTo: { interfaceRefs: ["ifc_01M8QEDC040000000000000004"] } });
    const cloudflare = technologies.find((t) => t.name === "cloudflare")!;
    expect(cloudflare).toMatchObject({ indicators: [{ evidence: [hash] }] });
    expect(loaded.find((d) => d.id === "ctl_01M8QEDC130000000000000013")).toMatchObject({ technologyRef: cloudflare.id });
    const again = await browser.loadApp(slug);
    expect(again.documents.map((d) => d.doc).filter((d) => d.id.startsWith("tec_")).map((d) => d.id).sort()).toEqual(technologies.map((d) => d.id).sort());
    expect(again.summary.counts.documents).toBe(loaded.length);
  });

  it("gives each copy its own slug, avoiding reserved ones", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const a = await browser.createApp({ documents }, ["acme-store"]);
    const b = await browser.createApp({ documents });
    const c = await browser.createApp({ documents });
    expect([a.slug, b.slug, c.slug]).toEqual(["acme-store-2", "acme-store", "acme-store-3"]);
  });

  it("saves and deletes documents and keeps counts current", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const { slug } = await browser.createApp({ documents });
    const interaction = documents.find((d) => d.id.startsWith("int_"))!;
    await browser.saveDocuments(slug, [{ ...interaction, name: "Renamed" } as WasmsDocument]);
    await browser.deleteDocuments(slug, [documents.find((d) => d.id.startsWith("fnd_"))!.id]);
    const [summary] = await browser.listApps();
    expect(summary!.counts.documents).toBe(documents.length - 1);
    const loaded = await browser.loadApp(slug);
    expect(loaded.documents.find((d) => d.doc.id === interaction.id)?.doc.name).toBe("Renamed");
  });

  it("names a new application without a second write, and keeps the listed name in step with saves", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    const { slug, name } = await browser.createApp({ name: "Staging", documents });
    expect(name).toBe("Staging");
    const stored = (await browser.loadApp(slug)).documents.find((d) => d.doc.id.startsWith("app_"))!;
    expect(stored.doc.name).toBe("Staging");
    await browser.saveDocuments(slug, [{ ...stored.doc, name: "Production" } as WasmsDocument]);
    expect((await browser.listApps())[0]!.name).toBe("Production");
  });

  it("stores settings", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    await browser.setSetting("layout", { a: 1 });
    expect(await browser.getSetting("layout")).toEqual({ a: 1 });
  });

  it("rejects files without an Application", async () => {
    const browser = new BrowserBackend(new IDBFactory());
    await expect(browser.createApp({ documents: documents.filter((d) => !d.id.startsWith("app_")) })).rejects.toThrow(/No Application/);
  });
});

describe("Workspace", () => {
  it("creates in the writable backend with slugs unique across backends", async () => {
    const workspace = new Workspace([new BundledBackend(), new BrowserBackend(new IDBFactory())]);
    // An Application whose own slug matches a bundled example's folder name.
    const docs = (await new BundledBackend().loadApp("graphql-api")).documents.map((d) => (d.doc.id.startsWith("app_") ? { ...d.doc, slug: "graphql-api" } : d.doc));
    const created = await workspace.createApp({ documents: docs as WasmsDocument[] });
    expect(created.slug).toBe("graphql-api-2");
    expect((await workspace.locate(created.slug))?.kind).toBe("browser");
    expect((await workspace.locate("graphql-api"))?.kind).toBe("bundled");
  });
});

describe("file import helpers", () => {
  it("sorts files into documents, exchanges and wire records", () => {
    const out = classifyFiles([
      { path: "a/application.json", json: { id: "app_01M8QEDC000000000000000000", name: "A" } },
      { path: "a/evidence/1.json", json: { $schema: "https://wasms.dev/schemas/0.6/evidence/exchange.json", hash: "sha256:1", entry: {} } },
      { path: "a/wire/2.json", json: { $schema: "https://wasms.dev/schemas/0.6/evidence/wire.json", hash: "sha256:2", protocol: "http/1.1" } },
      { path: "a/notes.json", json: [1, 2] },
      { path: "a/other.json", json: { hello: "world" } },
      { path: "a/package.json", json: { id: "my-package", name: "x" } },
      { path: "a/observation.json", json: { id: "obs_01M8QEDC000000000000000000", stateRef: "st_01M8QEDC000000000000000000" } },
    ]);
    expect(out.documents).toHaveLength(1);
    expect(out.exchanges).toHaveLength(1);
    expect(out.wires).toHaveLength(1);
    expect(out.skipped).toEqual(["a/notes.json", "a/other.json", "a/package.json", "a/observation.json"]);
  });

  it("makes URL-safe slugs", () => {
    expect(slugify("Acme Store — Staging (EU)")).toBe("acme-store-staging-eu");
    expect(slugify("!!!")).toBe("application");
  });
});

describe("splitApplications", () => {
  const split = (...paths: string[]) => splitApplications(paths.map((path) => ({ path }))).map((g) => g.map((f) => f.path));

  it("keeps one application, or loose documents, as one import", () => {
    expect(split("a/application.json", "a/states/x.json", "notes.json")).toEqual([["a/application.json", "a/states/x.json", "notes.json"]]);
    expect(split("x.json", "y.json")).toEqual([["x.json", "y.json"]]);
  });

  it("splits several applications by folder, without mixing similar names", () => {
    expect(split("w/a/application.json", "w/a-2/application.json", "w/a/states/x.json", "w/a-2/states/y.json", "w/stray.json")).toEqual([
      ["w/a/application.json", "w/a/states/x.json"],
      ["w/a-2/application.json", "w/a-2/states/y.json"],
    ]);
  });
});
