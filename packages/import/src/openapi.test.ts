import { mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Graph, interactionSignature, lintGraph, validateDocument, verifyGraph, type AuthScheme, type Exchange, type HttpParameter, type Interaction, type ShapeDocument, type WasmsDocument } from "@wasms/core";
import { loadEvidence, loadFolder } from "@wasms/core/node";
import { SqliteStore, type Store } from "@wasms/store";
import { stringify } from "yaml";
import {
  ImportError,
  OPENAPI_EXTENSION,
  OPENAPI_SOURCE,
  exportOpenApi,
  importIntoFolder,
  importIntoStore,
  importOpenApiIntoFolder,
  importOpenApiIntoStore,
  parseHar,
  parseOpenApi,
  planOpenApi,
  type OpenApiDocument,
  type OpenApiExtension,
  type OpenApiPlan,
} from "./index.js";

const FIXTURES = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const fixture = (name: string) => readFile(join(FIXTURES, name), "utf8");
const bookshop = async () => parseOpenApi(await fixture("bookshop.openapi.yaml"));
const shopfront = async () => parseOpenApi(await fixture("shopfront.openapi.json"));

function after(existing: WasmsDocument[], plan: OpenApiPlan): WasmsDocument[] {
  const changed = new Map(plan.documents.map((d) => [d.id, d]));
  return [...existing.map((d) => changed.get(d.id) ?? d), ...plan.documents.filter((d) => !existing.some((e) => e.id === d.id))];
}
const interactions = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("int_")) as Interaction[];
const byOp = (docs: WasmsDocument[], operationId: string) => interactions(docs).find((i) => (i.representation as { operationId?: string }).operationId === operationId)!;
const params = (i: Interaction) => (i.representation as { parameters?: HttpParameter[] }).parameters ?? [];

/** Operations of an OpenAPI document as comparable lines: parameters (path-level and referenced ones resolved), body types, responses, security. */
function operations(doc: Record<string, unknown>): string[] {
  type Param = { name: string; in: string; required?: boolean; $ref?: string };
  const components = (doc.components ?? {}) as { parameters?: Record<string, Param> };
  const resolve = (p: Param) => (p.$ref ? components.parameters![p.$ref.split("/").at(-1)!]! : p);
  const out: string[] = [];
  for (const [path, item] of Object.entries(doc.paths as Record<string, Record<string, unknown>>))
    for (const [method, value] of Object.entries(item)) {
      if (method === "servers" || method === "parameters") continue;
      const op = value as Record<string, unknown>;
      const all = [...((item.parameters as Param[] | undefined) ?? []), ...((op.parameters as Param[] | undefined) ?? [])].map(resolve);
      const parameters = all.filter((p) => !(p.in === "header" && /^(accept|content-type|authorization)$/i.test(p.name))).map((p) => `${p.in}:${p.name}${p.required ? "!" : ""}`).sort();
      const body = op.requestBody as { content: Record<string, unknown> } | undefined;
      out.push(`${method.toUpperCase()} ${path} ${op.operationId} [${parameters.join(",")}] body=${Object.keys(body?.content ?? {}).join(",")} responses=${Object.keys(op.responses as object).join(",")} security=${JSON.stringify(op.security ?? doc.security ?? null)}`);
    }
  return out.sort();
}

describe("parseOpenApi", () => {
  it("reads OpenAPI 3.0 YAML and 3.1 JSON and refuses other documents", async () => {
    expect((await bookshop()).openapi).toBe("3.0.3");
    expect((await shopfront()).openapi).toBe("3.1.0");
    expect(() => parseOpenApi('{"swagger":"2.0","paths":{}}')).toThrow(/Swagger 2.0 is not supported/);
    expect(() => parseOpenApi("openapi: 4.0.0\npaths: {}\n")).toThrow(ImportError);
    expect(() => parseOpenApi("openapi: 3.1.0\ninfo: {title: x}\n")).toThrow(/no paths/);
    expect(() => parseOpenApi("{ not json")).toThrow(ImportError);
  });
});

