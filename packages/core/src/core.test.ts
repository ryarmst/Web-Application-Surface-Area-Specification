import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Graph,
  expressionsIn,
  hashEntry,
  idTime,
  inferPathTemplate,
  interactionSignature,
  isId,
  lintGraph,
  migrate05,
  newId,
  normalizeContentType,
  parseExpression,
  parseTemplate,
  CREDENTIAL_HEADERS,
  redactEntry,
  renderTemplate,
  toExchange,
  typeOfId,
  validateDocument,
  validateExchange,
  type HarEntry,
  type Interaction,
} from "./index.js";

describe("ids", () => {
  it("mints prefixed ULIDs that sort by time", () => {
    const a = newId("interaction", 1_700_000_000_000);
    const b = newId("interaction", 1_700_000_000_001);
    expect(a).toMatch(/^int_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
    expect(isId(a)).toBe(true);
    expect(typeOfId(a)).toBe("interaction");
    expect(idTime(a)).toBe(1_700_000_000_000);
  });
});

describe("expressions", () => {
  it("parses bare expressions with JSON Pointers", () => {
    expect(parseExpression("$steps.login.outputs.token")).toMatchObject({ root: "steps", path: ["login", "outputs", "token"] });
    expect(parseExpression("$response.body#/items/0/id")).toMatchObject({ root: "response", path: ["body"], pointer: "/items/0/id" });
    expect(parseExpression("$secrets.acme/customer-a").path).toEqual(["acme/customer-a"]);
  });

  it("parses templates with escapes", () => {
    expect(parseTemplate("Bearer {$session.token}")).toEqual([{ text: "Bearer " }, { expression: expect.objectContaining({ root: "session", path: ["token"] }) }]);
    expect(parseTemplate('{{"a": 1}}')).toEqual([{ text: '{"a": 1}' }]);
    expect(() => parseTemplate("a } b")).toThrow(/unmatched/);
    expect(expressionsIn("{$vars.a}-{$vars.b}").map((e) => e.path[0])).toEqual(["a", "b"]);
  });

  it("renders against a scope and reports unresolved expressions", () => {
    const scope = { session: { token: "t0k" }, response: { body: '{"items":[{"id":7}]}' } };
    expect(renderTemplate("Bearer {$session.token}", scope).value).toBe("Bearer t0k");
    expect(renderTemplate("$response.body#/items/0/id", scope).value).toBe(7);
    const missing = renderTemplate("{$session.nope}", scope);
    expect(missing.unresolved).toHaveLength(1);
  });
});

describe("signatures", () => {
  const rest = (path: string) => ({ protocol: "rest", representation: { method: "GET", path } }) as unknown as Interaction;

  it("ignores path parameter names and content-type parameters", () => {
    expect(interactionSignature(rest("/users/{id}"))).toBe(interactionSignature(rest("/users/{userId}/")));
    expect(normalizeContentType("Application/JSON; charset=utf-8")).toBe("application/json");
  });

  it("infers path templates", () => {
    expect(inferPathTemplate("/users/1001/orders/3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f")).toEqual({
      template: "/users/{userId}/orders/{orderId}",
      parameters: [
        { name: "userId", kind: "integer", value: "1001" },
        { name: "orderId", kind: "uuid", value: "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f" },
      ],
    });
    expect(inferPathTemplate("/api/v1/status").template).toBe("/api/v1/status");
  });
});

describe("evidence", () => {
  const entry: HarEntry = {
    startedDateTime: "2026-01-01T00:00:00Z",
    time: 12,
    request: {
      method: "POST",
      url: "https://api.example.test/login?debug=1",
      httpVersion: "HTTP/1.1",
      headers: [{ name: "Authorization", value: "Bearer secret" }],
      cookies: [],
      queryString: [{ name: "debug", value: "1" }],
      postData: { mimeType: "application/json", text: '{"user":"a","password":"hunter2"}' },
      headersSize: -1,
      bodySize: -1,
    },
    response: {
      status: 200,
      statusText: "OK",
      httpVersion: "HTTP/1.1",
      headers: [{ name: "Set-Cookie", value: "sid=abc" }],
      cookies: [{ name: "sid", value: "abc" }],
      content: { size: 2, mimeType: "application/json", text: "{}" },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: 10, receive: 2 },
  };

  it("redacts only what the rules name", () => {
    const { entry: r, redactions } = redactEntry(entry, { headers: CREDENTIAL_HEADERS, cookies: ["sid"], bodyPointers: ["/password"] });
    expect(r.request.headers[0]!.value).toBe("[REDACTED]");
    expect(r.response!.cookies![0]!.value).toBe("[REDACTED]");
    expect(JSON.parse(r.request.postData!.text!).password).toBe("[REDACTED]");
    expect(redactions.length).toBeGreaterThanOrEqual(3);
    expect(entry.request.headers[0]!.value).toBe("Bearer secret");
    const untouched = redactEntry(entry);
    expect(untouched.redactions).toEqual([]);
    expect(untouched.entry.response!.cookies![0]!.value).toBe("abc");
  });

  it("stores exchanges as captured unless redaction is requested", async () => {
    const ex = await toExchange(entry, { retention: { maxBodyBytes: 10, skipStaticBodies: true } });
    expect(ex.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ex.redactions).toBeUndefined();
    expect(ex.entry.request.headers[0]!.value).toBe("Bearer secret");
    expect(ex.truncated).toEqual([expect.objectContaining({ part: "request-body" })]);
    expect(validateExchange(ex).errors).toEqual([]);
  });
});

async function readTree(dir: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) out.push(...(await readTree(p)));
    else if (name.endsWith(".json")) out.push(JSON.parse(await readFile(p, "utf8")));
  }
  return out;
}

