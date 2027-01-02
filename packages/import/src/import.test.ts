import { gzipSync } from "node:zlib";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Graph, hashText, interactionSignature, lintGraph, newId, validateDocument, type AuthScheme, type HarEntry, type Interaction, type Interface, type State, type WasmsDocument } from "@wasms/core";
import { loadEvidence, loadFolder } from "@wasms/core/node";
import { SqliteStore, type Store } from "@wasms/store";
import { EXTENSION, ImportError, MAX_DECODED_BODY, importIntoFolder, importIntoStore, mergeShapes, parseBurpXml, parseHar, planImport, rawToHarEntry, shapeOfValue, type ImportPlan } from "./index.js";

const FIXTURES = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const fixture = (name: string) => readFile(join(FIXTURES, name), "utf8");
const session = async () => parseHar(await fixture("shopfront-session.har"));
const revisit = async () => parseHar(await fixture("shopfront-revisit.har"));
const burp = async () => parseBurpXml(await fixture("shopfront-burp.xml"));

/** The documents after a plan: the earlier ones with the plan's documents in place. */
function after(existing: WasmsDocument[], plan: ImportPlan): WasmsDocument[] {
  const changed = new Map(plan.documents.map((d) => [d.id, d]));
  return [...existing.map((d) => changed.get(d.id) ?? d), ...plan.documents.filter((d) => !existing.some((e) => e.id === d.id))];
}

const named = <T extends { name: string }>(docs: WasmsDocument[], name: string) => docs.find((d) => (d as unknown as T).name === name) as unknown as T | undefined;
const interactions = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("int_")) as Interaction[];
const states = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("st_")) as State[];
const stateName = (docs: WasmsDocument[], id: string) => states(docs).find((s) => s.id === id)?.name;