describe("planOpenApi", () => {
  it("documents an API: Interactions, Shapes and Auth Schemes, all origin documented", async () => {
    const plan = planOpenApi([], await bookshop(), { slug: "books", sourceRef: "bookshop.openapi.yaml" });
    expect(plan.report).toMatchObject({ operations: 6, matched: 0, created: { application: 1, "target-scope": 1, interface: 1, interaction: 6, "auth-scheme": 2, shape: 1 } });
    for (const doc of plan.documents) {
      expect(validateDocument(doc).errors, doc.id).toEqual([]);
      expect((doc as { provenance: { origin: string; verified: boolean; source: string } }).provenance).toMatchObject({ origin: "documented", verified: false, source: OPENAPI_SOURCE });
    }
    const graph = new Graph(plan.documents);
    expect(lintGraph(graph, { level: "mapped" }).filter((f) => f.level !== "scan-ready")).toEqual([]);
    expect(graph.targetScopes[0]).toMatchObject({ baseUrl: "https://books.example.test/api/v2", hostname: "books.example.test", tls: true });
    expect(graph.application).toMatchObject({ name: "Bookshop", slug: "books", extensions: { [OPENAPI_EXTENSION]: { version: "2.4.0" } } });

    const list = byOp(plan.documents, "listBooks");
    expect(list).toMatchObject({ name: "List books", description: "Books in the catalogue, a page at a time.", group: "Books", safety: "safe" });
    expect(list.representation).toMatchObject({ method: "GET", path: "/books", responseContentType: "application/json" });
    // The referenced Limit parameter is resolved; the Accept header is one OpenAPI says to ignore.
    expect(params(list).map((p) => `${p.in}:${p.name}:${p.presence}:${p.shape?.kind}`)).toEqual(["query:limit:optional:integer", "query:genre:optional:enum"]);
    expect(params(list)[0]).toMatchObject({ description: "Page size.", shape: { minimum: 1, maximum: 100 } });
    const ext = list.extensions![OPENAPI_EXTENSION] as OpenApiExtension;
    expect(ext.security).toEqual([]);
    const page = ext.responses![0]!;
    expect(page).toMatchObject({ status: "200", contentType: "application/json" });
    // Responses keep inline copies of component schemas; a recursive one stops at a standalone Shape.
    const book = page.body!.shape!.properties!.find((p) => p.key === "items")!.shape!.items!.shape!;
    expect(book.properties!.map((p) => `${p.key}:${p.presence}`)).toEqual([
      "title:required",
      "authorId:required",
      "genre:optional",
      "published:optional",
      "id:required",
      "createdAt:required",
      "price:optional",
      "series:optional",
    ]);
    const series = graph.shapes[0] as ShapeDocument;
    expect(series).toMatchObject({ name: "Series", kind: "json-object" });
    expect(series.properties!.find((p) => p.key === "continues")).toMatchObject({ shapeRef: series.id, presence: "optional" });
    expect(page.body!.shape!.properties!.find((p) => p.key === "nextCursor")).toMatchObject({ presence: "optional", shape: { kind: "string" } });

    // Request bodies: top-level members as body parameters, from the JSON media type; formats and secrets.
    const create = byOp(plan.documents, "createBook");
    expect(create.representation).toMatchObject({ method: "POST", requestContentType: "application/json" });
    expect(params(create).map((p) => `${p.name}:${p.bodyPath}:${p.presence}:${p.shape?.kind}`)).toEqual(["title:/title:required:string", "authorId:/authorId:required:uuid", "genre:/genre:optional:enum", "published:/published:optional:datetime"]);
    expect((create.extensions![OPENAPI_EXTENSION] as OpenApiExtension).otherRequestTypes).toEqual(["application/x-www-form-urlencoded"]);
    const password = byOp(plan.documents, "changePassword");
    expect(params(password).map((p) => p.shape?.tracking)).toEqual(["secret", "secret"]);
    const order = byOp(plan.documents, "placeOrder");
    expect(params(order).find((p) => p.name === "Idempotency-Key")).toMatchObject({ in: "header", presence: "required" });
    expect(params(order).find((p) => p.name === "payment")!.shape!.properties!.map((p) => `${p.key}:${p.presence}`)).toEqual(["token:optional", "code:optional"]);
    expect(plan.report.notes.some((n) => /oneOf of objects/.test(n))).toBe(true);
    expect(byOp(plan.documents, "deleteBook").extensions![OPENAPI_EXTENSION]).toMatchObject({ deprecated: true });

    // Security schemes: bearer and an API key header; 401s give the bearer scheme an unauthenticated signature.
    const schemes = graph.authSchemes;
    expect(schemes.map((s) => `${s.name}:${s.type}:${s.sessionIdentifiers![0]!.location}:${s.sessionIdentifiers![0]!.name}`).sort()).toEqual(["apiKey:api-key:header:X-Api-Key", "bearerAuth:bearer-token:header:Authorization"]);
    expect(schemes.find((s) => s.type === "bearer-token")!.unauthenticatedSignature).toEqual([{ condition: "$statusCode == 401" }]);
    expect(graph.interfaces[0]!.authSchemeRefs).toHaveLength(2);
    expect((order.extensions![OPENAPI_EXTENSION] as OpenApiExtension).security).toHaveLength(2);
  });

  it("changes nothing when the same spec is imported again", async () => {
    const spec = await bookshop();
    const first = planOpenApi([], spec, { slug: "books" });
    const again = planOpenApi(first.documents, spec, { slug: "books" });
    expect(again.documents).toEqual([]);
    expect(again.report.matched).toBe(0);
  });

  it("refreshes what an earlier import of the spec wrote, keeping ids and Observations", async () => {
    const spec = await bookshop();
    const first = planOpenApi([], spec, { slug: "books" });
    const list = byOp(first.documents, "listBooks");
    list.observations = [{ id: "obs_01MAAEYQF1HT0CSYGZJ9V7RW1W", stateRef: "st_01MAAEYQF1HT0CSYGZJ9V7RW1X", disposition: "allowed" }];
    const changed = structuredClone(spec) as OpenApiDocument & { paths: Record<string, Record<string, Record<string, unknown>>> };
    changed.paths["/books"]!.get!.summary = "Browse books";
    const again = planOpenApi(first.documents, changed, { slug: "books" });
    expect(again.report.updated).toEqual({ interaction: 1 });
    expect(again.documents[0]).toMatchObject({ id: list.id, name: "Browse books", observations: list.observations });
  });

  it("needs a base URL for a spec whose servers are relative", async () => {
    const spec = parseOpenApi(stringify({ openapi: "3.1.0", info: { title: "R", version: "1" }, servers: [{ url: "/v1" }], paths: { "/ping": { get: { responses: { 200: { description: "ok" } } } } } }));
    expect(() => planOpenApi([], spec)).toThrow(/relative: give --base-url/);
    const plan = planOpenApi([], spec, { baseUrl: "https://r.test/v1" });
    expect(new Graph(plan.documents).targetScopes[0]!.baseUrl).toBe("https://r.test/v1");
    expect(interactions(plan.documents)[0]!.representation).toMatchObject({ path: "/ping" });
  });
});