describe("migrate 0.5", () => {
  it("converts the 0.5 simple-spa example into a schema-valid 0.6 graph", async () => {
    const result = migrate05(await readTree(join(__dirname, "../fixtures/simple-spa-0.5")), { now: 1_765_000_000_000 });
    for (const doc of result.documents) expect(validateDocument(doc).errors, (doc as { name: string }).name).toEqual([]);
    const graph = new Graph(result.documents);
    const errors = lintGraph(graph, { level: "error" });
    // The 0.5 example recorded a literal email for a Shape it marked secret: 0.6 flags that.
    expect(errors.map((e) => e.rule)).toEqual(["WASMS-L011"]);
    expect(graph.interactions.length).toBeGreaterThan(3);
    expect(result.notes.some((n) => n.includes("'when'"))).toBe(true);
  });

  it("turns 0.5 Technology documents into Technologies", () => {
    const { documents } = migrate05([
      { id: "acme:app", name: "Acme", targetScopeRefs: [] },
      { id: "library:technology:spring-boot", name: "Spring Boot", version: "3.2" },
    ] as never);
    const technology = documents.find((d) => typeOfId(d.id) === "technology")!;
    expect(validateDocument(technology).errors).toEqual([]);
    expect(technology).toMatchObject({ name: "Spring Boot", product: "spring-boot", version: "3.2" });
  });

  it("gives every 0.5 Technology a valid product name", () => {
    const productOf = (name: string) => {
      const { documents } = migrate05([{ id: "acme:app", name: "Acme", targetScopeRefs: [] }, { id: "library:technology:some-lib", name, version: "1" }] as never);
      const technology = documents.find((d) => typeOfId(d.id) === "technology")!;
      expect(validateDocument(technology).errors, name).toEqual([]);
      return (technology as { product?: string }).product;
    };
    expect(["Foo - Bar", "ASP.NET Core", "C++", "Next .js", "a..b", "日本"].map(productOf)).toEqual(["foo-bar", "asp.net-core", "c", "next-js", "a.b", "some-lib"]);
  });
});