describe("parsers", () => {
  it("read a HAR file and refuse what is not one", async () => {
    const entries = await session();
    expect(entries).toHaveLength(66);
    expect(entries[0]!.request.url).toBe("http://127.0.0.1:8081/");
    expect(() => parseHar("{}")).toThrow(ImportError);
    expect(() => parseHar("not json")).toThrow(ImportError);
    expect(() => parseHar('{"log":{"entries":[{"request":{}}]}}')).toThrow(/entry 0/);
  });

  it("read a Burp Suite XML export with base64 requests and responses", async () => {
    const entries = await burp();
    expect(entries.map((e) => `${e.request.method} ${new URL(e.request.url).pathname} ${e.response?.status}`)).toEqual([
      "GET /api/orders 200",
      "GET /api/orders/ord_9b22e0f3 200",
      "GET /api/orders/ord_7c1f00a1 404",
      "GET /api/orders/ord_7c1f00a1/invoice 200",
      "POST /api/cart/coupon 422",
      "GET /api/admin/users 403",
    ]);
    const coupon = entries[4]!;
    expect(coupon.request.postData).toMatchObject({ mimeType: "application/json", text: '{"code":"STAFF50"}' });
    expect(coupon.request.cookies?.map((c) => c.name)).toEqual(["sf_sid", "XSRF-TOKEN"]);
    expect(coupon.response?.cookies?.map((c) => c.name)).toEqual(["sf_sid"]);
    expect(JSON.parse(coupon.response!.content!.text!)).toEqual({ error: "invalid_coupon" });
    expect(coupon.startedDateTime).toMatch(/^2026-12-20T/);
    expect(() => parseBurpXml("<other/>")).toThrow(ImportError);
  });

  it("decode chunked and gzip bodies from raw HTTP", () => {
    const body = gzipSync(Buffer.from('{"ok":true}'));
    const chunked = Buffer.concat([Buffer.from(`${body.length.toString(16)}\r\n`), body, Buffer.from("\r\n0\r\n\r\n")]);
    const response = Buffer.concat([Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nContent-Encoding: gzip\r\n\r\n"), chunked]);
    const entry = rawToHarEntry(Buffer.from("POST /x?a=1 HTTP/1.1\r\nHost: h.test\r\nContent-Type: text/plain\r\n\r\nhi"), response, { protocol: "https", host: "h.test", port: "443" });
    expect(entry.request.url).toBe("https://h.test/x?a=1");
    expect(entry.request.postData?.text).toBe("hi");
    expect(entry.response?.content?.text).toBe('{"ok":true}');
  });
});

describe("shapes", () => {
  it("merge samples: missing members are optional, nulls nullable, numbers widen", () => {
    const merged = mergeShapes(shapeOfValue({ a: 1, b: null, c: "x" }), shapeOfValue({ a: 1.5, b: "s" }));
    expect(merged).toEqual({
      kind: "json-object",
      properties: [
        { key: "a", shape: { kind: "number" } },
        { key: "b", shape: { kind: "string" }, presence: "nullable" },
        { key: "c", shape: { kind: "string" }, presence: "optional" },
      ],
    });
    expect(shapeOfValue([{ x: 1 }, { y: true }])).toEqual({
      kind: "json-array",
      items: { shape: { kind: "json-object", properties: [{ key: "x", shape: { kind: "integer" }, presence: "optional" }, { key: "y", shape: { kind: "boolean" }, presence: "optional" }] } },
    });
  });
});

describe("planImport on a shopfront capture", () => {
  let plan: ImportPlan;
  let docs: WasmsDocument[];
  beforeEach(async () => {
    plan = await planImport([], await session(), { format: "har", slug: "shopfront", sourceRef: "shopfront-session.har" });
    docs = plan.documents;
  });

  it("skips static assets and keeps one exchange per request", () => {
    expect(plan.report).toMatchObject({ entries: 66, imported: 59, skipped: { static: 7, other: 0 }, exchanges: 59, unattributed: 0 });
    expect(plan.exchanges.every((e) => !/\/(static|uploads)\//.test(e.entry.request.url))).toBe(true);
    expect(plan.exchanges.every((e) => !e.redactions)).toBe(true);
  });

  it("infers the session cookie, its rotation and the CSRF companion token", () => {
    const [scheme, ...others] = docs.filter((d) => d.id.startsWith("auth_")) as AuthScheme[];
    expect(others).toHaveLength(0);
    expect(scheme).toMatchObject({
      type: "session-cookie",
      sessionIdentifiers: [{ location: "cookie", name: "sf_sid", rotation: "per-response" }],
      companionTokens: [{ name: "XSRF-TOKEN", issuedIn: { location: "cookie", name: "XSRF-TOKEN" }, sendAs: { location: "header", name: "X-XSRF-TOKEN" } }],
      unauthenticatedSignature: [{ condition: "$statusCode == 401" }],
    });
  });

  it("attributes requests to Anonymous and to each user who signed in, following session rotation", () => {
    expect(states(docs).map((s) => s.name).sort()).toEqual(["Anonymous", "alice@shop.test", "bob@shop.test"]);
    expect(plan.report.byState).toEqual({ Anonymous: 20, "alice@shop.test": 26, "bob@shop.test": 13 });
    const alice = states(docs).find((s) => s.name === "alice@shop.test")!;
    expect(alice.principalRef).toMatch(/^prn_/);
    const hashes = (alice.extensions?.[EXTENSION] as { sessionHashes: string[] }).sessionHashes;
    expect(hashes.length).toBeGreaterThan(5);
    expect(hashes.every((h) => /^sha256:[0-9a-f]{64}$/.test(h))).toBe(true);
    // Raw session values never reach the documents.
    const sid = plan.exchanges.flatMap((e) => e.entry.request.cookies ?? []).find((c) => c.name === "sf_sid")!.value;
    expect(JSON.stringify(docs)).not.toContain(sid);
  });

  it("groups requests into Interfaces and Interactions with inferred path templates", () => {
    const ifaces = docs.filter((d) => d.id.startsWith("ifc_")) as Interface[];
    expect(ifaces.map((i) => i.protocol).sort()).toEqual(["document", "rest"]);
    const names = interactions(docs).map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(["GET /api/orders/{orderId}", "GET /api/orders/{orderId}/invoice", "GET /orders/{orderId}", "POST /api/products/{productId}/reviews", "GET /cart", "GET /api/cart"]));
    expect(names.filter((n) => n.startsWith("GET /api/orders/{orderId}"))).toHaveLength(2);
    // One Interaction per signature on each Interface.
    for (const iface of ifaces) {
      const sigs = interactions(docs).filter((i) => i.interfaceRef === iface.id).map((i) => interactionSignature(i));
      expect(new Set(sigs).size).toBe(sigs.length);
    }
    const products = named<Interaction>(docs, "GET /api/products")!;
    const params = (products.representation as { parameters: Array<{ name: string; presence?: string; shape?: { kind: string; encodings?: string[] } }> }).parameters;
    expect(params.find((p) => p.name === "filter")?.shape).toMatchObject({ kind: "json-object", encodings: ["base64"] });
    expect(params.find((p) => p.name === "cursor")?.presence).toBe("optional");
    const avatar = named<Interaction>(docs, "POST /api/me/avatar")!;
    expect(avatar.representation).toMatchObject({ requestContentType: "multipart/form-data", parameters: [{ name: "avatar", in: "body", shape: { kind: "binary", contentType: "image/svg+xml" } }] });
  });

  it("records Observations with dispositions, response Shapes and evidence", () => {
    const order = named<Interaction>(docs, "GET /api/orders/{orderId}")!;
    const byState = Object.fromEntries((order.observations ?? []).map((o) => [`${stateName(docs, o.stateRef)} ${o.response?.status}`, o]));
    expect(Object.keys(byState).sort()).toEqual(["alice@shop.test 200", "bob@shop.test 200", "bob@shop.test 404"]);
    const other = byState["bob@shop.test 404"]!;
    expect(other).toMatchObject({ disposition: "not-found", inputs: [{ parameter: "orderId", literal: "ord_7c1f00a1" }], provenance: { origin: "observed", verified: false } });
    expect(other.evidence).toHaveLength(1);
    expect(byState["alice@shop.test 200"]!.response?.body?.shape).toMatchObject({ kind: "json-object" });
    const cart = named<Interaction>(docs, "GET /cart")!;
    expect(cart.observations?.find((o) => stateName(docs, o.stateRef) === "Anonymous")).toMatchObject({ disposition: "unauthenticated", response: { status: 302, redirectLocation: "/login?next=%2Fcart" } });
    const login = named<Interaction>(docs, "POST /api/session")!;
    const inputs = login.observations!.flatMap((o) => o.inputs ?? []);
    expect(inputs.some((i) => i.parameter === "email")).toBe(true);
    expect(inputs.some((i) => i.parameter === "password")).toBe(false);
    const hashes = new Set(plan.exchanges.map((e) => e.hash));
    for (const i of interactions(docs)) for (const o of i.observations ?? []) for (const e of o.evidence ?? []) expect(hashes.has(e.ref)).toBe(true);
  });

  it("lints without errors", () => {
    const findings = lintGraph(new Graph(docs), { level: "mapped", evidence: new Set(plan.exchanges.map((e) => e.hash)) });
    expect(findings.filter((f) => f.level === "error")).toEqual([]);
    expect([...new Set(findings.map((f) => f.rule))].sort()).toEqual(["WASMS-L101", "WASMS-L107"]);
  });

  it("changes nothing when the same capture is imported again", async () => {
    const again = await planImport(docs, await session(), { format: "har" });
    expect(again.documents).toEqual([]);
    expect(again.report.observations).toEqual({ created: 0, updated: 0, unchanged: plan.report.observations.created });
  });

  it("matches overlapping traffic to existing Interactions and adds evidence", async () => {
    const next = await planImport(docs, await revisit(), { format: "har" });
    const merged = after(docs, next);
    expect(next.report.unattributed).toBe(0);
    // Every request in the revisit fits an Interaction from the first capture; GET /api/products/{productId} came from Bob's 404.
    expect(next.report.created).toEqual({});
    expect(interactions(merged).length).toBe(interactions(docs).length);
    expect(named<Interaction>(merged, "GET /api/products/{productId}")!.observations!.map((o) => `${stateName(merged, o.stateRef)} ${o.disposition}`)).toEqual(["bob@shop.test not-found", "alice@shop.test allowed"]);
    const mine = named<Interaction>(merged, "GET /api/orders")!.observations!;
    const aliceObs = mine.find((o) => stateName(merged, o.stateRef) === "alice@shop.test")!;
    expect(aliceObs.evidence?.map((e) => e.role)).toEqual(["first", "latest"]);
    expect(mine.find((o) => stateName(merged, o.stateRef) === "Anonymous")).toMatchObject({ disposition: "unauthenticated" });
    expect(lintGraph(new Graph(merged), { level: "error", evidence: new Set([...plan.exchanges, ...next.exchanges].map((e) => e.hash)) })).toEqual([]);
  });

  it("attributes a later capture without a sign-in through the stored session hashes", async () => {
    const next = await planImport(docs, await burp(), { format: "burp" });
    expect(next.report.byState).toEqual({ "bob@shop.test": 6 });
    expect(next.report.created).toEqual({});
    // Each of Bob's requests fits one of his Observations; the Burp exchanges become their latest evidence.
    expect(next.report.observations).toEqual({ created: 0, updated: 6, unchanged: 0 });
  });
});

describe("planImport edge cases", () => {
  it("puts sessions it cannot attribute in an Unattributed State", async () => {
    const plan = await planImport([], await burp(), { format: "burp", name: "Shopfront" });
    expect(plan.report.byState).toEqual({ Unattributed: 6 });
    expect(named<State>(plan.documents, "Unattributed")!.extensions).toBeUndefined();
    expect(plan.documents.find((d) => d.id.startsWith("app_"))).toMatchObject({ name: "Shopfront" });
  });

  it("keeps static assets when asked", async () => {
    const plan = await planImport([], await session(), { format: "har", keepStatic: true });
    expect(plan.report.skipped.static).toBe(0);
    expect(plan.report.imported).toBe(66);
  });

  it("uses an existing model's Target Scopes, Interactions and Auth Schemes", async () => {
    const base = await planImport([], await session(), { format: "har" });
    const me = named<Interaction>(base.documents, "GET /api/me")!;
    const existing = base.documents.filter((d) => d.id !== me.id).map((d) => structuredClone(d));
    const order = named<Interaction>(existing, "GET /api/orders/{orderId}")!;
    (order.representation as { path: string }).path = "/orders/{id}";
    (order.representation as { parameters: Array<{ name: string }> }).parameters[0]!.name = "id";
    const next = await planImport(existing, await revisit(), { format: "har" });
    expect(next.report.created).toEqual({ interaction: 1 });
    expect(named<Interaction>(next.documents, "GET /api/me")!.id).not.toBe(me.id);
    expect(next.documents.some((d) => d.id === order.id)).toBe(true);
    expect(next.documents.filter((d) => d.id.startsWith("auth_") || d.id.startsWith("tgt_"))).toEqual([]);
  });

  it("attributes HTTP Basic requests to the user they name", async () => {
    const entry = (path: string, auth?: string): HarEntry => ({
      startedDateTime: "2026-12-20T10:00:00.000Z",
      request: { method: "GET", url: `https://basic.test${path}`, headers: auth ? [{ name: "Authorization", value: `Basic ${Buffer.from(auth).toString("base64")}` }] : [] },
      response: { status: auth ? 200 : 401, headers: [{ name: "Content-Type", value: "application/json" }], content: { mimeType: "application/json", text: "{}" } },
    });
    const plan = await planImport([], [entry("/api/me", "carol:pw"), entry("/api/me")], { format: "har" });
    expect(plan.report.byState).toEqual({ carol: 1, Anonymous: 1 });
    expect(plan.documents.find((d) => d.id.startsWith("auth_"))).toMatchObject({ type: "basic" });
  });

  it("leaves out a redirect that only adds or removes a slash at the end", async () => {
    const entry = (path: string, status: number, location?: string): HarEntry => ({
      startedDateTime: "2026-12-20T10:00:00.000Z",
      request: { method: "GET", url: `https://slash.test${path}`, headers: [] },
      response: { status, headers: [{ name: "Content-Type", value: "text/html" }, ...(location ? [{ name: "Location", value: location }] : [])], content: { mimeType: "text/html", text: "<p>x</p>" } },
    });
    const plan = await planImport([], [
      entry("/profile", 307, "/profile/"),
      entry("/profile/", 200),
      entry("/list/", 308, "https://slash.test/list"),
      entry("/list", 200),
      // These say something: another page, another query, another host.
      entry("/old", 302, "/new"),
      entry("/search?q=1", 302, "/search/?q=2"),
      entry("/away", 302, "https://other.test/away/"),
    ], { format: "har" });
    expect(plan.report).toMatchObject({ imported: 5, skipped: { static: 0, other: 2 } });
    expect(plan.report.notes.join(" ")).toMatch(/Skipped 2 redirects that only add or remove a slash at the end, such as \/profile, \/list\//);
    const observed = plan.documents.filter((d) => d.id.startsWith("int_")).map((d) => [(d as Interaction).name, (d as Interaction).observations?.map((o) => o.disposition)]);
    expect(observed).toEqual(expect.arrayContaining([["GET /profile", ["allowed"]], ["GET /list", ["allowed"]], ["GET /old", ["redirected"]]]));
  });

  it("keeps a redirect that adds a slash and sets a cookie, since a session may start with it", async () => {
    const entry = (method: string, path: string, status: number, response: Record<string, string> = {}, cookie?: string): HarEntry => ({
      startedDateTime: "2026-12-20T10:00:00.000Z",
      request: { method, url: `https://slash.test${path}`, headers: cookie ? [{ name: "Cookie", value: cookie }] : [] },
      response: { status, headers: [{ name: "Content-Type", value: "text/html" }, ...Object.entries(response).map(([name, value]) => ({ name, value }))], content: { mimeType: "text/html", text: "<p>x</p>" } },
    });
    const entries = (setCookie: Record<string, string>) => [
      entry("POST", "/login", 302, { Location: "/login/", ...setCookie }),
      entry("GET", "/login/", 200, {}, "sid=abc123def456"),
      entry("GET", "/api/me", 200, {}, "sid=abc123def456"),
    ];
    const schemes = (plan: Awaited<ReturnType<typeof planImport>>) => plan.documents.filter((d) => d.id.startsWith("auth_")).map((d) => (d as { name?: string }).name);
    const withCookie = await planImport([], entries({ "Set-Cookie": "sid=abc123def456; Path=/; HttpOnly" }), { format: "har" });
    expect(withCookie.report).toMatchObject({ imported: 3, skipped: { other: 0 } });
    expect(schemes(withCookie)).toEqual([expect.stringContaining("sid")]);
    // Without the cookie, the same redirect says nothing.
    expect((await planImport([], entries({}), { format: "har" })).report).toMatchObject({ imported: 2, skipped: { other: 1 } });
  });

  it("names what may say who sends the requests that it counts as Anonymous", async () => {
    const entry = (path: string, headers: Record<string, string> = {}): HarEntry => ({
      startedDateTime: "2026-12-20T10:00:00.000Z",
      request: { method: "GET", url: `https://key.test${path}`, headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
      response: { status: 200, headers: [{ name: "Content-Type", value: "application/json" }], content: { mimeType: "application/json", text: "{}" } },
    });
    const plan = await planImport([], [
      entry("/a", { "X-LL-Key": "K-1", "Idempotency-Key": "1" }),
      entry("/b", { "x-ll-key": "K-2", "X-CSRF-Token": "t" }),
      entry("/c", { "X-LL-Key": "K-1", "Sec-WebSocket-Key": "s" }),
      entry("/d?api_key=q"),
      entry("/e", { Authorization: "Token abc" }),
      entry("/f?key=name"),
    ], { format: "har" });
    expect(plan.report.byState).toEqual({ Anonymous: 6 });
    expect(plan.report.credentials).toEqual([
      { in: "header", name: "X-LL-Key", requests: 3, values: 2, exchange: expect.stringMatching(/^sha256:/) },
      { in: "query", name: "api_key", requests: 1, values: 1, exchange: expect.stringMatching(/^sha256:/) },
      { in: "header", name: "Authorization", requests: 1, values: 1, exchange: expect.stringMatching(/^sha256:/) },
    ]);
    // The recording says whose they are.
    expect((await planImport([], [entry("/a", { "X-LL-Key": "K-1" })], { format: "har", states: ["Bob"] })).report.credentials).toEqual([]);
  });
});

describe("applying an import", () => {
  let dir: string;
  let store: Store;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "wasms-import-"));
    store = await SqliteStore.open(join(dir, "store"));
  });
  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("creates an application in a store as one import changeset, and re-import adds nothing", async () => {
    const first = await importIntoStore(store, "shopfront", await session(), { format: "har", actor: "tester", sourceRef: "shopfront-session.har" });
    expect(first.createdApp).toBe(true);
    expect(first.changeset).toMatchObject({ source: "import", tool: "wasms import har", actor: "tester", status: "applied" });
    const app = (await store.getApp("shopfront"))!;
    expect(app.counts).toMatchObject({ interactions: 32, states: 3, evidence: 59 });
    const again = await importIntoStore(store, "shopfront", await session(), { format: "har" });
    expect(again.changeset).toBeUndefined();
    expect((await store.getApp("shopfront"))!.counts).toEqual(app.counts);
    const more = await importIntoStore(store, "shopfront", await revisit(), { format: "har" });
    expect(more.changeset).toMatchObject({ status: "applied" });
    expect((await store.getApp("shopfront"))!.counts).toMatchObject({ interactions: 32, evidence: 59 + 11 });
  });

  it("holds an import for review with pending", async () => {
    const result = await importIntoStore(store, "shopfront", await session(), { format: "har", pending: true });
    expect(result.changeset?.status).toBe("pending");
    expect((await store.getApp("shopfront"))!.counts).toMatchObject({ interactions: 0, pending: 1 });
    await store.acceptChangeset(result.changeset!.id);
    expect((await store.getApp("shopfront"))!.counts.interactions).toBe(32);
  });

  it("deletes the Interactions that others replace, in a store and in a folder", async () => {
    const entries = (project: string, pages: string[]): HarEntry[] =>
      pages.map((p, i) => ({ startedDateTime: new Date(Date.UTC(2026, 11, 30, project.length, 0, i)).toISOString(), request: { method: "GET", url: `https://pm.test/projects/${project}${p}`, headers: [] }, response: { status: 200, headers: [], content: { mimeType: "text/html", text: project + p } } }));
    const files = [[...entries("shop", ["/issues", "/wiki", "/news"]), ...entries("vault", ["/issues"])], entries("vault", ["/wiki", "/news"])];
    for (const f of files) {
      await importIntoStore(store, "pm", f, { format: "har" });
      await importIntoFolder(join(dir, "pm"), f, { format: "har" });
    }
    const paths = (docs: WasmsDocument[]) => interactions(docs).map((i) => (i.representation as { path: string }).path).sort();
    const expected = ["/projects/{projectId}/issues", "/projects/{projectId}/news", "/projects/{projectId}/wiki"];
    // One without Observations goes away although no other document changes, also from a file with another name.
    const [model] = interactions((await store.listDocuments("pm")).map((d) => d.document)).filter((i) => (i.representation as { path: string }).path === expected[0]);
    const bare = JSON.parse(JSON.stringify({ ...model, id: newId("interaction"), name: "GET /projects/vault/issues", representation: { ...model!.representation, path: "/projects/vault/issues", parameters: undefined }, observations: undefined })) as Interaction;
    await store.apply("pm", { put: [bare] }, { source: "import" });
    const folder = join(dir, "pm", "interactions");
    const mine = (await loadFolder(join(dir, "pm"))).graph.interactions[0]!.id;
    await rename(join(folder, `${mine}.json`), join(folder, "mine.json"));
    const own = (await loadFolder(join(dir, "pm"))).graph.interfaces[0]!.id;
    await writeFile(join(folder, "bare.json"), JSON.stringify({ ...bare, interfaceRef: own }));
    expect((await importIntoStore(store, "pm", files[1]!, { format: "har" })).report.deleted).toEqual({ interaction: 1 });
    expect((await importIntoFolder(join(dir, "pm"), files[1]!, { format: "har" })).report.deleted).toEqual({ interaction: 1 });
    expect((await readdir(folder)).filter((f) => !f.startsWith("int_"))).toEqual([]);
    expect(paths((await store.listDocuments("pm")).map((d) => d.document))).toEqual(expected);
    const { graph, problems } = await loadFolder(join(dir, "pm"));
    expect([problems, paths(graph.all())]).toEqual([[], expected]);
  });

  it("writes and updates an application folder", async () => {
    const out = join(dir, "shopfront");
    const first = await importIntoFolder(out, await session(), { format: "har" });
    expect(first.written).toContain("application.json");
    const { graph } = await loadFolder(out);
    const evidence = await loadEvidence(out);
    expect(evidence.size).toBe(59);
    expect(lintGraph(graph, { level: "error", evidence: new Set(evidence.keys()) })).toEqual([]);
    expect((await importIntoFolder(out, await session(), { format: "har" })).written).toEqual([]);
    const next = await importIntoFolder(out, await revisit(), { format: "har" });
    expect(next.report.observations.updated).toBeGreaterThan(0);
    expect((await loadEvidence(out)).size).toBe(59 + 11);
  });
});

describe("hostile and malformed captures", () => {
  const raw = (head: string, body = Buffer.alloc(0)) => Buffer.concat([Buffer.from(`${head}\r\n\r\n`), body]);
  const base = { protocol: "https", host: "h.test" };

  it("stop at a malformed chunk size", () => {
    for (const size of ["-6", "-4", "zz", ""]) {
      const entry = rawToHarEntry(raw("GET / HTTP/1.1"), raw("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked", Buffer.from(`3\r\nabc\r\n${size}\r\nrest\r\n`)), base);
      expect(entry.response?.content?.text, size).toBe("abc");
    }
  });

  it("keep a compressed body that decodes to too much as it was sent", () => {
    const bomb = gzipSync(Buffer.alloc(MAX_DECODED_BODY + 1));
    const entry = rawToHarEntry(raw("GET / HTTP/1.1"), raw("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Type: application/octet-stream", bomb), base);
    expect(entry.response?.bodySize).toBe(bomb.length);
  });

  it("read cookies without a name, and skip requests whose URL cannot be read", async () => {
    const entry = rawToHarEntry(raw("GET / HTTP/1.1"), raw("HTTP/1.1 200 OK\r\nSet-Cookie: justavalue; HttpOnly"), base);
    expect(entry.response?.cookies).toEqual([{ name: "", value: "justavalue", httpOnly: true }]);
    const item = (url: string, request: string) => `<item><url>${url}</url><host>h.test</host><port>443</port><protocol>https</protocol><request base64="false">${request}</request></item>`;
    const entries = parseBurpXml(`<items>${item("https://h.test/ok", "GET /ok HTTP/1.1")}${item("http://[", "GET http://[ HTTP/1.1")}</items>`);
    const plan = await planImport([], entries, { format: "burp" });
    expect(plan.report).toMatchObject({ imported: 1, skipped: { other: 1 } });
  });

  it("leave out content types that are not media types", async () => {
    const entry = (path: string, type: string, body?: string): HarEntry => ({
      startedDateTime: "2026-12-20T10:00:00.000Z",
      request: { method: body ? "POST" : "GET", url: `https://odd.test/api${path}`, headers: [{ name: "Content-Type", value: type }], ...(body ? { postData: { mimeType: type, text: body } } : {}) },
      response: { status: 200, headers: [{ name: "Content-Type", value: type }], content: { mimeType: type, text: "{}" } },
    });
    const plan = await planImport([], [entry("/a", "utf-8"), entry("/b", "*/*"), entry("/c", "json", '{"a":1}')], { format: "har" });
    expect(plan.documents.flatMap((d) => validateDocument(d).errors)).toEqual([]);
    expect(interactions(plan.documents)).toHaveLength(3);
    expect(JSON.stringify(plan.documents)).not.toMatch(/"(responseContentType|contentType)"/);
    // A JSON body still needs its media type.
    expect(named<Interaction>(plan.documents, "POST /api/c")!.representation).toMatchObject({ requestContentType: "application/json" });
  });
});

describe("sessions that begin before sign-in", () => {
  const SID = "sid-000000000001";
  const JSON_TYPE = { name: "Content-Type", value: "application/json" };
  let second = 0;
  const entry = (method: string, path: string, options: { cookie?: string; sets?: string; status?: number; body?: string } = {}): HarEntry => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 20, 10, 0, second++)).toISOString(),
    request: {
      method,
      url: `https://pre.test${path}`,
      headers: [...(options.cookie ? [{ name: "Cookie", value: `PHPSESSID=${options.cookie}` }] : []), ...(options.body ? [JSON_TYPE] : [])],
      ...(options.body ? { postData: { mimeType: "application/json", text: options.body } } : {}),
    },
    response: { status: options.status ?? 200, headers: [JSON_TYPE, ...(options.sets ? [{ name: "Set-Cookie", value: `PHPSESSID=${options.sets}; HttpOnly` }] : [])], content: { mimeType: "application/json", text: "{}" } },
  });
  const hashesOf = (docs: WasmsDocument[], name: string) => (states(docs).find((s) => s.name === name)?.extensions?.[EXTENSION] as { sessionHashes?: string[] } | undefined)?.sessionHashes ?? [];
  const login = (user: string) => JSON.stringify({ username: user, password: "pw" });

  it("a session kept across sign-in belongs to the user from then on, and to Anonymous before", async () => {
    const entries = [
      entry("GET", "/api/start", { sets: SID }),
      entry("GET", "/api/catalog", { cookie: SID }),
      entry("POST", "/api/login", { cookie: SID, status: 302, body: login("alice") }),
      entry("GET", "/api/me", { cookie: SID }),
    ];
    const plan = await planImport([], entries, { format: "har" });
    expect(plan.report.byState).toEqual({ Anonymous: 3, alice: 1 });
    expect(hashesOf(plan.documents, "Anonymous")).toEqual([]);
    expect(hashesOf(plan.documents, "alice")).toHaveLength(1);
    const later = await planImport(plan.documents, [entry("GET", "/api/me", { cookie: SID })], { format: "har" });
    expect(later.report.byState).toEqual({ alice: 1 });
  });

  it("a session whose sign-in is not recognised is Unattributed, never Anonymous", async () => {
    const entries = [
      entry("GET", "/api/start", { sets: SID }),
      entry("GET", "/api/sso/callback", { cookie: SID, sets: "sid-000000000002" }),
      entry("GET", "/api/me", { cookie: "sid-000000000002" }),
    ];
    const plan = await planImport([], entries, { format: "har" });
    expect(plan.report.byState).toEqual({ Anonymous: 1, Unattributed: 2 });
    expect(hashesOf(plan.documents, "Anonymous")).toEqual([]);
  });

  it("a session taken over by another sign-in is kept for one user only", async () => {
    const first = await planImport([], [entry("GET", "/api/start", { sets: SID }), entry("POST", "/api/login", { cookie: SID, status: 302, body: login("alice") }), entry("GET", "/api/me", { cookie: SID })], { format: "har" });
    const docs = first.documents;
    const second = await planImport(docs, [entry("POST", "/api/login", { cookie: SID, status: 302, body: login("bob") }), entry("GET", "/api/me", { cookie: SID })], { format: "har" });
    const merged = after(docs, second);
    expect(second.report.byState).toEqual({ alice: 1, bob: 1 });
    expect(hashesOf(merged, "alice")).toEqual([]);
    expect(hashesOf(merged, "bob")).toHaveLength(1);
  });
});