describe("OpenAPI over a model built from traffic", () => {
  it("matches Interactions by signature, adds what the spec knows and records the corroboration", async () => {
    const entries = parseHar(await fixture("shopfront-session.har"));
    const dir = await mkdtemp(join(tmpdir(), "wasms-openapi-"));
    const store = await SqliteStore.open(join(dir, "store"));
    try {
      await importIntoStore(store, "shop", entries, { format: "har", sourceRef: "shopfront-session.har" });
      const traffic = (await store.listDocuments("shop")).map((d) => d.document);
      const plan = planOpenApi(traffic, await shopfront(), { sourceRef: "shopfront.openapi.json" });
      // Every operation but PUT /cart/items/{sku}, which the capture never used, is already in the model.
      expect(plan.report.operations).toBe(18);
      expect(plan.report.matched).toBe(17);
      expect(plan.report.created).toEqual({ interaction: 1 });
      const docs = after(traffic, plan);
      expect(interactions(docs)).toHaveLength(interactions(traffic).length + 1);
      const getOrder = interactions(docs).find((i) => i.name === "GET /api/orders/{orderId}")!;
      // The traffic's name and template stay; the spec adds a description, an operationId and its responses.
      expect(getOrder).toMatchObject({ description: "Get an order", representation: { path: "/orders/{orderId}", operationId: "getOrder" } });
      expect(getOrder.provenance).toMatchObject({ origin: "observed", source: "wasms import har", corroboratedBy: [{ origin: "documented", source: OPENAPI_SOURCE, sourceRef: "shopfront.openapi.json" }] });
      expect(getOrder.observations?.length).toBeGreaterThan(0);
      // The inferred session-cookie scheme is the spec's apiKey cookie: matched, not duplicated.
      const schemes = docs.filter((d) => d.id.startsWith("auth_")) as AuthScheme[];
      expect(schemes).toHaveLength(1);
      expect(schemes[0]!.provenance?.corroboratedBy?.[0]?.source).toBe(OPENAPI_SOURCE);
      // Documented query parameters the capture never sent are added.
      const products = interactions(docs).find((i) => i.name === "GET /api/products")!;
      expect(params(products).map((p) => `${p.in}:${p.name}`)).toEqual(expect.arrayContaining(["query:filter", "query:limit", "query:cursor"]));
      expect(params(products).find((p) => p.name === "filter")!.description).toBe("Base64-encoded JSON filter.");
      for (const doc of plan.documents) expect(validateDocument(doc).errors, doc.id).toEqual([]);

      // Through the store: one import changeset; a second import changes nothing.
      const result = await importOpenApiIntoStore(store, "shop", await shopfront(), { sourceRef: "shopfront.openapi.json" });
      expect(result.changeset).toMatchObject({ source: "import", tool: OPENAPI_SOURCE, status: "applied" });
      expect((await importOpenApiIntoStore(store, "shop", await shopfront())).changeset).toBeUndefined();

      // The documented Interactions with traffic are now corroborated: verification marks them.
      const graph = new Graph((await store.listDocuments("shop")).map((d) => d.document));
      const exchanges = new Map<string, Exchange>();
      for (const h of await store.listEvidence("shop")) exchanges.set(h, (await store.getExchange("shop", h))!);
      const { report } = verifyGraph(graph, { exchanges });
      const corroborated = report.verified.filter((f) => f.rule === "corroboration").map((f) => f.id);
      expect(corroborated).toContain(getOrder.id);
      expect(corroborated).not.toContain(interactions(docs).find((i) => i.name === "Change quantity")!.id);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("exportOpenApi", () => {
  it("round-trips a spec: import, export, import the export, export again", async () => {
    const spec = await bookshop();
    const first = planOpenApi([], spec, { slug: "books" });
    const exported = exportOpenApi(new Graph(first.documents));
    expect(exported.report.operations).toBe(6);
    expect(exported.report.leftOut).toEqual([]);
    expect(exported.document).toMatchObject({ openapi: "3.1.0", info: { title: "Bookshop", version: "2.4.0" }, servers: [{ url: "https://books.example.test/api/v2" }] });
    // What the spec said survives: operations, parameters, bodies, responses and security.
    expect(operations(exported.document)).toEqual(operations(spec as unknown as Record<string, unknown>));
    const components = exported.document.components as { securitySchemes: Record<string, unknown>; schemas: Record<string, unknown> };
    expect(components.securitySchemes).toMatchObject({ bearerAuth: { type: "http", scheme: "bearer" }, apiKey: { type: "apiKey", in: "header", name: "X-Api-Key" } });
    expect(Object.keys(components.schemas)).toEqual(["Series"]);

    // The export, imported into an empty model, gives the same Interactions; its export is the same document.
    const second = planOpenApi([], exported.document as OpenApiDocument, { slug: "books" });
    const sig = (docs: WasmsDocument[]) => interactions(docs).map((i) => `${interactionSignature(i)} ${params(i).map((p) => `${p.in}:${p.name}:${p.presence}:${p.shape?.kind ?? p.shapeRef?.slice(0, 4)}`).join(",")}`).sort();
    expect(sig(second.documents)).toEqual(sig(first.documents));
    const again = exportOpenApi(new Graph(second.documents)).document;
    expect({ ...again, info: { ...(again.info as object), description: "" } }).toEqual({ ...exported.document, info: { ...(exported.document.info as object), description: "" } });
  });

  it("exports the shopfront spec over its traffic model with observed and documented responses", async () => {
    const entries = parseHar(await fixture("shopfront-session.har"));
    const dir = await mkdtemp(join(tmpdir(), "wasms-openapi-"));
    try {
      const { importIntoFolder } = await import("./index.js");
      await importIntoFolder(join(dir, "shop"), entries, { format: "har" });
      await importOpenApiIntoFolder(join(dir, "shop"), await shopfront(), { sourceRef: "shopfront.openapi.json" });
      const { graph } = await loadFolder(join(dir, "shop"));
      const { document, report } = exportOpenApi(graph);
      const paths = document.paths as Record<string, Record<string, { responses: Record<string, { description: string }>; operationId: string }>>;
      expect(paths["/orders/{orderId}"]!.get!.operationId).toBe("getOrder");
      // Documented responses first; statuses only the traffic showed are added from Observations.
      expect(paths["/orders/{orderId}"]!.get!.responses["200"]!.description).toBe("The order");
      expect(paths["/admin/users"]!.get!.responses["403"]!.description).toMatch(/^Observed \(denied\)/);
      expect(report.leftOut.some((l) => /document Interactions have no OpenAPI form/.test(l.reason))).toBe(true);
      expect(report.leftOut.some((l) => /States: OpenAPI has no place/.test(l.reason))).toBe(true);
      expect((await loadEvidence(join(dir, "shop"))).size).toBe(59);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("exports the REST Interactions of every example and lists what it leaves out", async () => {
    const results: Record<string, { operations: number; left: number }> = {};
    for (const name of ["simple-spa", "oauth-flow", "graphql-api", "soap-service"]) {
      const { graph } = await loadFolder(join(EXAMPLES, name));
      const { document, report } = exportOpenApi(graph);
      results[name] = { operations: report.operations, left: report.leftOut.filter((l) => l.id?.startsWith("int_")).length };
      // The export is itself an OpenAPI document the importer reads.
      if (report.operations) expect(planOpenApi([], parseOpenApi(JSON.stringify(document))).report.operations).toBe(report.operations);
    }
    expect(results).toEqual({
      "simple-spa": { operations: 7, left: 1 }, // the home page is a document Interaction
      // Three document Interactions; two token grants share POST /oauth2/token, so one is written without its discriminator and one is left out.
      "oauth-flow": { operations: 2, left: 5 },
      "graphql-api": { operations: 0, left: 4 }, // three GraphQL operations, and a webhook that the application sends
      "soap-service": { operations: 0, left: 2 },
    });
    const { graph } = await loadFolder(join(EXAMPLES, "simple-spa"));
    const login = (exportOpenApi(graph).document.paths as Record<string, Record<string, { security: unknown[]; responses: Record<string, unknown> }>>)["/auth/login"]!.post!;
    // Anonymous visitors are allowed to sign in: authentication is optional for it.
    expect(login.security).toContainEqual({});
    expect(Object.keys(login.responses)).toEqual(["200", "401", "429"]);
  });
});

describe("in a store", () => {
  let dir: string;
  let store: Store;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "wasms-openapi-store-"));
    store = await SqliteStore.open(join(dir, "store"));
  });
  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("creates an application, or queues the import for review", async () => {
    const created = await importOpenApiIntoStore(store, "books", await bookshop(), { actor: "tester" });
    expect(created).toMatchObject({ createdApp: true, changeset: { source: "import", tool: OPENAPI_SOURCE, actor: "tester", status: "applied" } });
    const queued = await importOpenApiIntoStore(store, "books2", await bookshop(), { pending: true });
    expect(queued.changeset?.status).toBe("pending");
    expect((await store.listDocuments("books2")).map((d) => d.document.id.slice(0, 3))).toEqual(["app"]);
  });

  it("keeps one file for each document of a folder whose files have other names", async () => {
    const shop = join(dir, "shop");
    const har = parseHar(await fixture("shopfront-session.har"));
    await importIntoFolder(shop, har, { format: "har" });
    const folder = join(shop, "interactions");
    const [a, b, c, d] = await readdir(folder);
    await mkdir(join(folder, "auth"));
    await rename(join(folder, a!), join(folder, "auth", "login.json"));
    // Each of the next three is in the file named after the following one.
    const turn = async () => {
      await rename(join(folder, b!), join(folder, "x"));
      await rename(join(folder, d!), join(folder, b!));
      await rename(join(folder, c!), join(folder, d!));
      await rename(join(folder, "x"), join(folder, c!));
    };
    await turn();
    const load = async () => {
      const { graph, problems, files } = await loadFolder(shop);
      expect([...problems, ...graph.problems]).toEqual([]);
      expect(files).toHaveLength(graph.documents.size);
      return [...graph.documents.keys()].sort();
    };
    const before = await load();
    const { report } = await importOpenApiIntoFolder(shop, await shopfront());
    const imported = await load();
    expect(report.created).toEqual({ interaction: 1 });
    expect(imported.filter((id) => !before.includes(id))).toHaveLength(1);
    expect(imported).toEqual(expect.arrayContaining(before));
    // The same for an import of traffic.
    await turn();
    await importIntoFolder(shop, parseHar(await fixture("shopfront-revisit.har")), { format: "har" });
    expect(await load()).toEqual(expect.arrayContaining(imported));
  });
});

describe("specs as they are found", () => {
  const spec = (over: object): OpenApiDocument => ({ openapi: "3.1.0", info: { title: "T", version: "1" }, servers: [{ url: "https://t.test/api" }], paths: {}, ...over }) as unknown as OpenApiDocument;
  const ok = { responses: { "200": { description: "ok" } } };
  const valid = (docs: WasmsDocument[]) => expect(docs.flatMap((d) => validateDocument(d).errors)).toEqual([]);

  it("imports wildcard media types", () => {
    const object = { type: "object", properties: { a: { type: "string" } } };
    const { documents, report } = planOpenApi([], spec({
      paths: {
        "/any": { post: { operationId: "any", requestBody: { required: true, content: { "*/*": { schema: object } } }, responses: { "200": { description: "ok", content: { "*/*": { schema: object } } } } } },
        "/image": { put: { operationId: "image", requestBody: { content: { "image/*": { schema: { type: "string", format: "binary" } } } }, ...ok } },
      },
    }));
    valid(documents);
    expect(byOp(documents, "any").representation).toMatchObject({ requestContentType: "application/json" });
    expect(byOp(documents, "any").representation).not.toHaveProperty("responseContentType");
    expect(byOp(documents, "image").representation).toMatchObject({ requestContentType: "application/octet-stream" });
    expect(report.notes.join("\n")).toMatch(/\*\/\*/);
    // The spec's own media type survives an export.
    const exported = exportOpenApi(new Graph(documents)).document as { paths: Record<string, { post: { responses: Record<string, { content: object }>; requestBody: { content: object } } }> };
    expect(Object.keys(exported.paths["/any"]!.post.responses["200"]!.content)).toEqual(["*/*"]);
    expect(Object.keys(exported.paths["/any"]!.post.requestBody.content)).toEqual(["application/json", "*/*"]);
  });

  it("imports a body that is not an object as one parameter, and exports it back", () => {
    const list = { type: "array", items: { type: "string" } };
    const { documents } = planOpenApi([], spec({ paths: { "/tags": { put: { operationId: "tags", requestBody: { required: true, content: { "application/json": { schema: list } } }, ...ok } } } }));
    valid(documents);
    expect(params(byOp(documents, "tags"))).toEqual([{ name: "body", in: "body", presence: "required", shape: { kind: "json-array", items: { shape: { kind: "string" } } } }]);
    const paths = exportOpenApi(new Graph(documents)).document.paths as Record<string, { put: { requestBody: object } }>;
    expect(paths["/tags"]!.put.requestBody).toEqual({ required: true, content: { "application/json": { schema: list } } });
  });

  it("asks for a base URL when a server variable has no default", () => {
    expect(() => planOpenApi([], spec({ servers: [{ url: "https://{env}.t.test/api" }] }))).toThrow(/variables without defaults/);
    expect(() => planOpenApi([], spec({ servers: [{ url: "https://{env}.t.test/api", variables: { env: { default: "eu" } } }] }))).not.toThrow();
  });

  it("follows references outside components.schemas, circular ones included", () => {
    const { documents, report } = planOpenApi([], spec({
      paths: {
        "/tree": { get: { operationId: "tree", parameters: [{ name: "node", in: "query", schema: { $ref: "#/$defs/Node" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Order/properties/total" } } } } } } },
        "/bad": { get: { operationId: "bad", parameters: [{ name: "x", in: "query", schema: { $ref: "#/$defs/%zz" } }, { name: "y", in: "query", schema: { $ref: "#/constructor/name" } }], ...ok } },
      },
      $defs: { Node: { type: "object", properties: { child: { $ref: "#/$defs/Node" }, name: { type: "string" } } } },
      components: { schemas: { Order: { type: "object", properties: { total: { type: "integer" } } } } },
    }));
    valid(documents);
    expect(params(byOp(documents, "tree"))[0]!.shape).toMatchObject({ kind: "json-object", properties: [{ key: "child", shape: { kind: "opaque" } }, { key: "name", shape: { kind: "string" } }] });
    expect(report.notes.join("\n")).toMatch(/#\/\$defs\/Node refers to itself/);
    const ext = byOp(documents, "tree").extensions![OPENAPI_EXTENSION] as OpenApiExtension;
    expect(ext.responses![0]!.body).toEqual({ shape: { kind: "integer" } });
    expect(params(byOp(documents, "bad")).map((p) => p.shape?.kind)).toEqual(["opaque", "opaque"]);
  });

  it("reads an absent requestBody.required as optional", () => {
    const body = (required?: boolean) => ({ ...(required === undefined ? {} : { required }), content: { "application/json": { schema: { type: "object", required: ["a"], properties: { a: { type: "string" } } } } } });
    const { documents } = planOpenApi([], spec({ paths: { "/x": { post: { operationId: "absent", requestBody: body(), ...ok }, put: { operationId: "yes", requestBody: body(true), ...ok } } } }));
    expect(params(byOp(documents, "absent"))[0]!.presence).toBe("optional");
    expect(params(byOp(documents, "yes"))[0]!.presence).toBe("required");
  });

  it("never turns a security requirement it cannot carry over into anonymous access", () => {
    const secured = spec({
      security: [{ key: [] }],
      paths: {
        "/mtls": { get: { operationId: "mtls", security: [{ cert: [] }], ...ok } },
        "/either": { get: { operationId: "either", security: [{ cert: [] }, { key: [] }], ...ok } },
        "/open": { get: { operationId: "open", security: [{}], ...ok } },
      },
      components: { securitySchemes: { cert: { type: "mutualTLS" }, key: { type: "apiKey", in: "header", name: "X-Key" } } },
    });
    const { documents } = planOpenApi([], secured);
    const security = (op: string) => (byOp(documents, op).extensions?.[OPENAPI_EXTENSION] as OpenApiExtension | undefined)?.security;
    expect(security("mtls")).toBeUndefined();
    expect(security("either")).toHaveLength(1);
    expect(security("either")![0]).toHaveLength(1);
    expect(security("open")).toEqual([[]]);

    // On export, the same for an Auth Scheme that is gone or has no OpenAPI form.
    const gone = byOp(documents, "either");
    (gone.extensions![OPENAPI_EXTENSION] as OpenApiExtension).security = [["auth_01M8QEDC0000000000000000Z9"]];
    const { document, report } = exportOpenApi(new Graph(documents));
    const paths = document.paths as Record<string, { get: { security?: object[] } }>;
    expect(paths["/either"]!.get.security).toBeUndefined();
    expect(paths["/open"]!.get.security).toEqual([{}]);
    expect(report.leftOut.map((l) => l.reason).join("\n")).toMatch(/security requirement/);
  });

  it("exports a whole-body parameter beside members, and names without Latin letters", () => {
    const { documents } = planOpenApi([], spec({ paths: { "/x": { post: { summary: "検索", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["a"], properties: { a: { type: "string" } } } } } }, ...ok } } } }));
    const interaction = interactions(documents)[0]!;
    params(interaction).push({ name: "body", in: "body", presence: "required", shape: { kind: "opaque" } });
    const { document, report } = exportOpenApi(new Graph(documents));
    const op = (document.paths as Record<string, { post: { operationId: string; requestBody: { content: Record<string, { schema: object }> } } }>)["/x"]!.post;
    expect(op.operationId).toBe(interaction.id);
    expect(op.requestBody.content["application/json"]!.schema).toEqual({ type: "object", properties: { a: { type: "string" } }, required: ["a"] });
    expect(report.leftOut.map((l) => l.reason).join("\n")).toMatch(/whole-body parameter/);
  });
});