describe("lint", () => {
  it("reports dangling references, protocol mismatch and path token problems", () => {
    const app = newId("application");
    const tgt = newId("targetScope");
    const ifc = newId("interface");
    const prov = { origin: "manual", verified: true, confidence: 1 } as const;
    const docs = [
      { $schema: "https://wasms.dev/schemas/0.6/core/application.json", id: app, name: "App", provenance: prov },
      { $schema: "https://wasms.dev/schemas/0.6/core/target-scope.json", id: tgt, applicationRef: app, name: "api", baseUrl: "https://api.example.test", provenance: prov },
      { $schema: "https://wasms.dev/schemas/0.6/core/interface.json", id: ifc, applicationRef: app, targetScopeRef: tgt, name: "API", protocol: "graphql", provenance: prov },
      {
        $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
        id: newId("interaction"),
        interfaceRef: ifc,
        name: "Get user",
        protocol: "rest",
        representation: { method: "GET", path: "/users/{id}", parameters: [{ name: "userId", in: "path", shapeRef: newId("shape") }] },
        provenance: prov,
      },
    ];
    const rules = lintGraph(new Graph(docs as never), { level: "error" }).map((f) => f.rule);
    expect(rules).toContain("WASMS-L002");
    expect(rules).toContain("WASMS-L004");
    expect(rules).toContain("WASMS-L006");
  });
});

describe("examples", async () => {
  const { loadEvidence, loadFolder } = await import("./node.js");
  const root = join(__dirname, "../../../examples");
  const names = (await readdir(root)).filter((n) => !n.includes("."));

  it("has the four reference examples", () => {
    expect(names.sort()).toEqual(["graphql-api", "oauth-flow", "simple-spa", "soap-service"]);
  });

  for (const name of names) {
    it(`${name} is valid and lint-clean at every level`, async () => {
      const { graph, problems } = await loadFolder(join(root, name));
      expect(problems).toEqual([]);
      expect(lintGraph(graph)).toEqual([]);
    });

    it(`${name} evidence is content-addressed and every reference resolves`, async () => {
      const dir = join(root, name);
      const evidence = await loadEvidence(dir);
      for (const [hash, ex] of evidence) {
        expect(await hashEntry(ex.entry)).toBe(hash);
        expect(validateExchange(ex).errors).toEqual([]);
      }
      const { graph } = await loadFolder(dir);
      const refs = new Set<string>();
      const walk = (v: unknown): void => {
        if (typeof v === "string" && /^sha256:[0-9a-f]{64}$/.test(v)) refs.add(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
      };
      for (const { doc } of graph.documents.values()) {
        const { representation: _r, ...rest } = doc as unknown as Record<string, unknown>;
        walk(rest); // GraphQL documentHash values in representations are not evidence
      }
      expect([...refs].filter((r) => !evidence.has(r))).toEqual([]);
    });
  }
});

describe("workflow references", () => {
  it("reports $steps references to unknown steps or outputs", () => {
    const app = newId("application");
    const prov = { origin: "manual", verified: true, confidence: 1 } as const;
    const docs = [
      { $schema: "https://wasms.dev/schemas/0.6/core/application.json", id: app, name: "App", provenance: prov },
      {
        $schema: "https://wasms.dev/schemas/0.6/workflows/workflow.json",
        id: newId("workflow"),
        applicationRef: app,
        name: "wf",
        steps: [
          { stepId: "a", workflowRef: newId("workflow"), outputs: { token: "$response.body#/t" } },
          { stepId: "b", workflowRef: newId("workflow"), bindings: [{ target: "x", expression: "$steps.a.outputs.nope" }, { target: "y", expression: "$steps.zz.outputs.token" }] },
        ],
        outputs: { token: "$steps.a.outputs.token" },
        provenance: prov,
      },
    ];
    const l016 = lintGraph(new Graph(docs as never), { level: "error", skipSchema: true }).filter((f) => f.rule === "WASMS-L016");
    expect(l016.map((f) => f.message)).toEqual(["step 'a' has no output 'nope'", "no step 'zz'"]);
  });
});

describe("docs/lint-rules.md", () => {
  it("documents exactly the implemented rules", async () => {
    const { LINT_RULES } = await import("./lint.js");
    const doc = await readFile(join(__dirname, "../../../docs/lint-rules.md"), "utf8");
    const documented = [...doc.matchAll(/^\| (WASMS-L\d{3}) \|/gm)].map((m) => m[1]);
    expect(documented.sort()).toEqual(Object.keys(LINT_RULES).sort());
  });
});