describe("States named by the recording", () => {
  const HTML = { name: "Content-Type", value: "text/html; charset=utf-8" };
  let second = 0;
  const page = (method: string, path: string, options: { cookie?: string; sets?: string; status?: number; form?: string; token?: string; html?: string; location?: string } = {}): HarEntry => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 29, 10, 0, second++)).toISOString(),
    request: {
      method,
      url: `https://pages.test${path}`,
      headers: [...(options.cookie ? [{ name: "Cookie", value: `_app=${options.cookie}` }] : []), ...(options.token ? [{ name: "X-CSRF-Token", value: options.token }] : [])],
      ...(options.form ? { postData: { mimeType: "application/x-www-form-urlencoded", text: options.form } } : {}),
    },
    response: { status: options.status ?? 200, headers: [HTML, ...(options.location ? [{ name: "Location", value: options.location }] : []), ...(options.sets ? [{ name: "Set-Cookie", value: `_app=${options.sets}; path=/; HttpOnly; SameSite=Lax` }] : [])], content: { mimeType: "text/html", text: options.html ?? "<p>page</p>" } },
  });
  const all = (entries: HarEntry[], state: string) => ({ format: "har" as const, states: entries.map(() => state) });
  const visitor = [page("GET", "/", { sets: "visitor-1" }), page("GET", "/about", { cookie: "visitor-1", sets: "visitor-2" }), page("GET", "/news", { cookie: "visitor-2" })];
  const max = [
    page("GET", "/login", { sets: "before-1" }),
    page("POST", "/login", { cookie: "before-1", sets: "max-1", status: 302, form: "username=max&password=pw" }),
    page("GET", "/my", { cookie: "max-1" }),
    page("GET", "/api/none"),
  ];

  it("keeps a visitor's session with Anonymous, and a user's with the State of that name", async () => {
    // Without the names, the later requests of the visitor could be anyone's.
    expect((await planImport([], visitor, { format: "har" })).report.byState).toEqual({ Anonymous: 1, Unattributed: 2 });
    const first = await planImport([], visitor, all(visitor, "Anonymous"));
    expect(first.report).toMatchObject({ byState: { Anonymous: 3 }, unattributed: 0 });
    const second = await planImport(first.documents, max, all(max, "Manager"));
    // The sign-in itself was sent by someone who was not signed in yet.
    expect(second.report.byState).toEqual({ Anonymous: 2, Manager: 2 });
    const docs = after(first.documents, second);
    const manager = states(docs).find((s) => s.name === "Manager")!;
    expect(docs.find((d) => d.id === manager.principalRef)).toMatchObject({ username: "max" });
    // The session is known from now on, with a name and without one.
    const later = [page("GET", "/my", { cookie: "max-1" }), page("POST", "/login", { cookie: "max-1", sets: "max-2", status: 302, form: "username=max&password=pw" })];
    expect((await planImport(docs, later, { format: "har" })).report.byState).toEqual({ Manager: 2 });
    expect((await planImport(docs, later, all(later, "manager"))).report.byState).toEqual({ Manager: 2 });
    expect((await planImport(docs, max, all(max, "Manager"))).report.observations).toMatchObject({ created: 0 });
  });

  it("takes a State's name as it is, whatever words are in it", async () => {
    const entries = [page("GET", "/", { sets: "s-1" }), page("GET", "/my", { cookie: "s-1" })];
    const by = async (name: string, docs: WasmsDocument[] = []) => (await planImport(docs, entries, all(entries, name))).report.byState;
    for (const name of ["Manager", "Public API user", "GuestAdmin", "Logged out by admin"]) expect(await by(name)).toEqual({ [name]: 2 });
    for (const name of ["Anonymous", "anonymous", "Logged out", "logged-out", "Unauthenticated", "Guest", "public"]) expect(await by(name), name).toEqual({ Anonymous: 2 });

    // Requests without a session do not go to such a State either.
    const first = await planImport([], entries, all(entries, "Public API user"));
    const later = [page("GET", "/news")];
    expect((await planImport(first.documents, later, { format: "har" })).report.byState).toEqual({ Anonymous: 1 });

    // The model's own States come first: a visitor under another name, and an account called Guest.
    const named = (name: string, principalRef?: string) =>
      first.documents.map((d) => {
        if (!d.id.startsWith("st_")) return d;
        const { extensions: _e, authSchemeRef: _a, ...state } = structuredClone(d) as State & { authSchemeRef?: string };
        return { ...state, name, ...(principalRef ? { principalRef } : {}) } as unknown as WasmsDocument;
      });
    expect(await by("Anonymous visitor", named("Anonymous visitor"))).toEqual({ "Anonymous visitor": 2 });
    expect((await planImport(named("Anonymous visitor"), later, { format: "har" })).report.byState).toEqual({ "Anonymous visitor": 1 });
    expect(await by("guest", named("Guest", newId("principal")))).toEqual({ Guest: 2 });
  });

  it.each([
    ["spaces around the equals signs", '<meta name = "csrf-token" content = "token123456">'],
    ["a value without quotes", '<input type="hidden" name="authenticity_token" value=token123456>'],
    ["no quotes, and the value first", "<input value=token123456 name=authenticity_token type=hidden>"],
    ["single quotes over lines", "<input type='hidden'\n  value = 'token123456'\n  name = 'authenticity_token'/>"],
    ["capitals", '<META NAME="CSRF-Token" CONTENT="token123456">'],
    ["another token before it", '<input name="csrf_token_id" value="something-else"><input name="csrf_token" value="token123456">'],
  ])("writes a pattern that finds the token again: %s", async (_, html) => {
    const entries = [...max, page("GET", "/new", { cookie: "max-1", html }), page("POST", "/posts", { cookie: "max-1", token: "token123456" })].map((e, i) => ({ ...e, startedDateTime: new Date(Date.UTC(2026, 11, 30, 10, 0, i)).toISOString() }));
    const scheme = (await planImport([], entries, all(entries, "Max"))).documents.find((d) => d.id.startsWith("auth_")) as AuthScheme;
    expect(new RegExp(scheme.companionTokens![0]!.issuedIn!.regex!).exec(html)?.[1]).toBe("token123456");
  });

  it("does not give a State the sessions that were issued before it signed in", async () => {
    // before-1 is replaced before anything sends it.
    const entries = [page("GET", "/", { sets: "before-1" }), page("GET", "/login", { sets: "before-2" }), page("POST", "/login", { cookie: "before-2", sets: "max-1", status: 302, form: "username=max&password=pw" }), page("GET", "/my", { cookie: "max-1" })];
    const plan = await planImport([], entries, all(entries, "Manager"));
    const manager = states(plan.documents).find((s) => s.name === "Manager")!;
    expect((manager.extensions!["x-wasms-import"] as { sessionHashes: string[] }).sessionHashes).toEqual([await hashText("max-1")]);
  });

  it("reads cookie attributes from a cookie that is set, not from one that is cleared", async () => {
    for (const cleared of ["_app=; path=/", "_app=x; path=/; Max-Age=0", "_app=x; path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]) {
      const first = { ...page("GET", "/"), startedDateTime: "2026-12-29T09:00:00.000Z" };
      first.response!.headers.push({ name: "Set-Cookie", value: cleared });
      const scheme = (await planImport([], [first, ...max], all([first, ...max], "Max"))).documents.find((d) => d.id.startsWith("auth_")) as AuthScheme;
      expect(scheme.sessionIdentifiers![0]!.cookie, cleared).toEqual({ sameSite: "lax", secure: false, httpOnly: true, path: "/" });
    }
  });

  it("finds a token in a multipart field that has a type of its own", async () => {
    const form = page("GET", "/new", { cookie: "max-1", html: '<input type="hidden" name="authenticity_token" value="token-in-the-page">' });
    const upload = page("POST", "/files", { cookie: "max-1", status: 302 });
    const body = ['--b', 'Content-Disposition: form-data; name="authenticity_token"', "Content-Type: text/plain; charset=UTF-8", "", "token-in-the-page", "--b--", ""].join("\r\n");
    upload.request.postData = { mimeType: "multipart/form-data; boundary=b", text: body };
    const entries = [...max, form, upload];
    const scheme = (await planImport([], entries, all(entries, "Max"))).documents.find((d) => d.id.startsWith("auth_")) as AuthScheme;
    expect(scheme.companionTokens).toMatchObject([{ sendAs: { location: "body", name: "authenticity_token" } }]);
  });

  it("uses the State that an earlier import named after the user", async () => {
    const first = await planImport([], max, { format: "har" });
    const again = [page("GET", "/login", { sets: "b-2" }), page("POST", "/login", { cookie: "b-2", sets: "max-9", status: 302, form: "username=max&password=pw" }), page("GET", "/my", { cookie: "max-9" })];
    const plan = await planImport(first.documents, again, all(again, "Manager"));
    expect(states(after(first.documents, plan)).map((s) => s.name).sort()).toEqual(["Anonymous", "max"]);
  });

  /** "State: method path" of every Observation, for the requests that a State sent. */
  const sentBy = (docs: WasmsDocument[]) => interactions(docs).flatMap((i) => i.observations!.map((o) => `${(docs.find((d) => d.id === o.stateRef) as State).name}: ${i.name}`)).sort();
  const signIn = (user: string, options: { cookie?: string; sets?: string; location?: string }) => page("POST", "/login", { ...options, status: 302, form: `username=${user}&password=pw` });

  it("keeps the requests of a session that began before the recording, when the State signs in again", async () => {
    const entries = [
      page("GET", "/admin", { cookie: "old-1" }),
      page("POST", "/admin/users", { cookie: "old-1", sets: "old-2", status: 302, form: "a=1" }),
      page("GET", "/admin/users", { cookie: "old-2" }),
      page("POST", "/logout", { cookie: "old-2", sets: "out-1", status: 302 }),
      page("GET", "/login", { cookie: "out-1" }),
      page("GET", "/about"),
      signIn("max", { cookie: "out-1", sets: "max-1" }),
      page("GET", "/my", { cookie: "max-1" }),
    ];
    const plan = await planImport([], entries, all(entries, "Manager"));
    expect(sentBy(plan.documents)).toEqual([
      "Anonymous: GET /about",
      "Anonymous: GET /login",
      "Anonymous: POST /login",
      "Manager: GET /admin",
      "Manager: GET /admin/users",
      "Manager: GET /my",
      "Manager: POST /admin/users",
      "Manager: POST /logout",
    ]);
  });

  it("uses the State named after the user for a later capture of its session without the sign-in", async () => {
    const first = await planImport([], max, { format: "har" });
    const later = [page("GET", "/my/2", { cookie: "max-1" })];
    const plan = await planImport(first.documents, later, all(later, "Manager"));
    expect(plan.report.byState).toEqual({ max: 1 });
    const docs = after(first.documents, plan);
    expect(states(docs).map((s) => s.name).sort()).toEqual(["Anonymous", "max"]);
    // The session stays known.
    expect((await planImport(docs, later, { format: "har" })).report.byState).toEqual({ max: 1 });
    // A State that has the name is used, as before.
    const named = [...docs, { ...structuredClone(states(docs)[0]!), id: newId("state"), name: "Manager" } as WasmsDocument];
    expect((await planImport(named, later, all(later, "Manager"))).report.byState).toEqual({ Manager: 1 });
  });

  /** A model with the State "Manager", whose user is max, and the State "bob". */
  const managerAndBob = async () => {
    const docs = (await planImport([], max, all(max, "Manager"))).documents;
    const bob = [signIn("bob", { sets: "bob-0" }), page("GET", "/my/bob", { cookie: "bob-0" })];
    return { documents: after(docs, await planImport(docs, bob, { format: "har" })) };
  };

  it("recognises a sign-out by its address, however that is written", async () => {
    for (const path of ["/users/sign_out", "/logout", "/sign-off", "/logout_all"]) {
      const entries = [page("GET", "/admin", { cookie: "old-1" }), page("GET", path, { cookie: "old-1", sets: "out-1", status: 302 }), page("GET", "/about", { cookie: "out-1" }), signIn("max", { cookie: "out-1", sets: "max-1" }), page("GET", "/my", { cookie: "max-1" })];
      expect((await planImport([], entries, all(entries, "Manager"))).report.byState, path).toEqual({ Manager: 3, Anonymous: 2 });
    }
  });

  it("keeps the State of a user who signs in with a name that the model does not know, and says so", async () => {
    const first = await planImport([], max, all(max, "Manager"));
    // Only a name for people to read, as in examples/graphql-api.
    const readable = structuredClone(first.documents);
    const principal = readable.find((d) => d.id.startsWith("prn_")) as { name: string; username?: string };
    principal.name = "Max (manager)";
    delete principal.username;
    for (const [docs, user] of [[readable, "max"], [first.documents, "max@pages.test"]] as const) {
      const again = [signIn(user, { sets: "max-3", location: "/my" }), page("GET", "/my/3", { cookie: "max-3" }), page("GET", "/api/3")];
      const plan = await planImport(docs, again, all(again, "Manager"));
      expect(plan.report.byState).toEqual({ Anonymous: 1, Manager: 2 });
      expect(plan.report.notes).toEqual([expect.stringContaining(`"Manager" signs in as ${user}: refused, or a name that the model does not know.`)]);
      expect(after(docs, plan).filter((d) => d.id.startsWith("prn_"))).toHaveLength(1);
    }
  });

  it("does not take a refused sign-in for one", async () => {
    const { documents } = await managerAndBob();
    for (const [docs, user] of [[documents, "bob"], [documents, "nobody"], [[], "nobody"]] as const) {
      const entries = [
        signIn("max", { sets: "max-4", location: "/my" }),
        page("GET", "/my", { cookie: "max-4" }),
        signIn(user, { cookie: "max-4", sets: "max-5", location: "https://pages.test/login?error=1" }),
        page("GET", "/login?error=1", { cookie: "max-5" }),
        page("GET", "/my/5", { cookie: "max-5" }),
      ];
      const plan = await planImport(docs, entries, all(entries, "Manager"));
      expect(plan.report.byState).toEqual({ Anonymous: 1, Manager: 4 });
      expect(plan.report.notes.filter((n) => n.includes(`signs in as ${user}: refused`))).toHaveLength(1);
      const merged = after([...docs], plan);
      const manager = states(merged).find((s) => s.name === "Manager")!;
      expect((merged.find((d) => d.id === manager.principalRef) as { username?: string }).username).toBe("max");
      expect(merged.some((d) => d.id.startsWith("prn_") && (d as { username?: string }).username === "nobody")).toBe(false);
    }
  });

  /** Imports a recording, and gives how many requests each State got, the user of each, and the report's notes on recordings. */
  const imported = async (docs: WasmsDocument[], recorded: HarEntry[], name?: string) => {
    const entries = recorded.map((e) => ({ ...e, startedDateTime: new Date(Date.UTC(2026, 11, 30, 10, 0, second++)).toISOString() }));
    const plan = await planImport(docs, entries, name ? all(entries, name) : { format: "har" });
    const merged = after([...docs], plan);
    const users = Object.fromEntries(states(merged).flatMap((s) => (s.principalRef ? [[s.name, (merged.find((d) => d.id === s.principalRef) as { username?: string }).username]] : [])));
    return { docs: merged, byState: plan.report.byState, users, notes: plan.report.notes.filter((n) => n.startsWith("The recording of")) };
  };
  const FORM = '<form action="/login" method="post"><input type="hidden" name="t"><input name="username"><input name="password" type="password"></form>';
  /** Opens the sign-in page, signs in and opens a page. */
  const visitAndSignIn = (user: string, id: string) => [page("GET", "/login", { sets: `${id}-v`, html: FORM }), signIn(user, { cookie: `${id}-v`, sets: `${id}-s`, location: "/my" }), page("GET", "/my", { cookie: `${id}-s` })];
  /** The three ways to refuse a password: back to the form, to a sign-in page at another address, or the form again at once. */
  const refusals = (user: string, cookie: string, sets: string) => [
    [signIn(user, { cookie, sets, location: "/login?error=1" }), page("GET", "/login?error=1", { cookie: sets, html: FORM })],
    [signIn(user, { cookie, sets, location: "/welcome" }), page("GET", "/welcome", { cookie: sets, html: FORM })],
    [page("POST", "/login", { cookie, sets, form: `username=${user}&password=pw`, html: FORM }), page("GET", "/news", { cookie: sets })],
  ];

  it("counts what a visitor sent before the sign-in that works as Anonymous, also after a refused one", async () => {
    const { docs } = await imported([], visitAndSignIn("max", "a"), "Manager");
    for (const [model, user] of [[[], "wrong"], [docs, "wrong"], [docs, "max"]] as const)
      for (const refused of refusals(user, "b-0", "b-1")) {
        const entries = [page("GET", "/login", { sets: "b-0", html: FORM }), ...refused, signIn("max", { cookie: "b-1", sets: "b-2", location: "/my" }), page("GET", "/my", { cookie: "b-2" })];
        const result = await imported([...model], entries, "Manager");
        expect(result).toMatchObject({ byState: { Anonymous: 4, Manager: 1 }, users: { Manager: "max" } });
        expect(result.docs.filter((d) => d.id.startsWith("prn_"))).toHaveLength(1);
      }
  });

  it("makes no user of a refused sign-in without the name of a State", async () => {
    for (const refused of refusals("wrong", "c-0", "c-1")) {
      const start = [page("GET", "/login", { sets: "c-0", html: FORM }), ...refused];
      // As for any visitor's session, what follows may be signed in in a way that the importer does not know.
      expect(await imported([], start)).toMatchObject({ byState: { Anonymous: 2, Unattributed: 1 }, users: {} });
      const entries = [...start, signIn("max", { cookie: "c-1", sets: "c-2", location: "/my" }), page("GET", "/my", { cookie: "c-2" })];
      expect(await imported([], entries)).toMatchObject({ byState: { Anonymous: 4, max: 1 }, users: { max: "max" } });
    }
  });

  it("knows a sign-in that goes back to the address of the form from a refused one by the page there", async () => {
    const start = [page("GET", "/", { sets: "d-0", html: FORM }), page("POST", "/", { cookie: "d-0", sets: "d-1", status: 302, form: "username=max&password=pw", location: "/" })];
    expect(await imported([], [...start, page("GET", "/", { cookie: "d-1", html: "<h1>Hello max</h1>" })])).toMatchObject({ byState: { Anonymous: 2, max: 1 } });
    expect((await imported([], [...start, page("GET", "/", { cookie: "d-1", html: FORM })])).users).toEqual({});
    // A sign-in page that passes a signed-in user on, and a page with a form for a new password.
    const passedOn = [signIn("max", { sets: "d-2", location: "/login" }), page("GET", "/login", { cookie: "d-2", status: 302, location: "/my" }), page("GET", "/my", { cookie: "d-2", html: '<input type="password" name="new_password">' })];
    expect(await imported([], passedOn)).toMatchObject({ byState: { Anonymous: 1, max: 2 } });
  });

  it("keeps the State when another user's sign-in is answered with the form again", async () => {
    const { docs } = await imported((await imported([], visitAndSignIn("max", "a"), "Manager")).docs, visitAndSignIn("bob", "b"));
    const entries = [page("GET", "/my", { cookie: "a-s" }), page("POST", "/login", { cookie: "a-s", sets: "a-t", form: "username=bob&password=no", html: FORM }), page("GET", "/orders", { cookie: "a-t" })];
    expect(await imported(docs, entries, "Manager")).toMatchObject({ byState: { Manager: 3 }, notes: [expect.stringContaining("signs in as bob: refused")] });
  });

  it("counts what follows a sign-out as Anonymous", async () => {
    const out = page("POST", "/logout", { cookie: "e-s", sets: "out-1", status: 302, location: "/" });
    const visit = [page("GET", "/", { cookie: "out-1", sets: "out-2" }), page("GET", "/about", { cookie: "out-2" }), page("GET", "/news")];
    expect(await imported([], [...visitAndSignIn("max", "e"), out, ...visit], "Manager")).toMatchObject({ byState: { Anonymous: 5, Manager: 2 } });
    // A session from before the recording, and no sign-in at all.
    const { docs, byState } = await imported([], [page("GET", "/my", { cookie: "e-s" }), out, ...visit], "Manager");
    expect(byState).toEqual({ Manager: 2, Anonymous: 3 });
    // The visitor's session is not kept as one of the State.
    expect(await imported(docs, [page("GET", "/x", { cookie: "out-1" }), page("GET", "/y", { cookie: "e-s" })])).toMatchObject({ byState: { Unattributed: 1, Manager: 1 } });
    // The cookie is cleared, and the next one goes to a visitor.
    const cleared = page("GET", "/logout", { cookie: "e-s", status: 302, location: "/" });
    cleared.response!.headers.push({ name: "Set-Cookie", value: "_app=; Path=/; Max-Age=0" });
    const again = [...visitAndSignIn("max", "e"), cleared, ...visitAndSignIn("max", "f")];
    expect(await imported([], again, "Manager")).toMatchObject({ byState: { Anonymous: 4, Manager: 3 } });
    // Without the name of a State, a visitor's session is that of no user.
    expect(await imported([], [...visitAndSignIn("max", "e"), out, ...visit])).toMatchObject({ byState: { Anonymous: 3, max: 2, Unattributed: 2 } });
  });

  it("does not take the page that asks whether to sign out for a sign-out", async () => {
    // As in Redmine, where every answer gives the session a new value.
    const entries = [page("GET", "/my", { cookie: "g-1", sets: "g-2" }), page("GET", "/logout", { cookie: "g-2", sets: "g-3", html: "<form method=post>" }), page("GET", "/orders", { cookie: "g-3", sets: "g-4" }), signIn("max", { cookie: "g-4", sets: "g-5", location: "/my" })];
    expect((await imported([], entries, "Manager")).byState).toEqual({ Manager: 4 });
  });

  it("does not count requests as Anonymous after a sign-in that shows no user name", async () => {
    const entries = [...visitAndSignIn("max", "h"), page("POST", "/logout", { cookie: "h-s", sets: "h-o", status: 302 }), page("GET", "/", { cookie: "h-o" }), page("GET", "/sso/callback?code=1", { cookie: "h-o", status: 302 }), page("GET", "/admin", { cookie: "h-o" }), page("GET", "/admin/2")];
    expect((await imported([], entries, "Manager")).byState).toEqual({ Anonymous: 4, Manager: 4 });
  });

  it("does not let a session of another user decide whose a new State is", async () => {
    const bob = (await imported([], visitAndSignIn("bob", "b"))).docs;
    const stray = page("GET", "/x", { cookie: "b-s" });
    const expected = { byState: { bob: 1, Anonymous: 2, Manager: 1 }, users: { bob: "bob", Manager: "max" }, notes: [expect.stringContaining("with a session of bob")] };
    expect(await imported(bob, [stray, ...visitAndSignIn("max", "a")], "Manager")).toMatchObject(expected);
    const both = (await imported(bob, visitAndSignIn("max", "m"), "Manager")).docs;
    expect(await imported(both, [stray, ...visitAndSignIn("max", "a")], "Manager")).toMatchObject(expected);
    // A new State keeps its first user, and the other one keeps his State.
    const two = [...visitAndSignIn("max", "a"), signIn("bob", { sets: "b-t", location: "/my" }), page("GET", "/orders", { cookie: "b-t" })];
    const result = await imported(bob, two, "Manager");
    expect(result).toMatchObject({ byState: { Anonymous: 2, Manager: 2, bob: 1 }, users: { bob: "bob", Manager: "max" }, notes: [expect.stringContaining("signs in as bob, but the State is that of max")] });
    const plan = await planImport(bob, two, all(two, "Manager"));
    expect((await planImport(after([...bob], plan), two, all(two, "Manager"))).documents).toEqual([]);
  });

  it("goes by the session when a recording holds those of two users, also in a later file", async () => {
    const { documents } = await managerAndBob();
    const mixed = [signIn("bob", { sets: "bob-6" }), page("GET", "/max/1", { cookie: "max-1" }), page("GET", "/bob/1", { cookie: "bob-6" }), page("GET", "/none")];
    const plan = await planImport(documents, mixed, all(mixed, "Manager"));
    const docs = after(documents, plan);
    expect(sentBy(docs)).toEqual(expect.arrayContaining(["Manager: GET /max/{maxId}", "bob: GET /bob/{bobId}", "bob: GET /none"]));
    const later = [page("GET", "/bob/2", { cookie: "bob-6" }), page("GET", "/max/2", { cookie: "max-1" })];
    const next = await planImport(docs, later, all(later, "Manager"));
    expect(next.report.byState).toEqual({ bob: 1, Manager: 1 });
    expect(next.report.notes).toEqual([expect.stringContaining("with a session of bob.")]);
  });

  it("attributes what follows the sign-in of another user to that user, and says so", async () => {
    const first = await managerAndBob();
    const mixed = [page("GET", "/my", { cookie: "max-1" }), signIn("bob", { sets: "bob-1" }), page("GET", "/my/bob", { cookie: "bob-1" }), signIn("max", { sets: "max-2" }), page("GET", "/my/max", { cookie: "max-2" })];
    const plan = await planImport(first.documents, mixed, all(mixed, "Manager"));
    const docs = after(first.documents, plan);
    expect(sentBy(docs)).toEqual(expect.arrayContaining(["bob: GET /my/bob", "Manager: GET /my", "Manager: GET /my/max"]));
    expect(plan.report.notes).toEqual([expect.stringMatching(/"Manager" signs in as bob.* is that of max\./)]);
    const user = (name: string) => (docs.find((d) => d.id === states(docs).find((s) => s.name === name)!.principalRef) as { username?: string }).username;
    expect([user("Manager"), user("bob")]).toEqual(["max", "bob"]);
    expect((await planImport(docs, mixed, all(mixed, "Manager"))).documents).toEqual([]);
    // The same user under a State's name gives no note.
    expect((await planImport(docs, max, all(max, "Manager"))).report.notes).toEqual([]);
  });

  it("reads the domain and path of a cookie as browsers do", async () => {
    const attributes = async (set: string) => {
      const first = page("GET", "/");
      first.response!.headers.push({ name: "Set-Cookie", value: set });
      const entries = [first, page("GET", "/my", { cookie: "s-1" })];
      return ((await planImport([], entries, { format: "har" })).documents.find((d) => d.id.startsWith("auth_")) as AuthScheme).sessionIdentifiers![0]!.cookie;
    };
    expect(await attributes("_app=s-1; Domain=.Pages.test; Path=/App; Secure; HttpOnly; SameSite=Strict")).toEqual({ sameSite: "strict", secure: true, httpOnly: true, domain: "pages.test", path: "/App" });
    expect(await attributes("_app=s-1; Domain=; Path=app; HttpOnly")).toEqual({ sameSite: "unset", secure: false, httpOnly: true });
    // Chromium does the same: the last one of a name counts, also when it is empty or no path.
    expect(await attributes(" _app =s-1; Domain=pages.test; Domain=; Path=/a; Path=b; HttpOnly")).toEqual({ sameSite: "unset", secure: false, httpOnly: true });
  });

  it("gives an Interaction from an earlier import the body type that only postData had", async () => {
    const send = page("POST", "/api/things", { status: 201 });
    send.request.postData = { mimeType: "application/json", text: '{"a":1}' };
    const docs = structuredClone((await planImport([], [send], { format: "har" })).documents);
    const old = interactions(docs)[0]!.representation as { requestContentType?: string; parameters?: unknown };
    delete old.requestContentType;
    delete old.parameters;
    const plan = await planImport(docs, [send], { format: "har" });
    expect(plan.report.created).toEqual({});
    expect(interactions(plan.documents)).toMatchObject([{ id: interactions(docs)[0]!.id, representation: { requestContentType: "application/json", parameters: [{ name: "a", in: "body" }] } }]);
    expect((await planImport(after(docs, plan), [send], { format: "har" })).documents).toEqual([]);
    // Requests with and without a body stay apart, in one capture and in two.
    const bare = page("POST", "/api/things", { status: 201 });
    const without = (await planImport([], [bare], { format: "har" })).documents;
    expect(interactions(after(without, await planImport(without, [send], { format: "har" })))).toHaveLength(2);
    expect(interactions((await planImport([], [bare, send], { format: "har" })).documents)).toHaveLength(2);
  });

  it("finds the anti-CSRF token of a page by its value, also in a later capture", async () => {
    const html = (t: string) => `<meta name="csrf-token" content="${t}" /><form><input type="hidden" name="authenticity_token" value="${t}-form"></form>`;
    const writes = [
      page("GET", "/new", { cookie: "max-1", html: html("tok/en+1==") }),
      page("POST", "/posts", { cookie: "max-1", status: 302, form: new URLSearchParams({ title: "x", authenticity_token: "tok/en+1==-form" }).toString() }),
      page("POST", "/posts/1/like", { cookie: "max-1", token: "tok/en+1==" }),
      page("POST", "/posts/2/like", { cookie: "max-1", token: "tok/en+1==" }),
      page("POST", "/posts/3/like", { cookie: "max-1", token: "made-up-token", status: 422 }),
    ];
    const first = await planImport([], max, all(max, "Max"));
    const scheme = (docs: WasmsDocument[]) => docs.find((d) => d.id.startsWith("auth_")) as AuthScheme;
    expect(scheme(first.documents).sessionIdentifiers).toEqual([{ location: "cookie", name: "_app", rotation: "on-login", cookie: { sameSite: "lax", secure: false, httpOnly: true, path: "/" } }]);
    expect(scheme(first.documents).companionTokens).toBeUndefined();
    const docs = after(first.documents, await planImport(first.documents, writes, all(writes, "Max")));
    const [token, ...others] = scheme(docs).companionTokens!;
    expect(others).toEqual([]);
    expect(token).toMatchObject({ purpose: "csrf", sendAs: { location: "header", name: "X-CSRF-Token" }, alsoAcceptedAs: [{ location: "body", name: "authenticity_token" }] });
    expect(new RegExp(token!.issuedIn!.regex!).exec(html("a+b"))?.[1]).toBe("a+b");
    // A longer name that starts the same is another one, as in Spring's pages.
    const spring = '<meta name="_csrf_header" content="X-CSRF-TOKEN"/><meta name="_csrf" content="spring-token"/>';
    const sends = [page("GET", "/s", { cookie: "max-1", html: spring }), page("POST", "/s", { cookie: "max-1", token: "spring-token" })];
    const fromSpring = scheme(after(first.documents, await planImport(first.documents, sends, all(sends, "Max")))).companionTokens![0]!;
    expect(new RegExp(fromSpring.issuedIn!.regex!).exec(spring)?.[1]).toBe("spring-token");
    expect(validateDocument(scheme(docs)).valid).toBe(true);
    // One that a person has reviewed is left as it is.
    const reviewed = structuredClone(first.documents);
    scheme(reviewed).provenance!.verified = true;
    expect(scheme(after(reviewed, await planImport(reviewed, writes, all(writes, "Max")))).companionTokens).toBeUndefined();
  });

  it("keeps editing and deleting at one address apart, and uses discriminators that the model has", async () => {
    const form = (path: string, body: string) => page("POST", path, { cookie: "max-1", status: 302, form: body });
    const writes = [form("/issues/1", "_method=patch&title=a"), form("/issues/1", "_method=delete"), form("/issues/2", "_method=DELETE"), form("/issues", "title=b")];
    const first = await planImport([], writes, { format: "har" });
    const summary = (docs: WasmsDocument[]) => interactions(docs).map((i) => [i.name, i.safety, i.observations!.length]);
    expect(summary(first.documents)).toEqual([
      ["POST /issues/{issueId} (_method=patch)", "state-changing", 1],
      ["POST /issues/{issueId} (_method=delete)", "destructive", 1],
      ["POST /issues", "state-changing", 1],
    ]);
    expect(interactions(first.documents).every((i) => validateDocument(i).valid && i.protocol === "document")).toBe(true);
    expect(lintGraph(new Graph(first.documents)).filter((r) => r.level === "error")).toEqual([]);
    expect(await planImport(first.documents, writes, { format: "har" })).toMatchObject({ documents: [] });

    const docs = structuredClone(first.documents);
    const save = interactions(docs)[2]!;
    Object.assign(save.representation, { path: "/index.php", discriminator: { in: "query", nameOrPath: "action", value: "save" } });
    const next = await planImport(docs, [form("/index.php?action=save", "title=c"), form("/index.php?action=other", "title=c")], { format: "har" });
    expect(interactions(next.documents).map((i) => [i.id === save.id, i.name])).toEqual([[true, save.name], [false, "POST /index.php"]]);
  });
});

