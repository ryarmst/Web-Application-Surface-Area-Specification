import { lintGraph, validateDocument } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { SqliteStore } from "@wasms/store";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { initCommand, scopeOf } from "./init.js";

let dir: string;
let out: string[];
const run = async (...args: string[]) => {
  out = [];
  return initCommand(args, (s) => out.push(s));
};

/** Every document must pass its schema, and the graph the error-level lint rules. */
async function check(folder: string) {
  const { graph, problems } = await loadFolder(folder);
  expect(problems).toEqual([]);
  for (const { doc } of graph.documents.values()) expect(validateDocument(doc).errors).toEqual([]);
  expect(lintGraph(graph, { level: "error" })).toEqual([]);
  return graph;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-init-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("writes a model that validates and lints without errors", async () => {
  const folder = join(dir, "shop");
  expect(await run(folder, "--name", "Shop", "--url", "https://Shop.Example.test:443/")).toBe(0);
  expect(out[0]).toBe(`wrote 5 files to ${folder}:`);
  expect((await readdir(folder)).sort()).toEqual(["application.json", "index.md", "interfaces", "states", "target-scopes"]);

  const graph = await check(folder);
  const docs = [...graph.documents.values()].map((d) => d.doc as unknown as Record<string, unknown>);
  const byPrefix = (prefix: string) => docs.find((d) => (d.id as string).startsWith(prefix))!;
  expect(byPrefix("app_")).toMatchObject({ name: "Shop", provenance: { origin: "manual", verified: false } });
  expect(byPrefix("tgt_")).toMatchObject({ name: "Shop REST API", baseUrl: "https://shop.example.test", urlRegex: "^https://shop\\.example\\.test/", excludes: [], applicationRef: byPrefix("app_").id });
  expect(byPrefix("ifc_")).toMatchObject({
    protocol: "rest",
    targetScopeRef: byPrefix("tgt_").id,
    defaultSignatures: { denied: [{ condition: "$statusCode == 403" }], unauthenticated: [{ condition: "$statusCode == 401" }] },
  });
  expect(byPrefix("st_")).toMatchObject({ name: "Anonymous" });
  expect(byPrefix("st_")).not.toHaveProperty("principalRef");
});

it("writes each protocol, with status signatures only where the status says who was refused", async () => {
  for (const protocol of ["rest", "graphql", "soap", "document", "websocket"]) {
    const folder = join(dir, protocol);
    expect(await run(folder, "--name", "Shop", "--url", "https://shop.example.test", "--protocol", protocol)).toBe(0);
    const graph = await check(folder);
    const iface = [...graph.documents.values()].map((d) => d.doc as unknown as Record<string, unknown>).find((d) => d.protocol)!;
    expect(iface.protocol).toBe(protocol);
    expect("defaultSignatures" in iface).toBe(protocol === "rest" || protocol === "document");
    // Nothing that init writes itself is reported, only what a person still has to fill in.
    expect(lintGraph(graph, { level: "scan-ready" }).map((f) => f.rule)).not.toContain("WASMS-L213");
  }
  expect(await run(join(dir, "other"), "--name", "Shop", "--url", "https://shop.example.test", "--protocol", "grpc")).toBe(2);
  expect(out[0]).toMatch(/^Unknown protocol grpc/);
});

it("escapes the address in the pattern, and keeps a base path", () => {
  expect(scopeOf("http://127.0.0.1:8081")).toMatchObject({ baseUrl: "http://127.0.0.1:8081", urlRegex: "^http://127\\.0\\.0\\.1:8081/" });
  const { baseUrl, urlRegex } = scopeOf("https://a.example.test/api/v1.0/");
  expect(baseUrl).toBe("https://a.example.test/api/v1.0");
  const pattern = new RegExp(urlRegex);
  expect(pattern.test("https://a.example.test/api/v1.0/orders")).toBe(true);
  expect(pattern.test("https://a.example.test/api/v1.0?page=2")).toBe(true);
  expect(pattern.test("https://a.example.test/api/v1x0/orders")).toBe(false);
  expect(pattern.test("https://a.example.test/api/v1.01")).toBe(false);
  expect(pattern.test("https://aXexample.test/api/v1.0/")).toBe(false);
  expect(new RegExp(scopeOf("https://a.example.test").urlRegex).test("https://a.example.test.evil.test/")).toBe(false);
});

it("refuses a folder that is not empty, and writes nothing into it", async () => {
  const folder = join(dir, "taken");
  await mkdir(folder);
  await writeFile(join(folder, "notes.txt"), "mine");
  expect(await run(folder, "--name", "Shop", "--url", "https://shop.example.test")).toBe(1);
  expect(out[0]).toMatch(/is not empty/);
  expect(await readdir(folder)).toEqual(["notes.txt"]);

  expect(await run(join(folder, "notes.txt"), "--name", "Shop", "--url", "https://shop.example.test")).toBe(1);
  expect(out[0]).toMatch(/is a file/);

  const empty = join(dir, "empty");
  await mkdir(empty);
  expect(await run(empty, "--name", "Shop", "--url", "https://shop.example.test")).toBe(0);
});

it("refuses addresses that cannot be a base, and missing or unknown options", async () => {
  const folder = join(dir, "bad");
  for (const url of ["shop.example.test", "ftp://shop.example.test", "https://alice:secret@shop.example.test", "https://shop.example.test/?a=1", "https://shop.example.test/#x"]) {
    expect(await run(folder, "--name", "Shop", "--url", url)).toBe(2);
    expect(out[0]).toMatch(/^--url /);
  }
  expect(await run(folder, "--url", "https://shop.example.test")).toBe(2);
  expect(await run(folder, "--name", "Shop")).toBe(2);
  expect(await run("--name", "Shop", "--url", "https://shop.example.test")).toBe(2);
  expect(await run(folder, "--name", "Shop", "--url", "https://shop.example.test", "--slug", "x")).toBe(2);
  expect(out[0]).toMatch(/^Unknown option --slug/);
  expect(await run(folder, "--name")).toBe(2);
  await expect(readdir(folder)).rejects.toThrow();
});

it("creates the application in a store with --store", async () => {
  const folder = join(dir, "shop");
  const storeDir = join(dir, "store");
  expect(await run(folder, "--name", "Shop", "--url", "https://shop.example.test", "--store", storeDir)).toBe(0);
  expect(out.join("\n")).toMatch(/created the application shop in the store /);
  const store = await SqliteStore.open(storeDir);
  try {
    const apps = await store.listApps();
    expect(apps.map((a) => [a.slug, a.name, a.counts.documents])).toEqual([["shop", "Shop", 4]]);
    const id = JSON.parse(await readFile(join(folder, "application.json"), "utf8")).id as string;
    expect((await store.listDocuments("shop")).map((d) => d.document.id)).toContain(id);
  } finally {
    await store.close();
  }

  // A second application of the same folder name is refused by the store; its folder is still written.
  const again = join(dir, "other", "shop");
  expect(await run(again, "--name", "Shop 2", "--url", "https://shop2.example.test", "--store", storeDir)).toBe(1);
  expect(out.join("\n")).toMatch(/The folder was written, but the store was not changed/);
});