describe("words in paths that are values", () => {
  let clock = 0;
  const page = (path: string, state = 200, method = "GET"): HarEntry => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 30, 12, 0, clock++)).toISOString(),
    request: { method, url: `https://pm.test${path}`, headers: [] },
    response: { status: state, headers: [{ name: "Content-Type", value: "text/html" }], content: { mimeType: "text/html", text: `<p>${path}</p>` } },
  });
  const under = (project: string, pages = ["", "/issues", "/wiki", "/news", "/settings"]) => pages.map((p) => page(`/projects/${project}${p}`));
  const run = async (docs: WasmsDocument[], entries: HarEntry[], state = "Ada") => {
    const plan = await planImport(docs, entries, { format: "har", states: entries.map(() => state) });
    return { plan, docs: after(docs, plan).filter((d) => !plan.deleted.includes(d.id)) };
  };
  const pathsOf = (docs: WasmsDocument[]) => interactions(docs).map((i) => `${(i.representation as { method: string }).method} ${(i.representation as { path: string }).path}`).sort();
  const at = (docs: WasmsDocument[], path: string) => interactions(docs).find((i) => (i.representation as { path: string }).path === path)!;

  it("become one parameter when their pages are the same, with Observations for each", async () => {
    const { plan, docs } = await run([], [...under("shop"), ...under("vault"), page("/projects/new"), page("/projects/shop/issues/7"), page("/projects/vault/issues", 403)]);
    expect(pathsOf(docs)).toEqual(["GET /projects/new", "GET /projects/{projectId}", "GET /projects/{projectId}/issues", "GET /projects/{projectId}/issues/{issueId}", "GET /projects/{projectId}/news", "GET /projects/{projectId}/settings", "GET /projects/{projectId}/wiki"]);
    const issues = at(docs, "/projects/{projectId}/issues");
    expect(issues.name).toBe("GET /projects/{projectId}/issues");
    expect(issues.representation).toMatchObject({ parameters: [{ name: "projectId", in: "path", presence: "required", shape: { kind: "string" } }] });
    expect(issues.observations!.map((o) => [o.name, o.disposition, o.inputs])).toEqual([
      ["Ada, 200 (shop)", "allowed", [{ parameter: "projectId", literal: "shop" }]],
      ["Ada, 200 (vault)", "allowed", [{ parameter: "projectId", literal: "vault" }]],
      ["Ada, 403 (vault)", "denied", [{ parameter: "projectId", literal: "vault" }]],
    ]);
    expect(plan.report.notes.join()).toContain("read shop, vault as values of one parameter");
    for (const d of docs) expect(validateDocument(d).errors ?? []).toEqual([]);
    expect(lintGraph(new Graph(docs)).filter((f) => f.severity === "error")).toEqual([]);
  });

  it("stay apart when they are sections, versions, or have little in common", async () => {
    const paths = [
      ...["issues", "news", "users"].flatMap((c) => ["", "/new", "/1", "/1/edit", "/search", "/export"].map((p) => `/${c}${p}`)),
      ...["v1", "v2"].flatMap((v) => ["/users", "/orders", "/carts", "/items", "/coupons", "/reports"].map((p) => `/rpc/${v}${p}`)),
      ...["shop", "blog"].flatMap((c) => ["/posts", "/users", "/theme"].map((p) => `/admin/${c}${p}`)),
      ...["me", "ada"].flatMap((c) => ["/orders", "/carts", "/items", "/news"].map((p) => `/accounts/${c}${p}`)),
      "/projects/shop/issues", "/projects/shop/wiki", "/projects/vault/issues", "/projects/vault/wiki",
    ];
    const { plan, docs } = await run([], paths.map((p) => page(p)));
    expect(pathsOf(docs).filter((p) => /\{(?!new|issue|user)/.test(p))).toEqual([]);
    expect(plan.report.notes.join()).not.toContain("values of one parameter");
  });

  it("combine what earlier imports made, with everything that refers to it", async () => {
    const first = await run([], [...under("shop"), page("/projects/vault", 403), page("/projects/vault/issues", 403)], "Rita");
    expect(pathsOf(first.docs)).toContain("GET /projects/shop/issues");
    const gone = at(first.docs, "/projects/vault/issues");
    const observation = gone.observations![0]!.id;
    const workflow = { $schema: "https://wasms.dev/schemas/0.6/core/workflow.json", id: newId("workflow"), applicationRef: first.docs.find((d) => d.id.startsWith("app_"))!.id, name: "Look", steps: [{ id: "look", interactionRef: gone.id }] } as unknown as WasmsDocument;
    const second = await run([...first.docs, workflow], under("vault"));
    expect(second.plan.deleted).toHaveLength(2);
    expect(second.plan.deleted).toContain(gone.id);
    expect(second.plan.report.deleted).toEqual({ interaction: 2 });
    const issues = at(second.docs, "/projects/{projectId}/issues");
    expect(issues.id).toBe(at(first.docs, "/projects/shop/issues").id);
    expect(issues.observations!.map((o) => o.name)).toEqual(["Rita, 200 (shop)", "Rita, 403 (vault)", "Ada, 200 (vault)"]);
    expect(issues.observations!.map((o) => o.id)).toContain(observation);
    expect(second.docs.find((d) => d.id === workflow.id)).toMatchObject({ steps: [{ interactionRef: issues.id }] });
    expect(new Graph(second.docs).problems).toEqual([]);
    // Once known, a word needs no more evidence, and the same traffic changes nothing.
    const again = await run(second.docs, under("vault"));
    expect([again.plan.documents, again.plan.deleted]).toEqual([[], []]);
    const third = await run(second.docs, [page("/projects/attic/issues"), page("/projects/overview")]);
    expect(pathsOf(third.docs).filter((p) => !pathsOf(second.docs).includes(p))).toEqual(["GET /projects/overview"]);
  });

  it("keep references valid when two of them become one", async () => {
    const first = await run([], [...under("shop"), page("/projects/vault", 403), page("/projects/vault/issues", 403), page("/login")], "Rita");
    const [shop, vault, login] = ["/projects/shop/issues", "/projects/vault/issues", "/login"].map((p) => at(first.docs, p).id) as [string, string, string];
    const control = {
      $schema: "https://wasms.dev/schemas/0.6/core/control.json",
      id: newId("control"),
      applicationRef: first.docs.find((d) => d.id.startsWith("app_"))!.id,
      name: "Limit",
      description: `Seen on ${vault}.`,
      type: "rate-limiter",
      appliesTo: { interactionRefs: [vault, login, shop] },
      provenance: { origin: "observed", verified: false, confidence: 0.5 },
    } as unknown as WasmsDocument;
    expect(validateDocument(control).errors ?? []).toEqual([]);
    const second = await run([...first.docs, control], under("vault"));
    const after = second.docs.find((d) => d.id === control.id)!;
    expect(after).toMatchObject({ description: `Seen on ${shop}.`, appliesTo: { interactionRefs: [shop, login] } });
    expect(validateDocument(after).errors ?? []).toEqual([]);
  });

  it("keep their Observations apart from those of ids and of unknown names", async () => {
    const { docs } = await run([], [...under("shop"), ...under("vault"), page("/projects/vault/issues", 404)]);
    const { docs: later } = await run(docs, [page("/projects/1/issues"), page("/projects/no-such/issues", 404)]);
    const seen = (d: WasmsDocument[]) => at(d, "/projects/{projectId}/issues").observations!.map((o) => `${o.response!.status} ${o.inputs![0]!.literal}`);
    expect(seen(later)).toEqual(["200 shop", "200 vault", "404 vault", "200 1", "404 no-such"]);
    // In one capture as well, whatever comes first.
    const one = await run([], [page("/projects/1/issues"), ...under("shop"), ...under("vault")]);
    expect(seen(one.docs).sort()).toEqual(["200 1", "200 shop", "200 vault"]);
    expect((await run(later, [page("/projects/1/issues"), page("/projects/no-such/issues", 404)])).docs.length).toBe(later.length);
  });

  it("do not change what somebody has verified, and are named once", async () => {
    const first = await run([], [...under("shop"), ...under("vault")]);
    const issues = at(first.docs, "/projects/{projectId}/issues");
    issues.provenance = { ...issues.provenance!, verified: true };
    const before = structuredClone(issues.representation);
    // Two boards with the same pages show that their names are values too, one level further down.
    const boards = ["general", "support"].flatMap((b) => ["/topics", "/members", "/feeds"].map((p) => page(`/projects/shop/boards/${b}${p}`)));
    const second = await run(first.docs, boards.slice(0, 3));
    const third = await run(second.docs, [...boards.slice(3), page("/projects/attic/issues?page=2")]);
    expect(at(third.docs, "/projects/{projectId}/boards/{boardId}/topics").observations!.map((o) => o.name)).toEqual(["Ada, 200 (shop, general)", "Ada, 200 (shop, support)"]);
    expect(at(second.docs, "/projects/{projectId}/issues").representation).toEqual(before);
  });

  it("join a verified Interaction without changing its parameters", async () => {
    const first = await run([], [page("/projects/1/issues?page=2"), ...under("shop")]);
    const issues = at(first.docs, "/projects/{projectId}/issues");
    issues.provenance = { ...issues.provenance!, verified: true };
    const before = structuredClone(issues.representation);
    const second = await run(first.docs, under("vault"));
    const after = at(second.docs, "/projects/{projectId}/issues");
    expect(second.plan.deleted).toEqual([at(first.docs, "/projects/shop/issues").id]);
    expect(after.observations!.map((o) => o.name)).toEqual(["Ada, 200", "Ada, 200 (shop)", "Ada, 200 (vault)"]);
    expect(after.representation).toEqual(before);
  });

  it("combine an Interaction without Observations", async () => {
    const first = await run([], [...under("shop"), ...under("vault")]);
    const issues = at(first.docs, "/projects/{projectId}/issues");
    const bare = { ...structuredClone(issues), id: newId("interaction"), name: "GET /projects/vault/issues", representation: { ...issues.representation, path: "/projects/vault/issues", parameters: undefined }, observations: undefined } as unknown as Interaction;
    const next = await run([...first.docs, JSON.parse(JSON.stringify(bare)) as Interaction], [page("/login")]);
    expect(next.plan.deleted).toEqual([bare.id]);
    expect(at(next.docs, "/projects/{projectId}/issues")).toEqual(issues);
  });

  it("leave an Interaction alone that somebody has worked on", async () => {
    const { docs } = await run([], under("shop"));
    const mine = at(docs, "/projects/shop/issues") as Interaction & { name: string };
    mine.name = "Issues of the shop";
    const next = await run(docs, [...under("vault"), page("/projects/shop/issues")]);
    expect(at(next.docs, "/projects/shop/issues")).toMatchObject({ id: mine.id, name: "Issues of the shop" });
    expect(at(next.docs, "/projects/{projectId}/issues").observations!.map((o) => o.name)).toEqual(["Ada, 200 (vault)"]);
    expect(next.plan.report.notes.join()).toContain("somebody has worked on it");
  });

  it("are no ids, unless the server knows no such thing", async () => {
    const { docs } = await run([], [page("/issues/7"), page("/issues/gantt"), page("/issues/no-such", 404)]);
    expect(pathsOf(docs)).toEqual(["GET /issues/gantt", "GET /issues/{issueId}"]);
    const later = await run(docs, [page("/issues/calendar"), page("/issues/8")]);
    expect(pathsOf(later.docs)).toEqual(["GET /issues/calendar", "GET /issues/gantt", "GET /issues/{issueId}"]);
    // A template that somebody wrote takes any value.
    const issue = at(docs, "/issues/{issueId}");
    issue.provenance = { ...issue.provenance!, source: "wasms import openapi" };
    expect(pathsOf((await run(docs, [page("/issues/calendar")])).docs)).toEqual(["GET /issues/gantt", "GET /issues/{issueId}"]);
  });
});
