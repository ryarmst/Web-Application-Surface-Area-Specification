import { join } from "node:path";
import { Graph, type State, type WasmsDocument } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { describe, expect, it } from "vitest";
import { materialize, openSlots, TEMPLATE_FORMAT, type MaterializeOptions, type RequestTemplate } from "./index.js";

const examples = join(__dirname, "../../../examples");
const load = async (name: string) => (await loadFolder(join(examples, name))).graph;

describe("every example Observation materialises", () => {
  for (const name of ["simple-spa", "graphql-api", "oauth-flow", "soap-service"]) {
    it(name, async () => {
      const graph = await load(name);
      for (const interaction of graph.interactions) {
        // A request that the Application sends is never built (defaults.test.ts).
        if (interaction.direction === "outbound") continue;
        for (const observation of interaction.observations ?? []) {
          const t = materialize(graph, { interactionId: interaction.id, observationId: observation.id });
          expect(t.format).toBe(TEMPLATE_FORMAT);
          expect(t.diagnostics.filter((d) => d.code !== "graphql-argument-not-applied"), `${interaction.name} / ${observation.name}`).toEqual([]);
          expect(new Set(t.slots.map((s) => s.id)).size).toBe(t.slots.length);
          expect(t.request.url).toMatch(/^https:\/\//);
        }
      }
    });
  }
});

const slot = (t: RequestTemplate, id: string) => {
  const s = t.slots.find((x) => x.id === id);
  if (!s) throw new Error(`no slot ${id} in ${t.slots.map((x) => x.id).join(", ")}`);
  return s;
};

describe("rest", () => {
  it("fills path parameters from roleRelative values and marks session headers", async () => {
    const graph = await load("simple-spa");
    // "Customer B reads Alice's order": orderId is roleRelative (other).
    const t = materialize(graph, { interactionId: "int_01M8QEDC0W000000000000000W", observationId: "obs_01M8QEDC1D000000000000001D" });
    const order = slot(t, "orderId");
    expect(order.locator).toEqual([{ in: "path", name: "orderId" }]);
    expect(order.value.kind).toBe("role-relative");
    expect(t.request.url).toContain(`/orders/${encodeURIComponent(String(order.value.value))}`);
    const auth = slot(t, "Authorization");
    expect(auth.value.kind).toBe("session");
    expect(auth.insertable).toBe(false);
    expect(t.session?.sessionCheck?.interactionRef).toBe("int_01M8QEDC0T000000000000000T");
  });

  it("marks a session value that a State sends in a second place", async () => {
    const graph = await load("simple-spa");
    // As Mealie does: the bearer token is in a cookie as well, which the Auth Scheme doesn't name.
    const state = graph.get("st_01M8QEDC0D000000000000000D") as State;
    state.request = { inputs: [...(state.request?.inputs ?? []), { location: "cookie", name: "app.token", expression: "$session.accessToken" }, { location: "header", name: "X-Tenant", literal: "acme" }] };
    const t = materialize(graph, { interactionId: "int_01M8QEDC0W000000000000000W", observationId: "obs_01M8QEDC1D000000000000001D" });
    expect(slot(t, "app.token")).toMatchObject({ value: { kind: "session", needs: ["$session.accessToken"] }, insertable: false });
    expect(slot(t, "X-Tenant").value.kind).not.toBe("session");
  });

  it("locates JSON body members by pointer and expands object Shapes into child slots", () => {
    const graph = new Graph([
      { $schema: "https://wasms.dev/schemas/0.6/core/target-scope.json", id: "tgt_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", baseUrl: "https://api.example.test", provenance: { origin: "manual" } },
      { $schema: "https://wasms.dev/schemas/0.6/core/interface.json", id: "ifc_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", targetScopeRef: "tgt_01KC0000000000000000000001", name: "API", provenance: { origin: "manual" } },
      {
        $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
        id: "int_01KC0000000000000000000001",
        interfaceRef: "ifc_01KC0000000000000000000001",
        name: "Update profile",
        protocol: "rest",
        safety: "state-changing",
        representation: {
          method: "PATCH",
          path: "/users/{id}",
          requestContentType: "application/json",
          parameters: [
            { name: "id", in: "path", presence: "required", shape: { kind: "integer" } },
            {
              name: "profile",
              in: "body",
              bodyPath: "/profile",
              shape: { kind: "json-object", properties: [{ key: "displayName", shape: { kind: "string" } }, { key: "role", shape: { kind: "string", hints: { doNotFuzz: true } } }] },
            },
            { name: "filter", in: "query", shape: { kind: "json-object", encodings: ["base64"], properties: [{ key: "q", shape: { kind: "string" } }] } },
            { name: "X-Signature", in: "header" },
          ],
        },
        observations: [
          {
            id: "obs_01KC0000000000000000000001",
            stateRef: "st_01KC0000000000000000000001",
            inputs: [
              { parameter: "id", literal: 7 },
              { parameter: "profile", literal: { displayName: "Ann", role: "user" } },
              { parameter: "X-Signature", computed: { fn: "hmac", args: { key: { expression: "$secrets.acme/sign" }, message: { expression: "$request.body" } } } },
            ],
          },
        ],
        provenance: { origin: "manual" },
      },
      { $schema: "https://wasms.dev/schemas/0.6/core/state.json", id: "st_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", name: "Anon", provenance: { origin: "manual" } },
    ] as unknown as WasmsDocument[]);
    const t = materialize(graph, { interactionId: "int_01KC0000000000000000000001", observationId: "obs_01KC0000000000000000000001" });
    expect(t.request.url).toBe("https://api.example.test/users/7");
    expect(JSON.parse(t.request.body!.text)).toEqual({ profile: { displayName: "Ann", role: "user" } });
    expect(slot(t, "profile").locator).toEqual([{ in: "body" }, { decode: "json", pointer: "/profile" }]);
    const name = slot(t, "profile/displayName");
    expect(name.locator).toEqual([{ in: "body" }, { decode: "json", pointer: "/profile" }, { decode: "json", pointer: "/displayName" }]);
    expect(name.value.value).toBe("Ann");
    expect(slot(t, "profile/role").insertable).toBe(false);
    expect(slot(t, "filter/q").locator).toEqual([{ in: "query", name: "filter" }, { decode: "base64" }, { decode: "json", pointer: "/q" }]);
    const sig = slot(t, "X-Signature");
    expect(sig.value.kind).toBe("computed");
    expect(sig.value.afterInsertion).toBe(true);
    expect(t.request.headers).toContainEqual({ name: "X-Signature", value: "${X-Signature}" });
  });
});

describe("form bodies", () => {
  it("encodes known values and leaves placeholders readable", async () => {
    const graph = await load("oauth-flow");
    const t = materialize(graph, { interactionId: "int_01M8Z5KH0P000000000000000P", observationId: "obs_01M8Z5KH0X000000000000000X" });
    expect(t.request.body!.text).toContain("redirect_uri=https%3A%2F%2Fapp.acme.test%2Fcallback");
    expect(t.request.body!.text).toContain("code=${code}");
    expect(slot(t, "code").locator).toEqual([{ in: "body" }, { decode: "form", name: "code" }]);
  });
});

describe("values on the wire", () => {
  const ref = (type: string) => `${type}_01KC0000000000000000000002`;
  const build = (representation: object, inputs: object[], { baseUrl = "https://p.test", state = [] as object[], ...options }: { baseUrl?: string; state?: object[] } & Partial<MaterializeOptions> = {}) => {
    const docs = [
      { id: ref("tgt"), applicationRef: ref("app"), baseUrl },
      { id: ref("ifc"), applicationRef: ref("app"), targetScopeRef: ref("tgt"), name: "Pages" },
      { id: ref("st"), applicationRef: ref("app"), name: "S", request: { inputs: state } },
      { id: ref("int"), interfaceRef: ref("ifc"), name: "I", protocol: "rest", representation: { method: "GET", path: "/a", ...representation }, observations: [{ id: ref("obs"), stateRef: ref("st"), inputs }] },
    ];
    return materialize(new Graph(docs as unknown as WasmsDocument[]), { interactionId: ref("int"), observationId: ref("obs"), ...options });
  };
  const q = (extra: object = {}) => ({ parameters: [{ name: "q", in: "query", ...extra }] });

  it("repeats a repeatable parameter for each value of a list", () => {
    const list = [{ parameter: "q", literal: ["a b", 2] }];
    expect(build(q({ repeatable: true }), list).request.url).toBe("https://p.test/a?q=a%20b&q=2");
    expect(build(q(), list).request.url).toBe("https://p.test/a?q=%5B%22a%20b%22%2C2%5D");
    const form = { method: "POST", requestContentType: "application/x-www-form-urlencoded", parameters: [{ name: "q", in: "body", repeatable: true }] };
    expect(build(form, list).request.body!.text).toBe("q=a%20b&q=2");
    expect(build({ ...form, requestContentType: "multipart/form-data" }, list).request.body!.text.match(/name="q"/g)).toHaveLength(2);
    expect(build({ ...form, requestContentType: "application/json", parameters: [{ name: "q", in: "body", bodyPath: "/q", repeatable: true }] }, list).request.body!.text).toBe('{"q":["a b",2]}');
  });

  it("keeps an input whose value was not found, and says why", () => {
    const cases: Array<[object, RegExp]> = [
      [{ variable: "v" }, /Variable v is not declared/],
      [{ roleRelative: { ownership: "other", entityRef: ref("ent") } }, /No Principal owns a value for q \(ownership: other\)/],
      [{ roleRelative: { ownership: "self" } }, /Nothing says which value/],
    ];
    for (const [source, reason] of cases) {
      const t = build(q(), [{ parameter: "q", ...source }]);
      expect(t.request.url).toBe("https://p.test/a?q=${q}");
      expect(openSlots(t).map((s) => s.value)).toEqual([{ kind: "missing", reason: expect.stringMatching(reason) }]);
    }
    // One that nothing gives a value stays out.
    const t = build(q(), []);
    expect(t.request.url).toBe("https://p.test/a");
    expect(openSlots(t)).toEqual([]);
  });

  it("fills in the parts of an expression that are known", () => {
    const inputs = [{ parameter: "q", expression: "{$session.a}-{$session.b}" }];
    expect(build(q(), inputs).request.url).toBe("https://p.test/a?q={$session.a}-{$session.b}");
    const t = build(q(), inputs, { scope: { session: { a: "one" } } });
    expect(t.request.url).toBe("https://p.test/a?q=one-{$session.b}");
    expect(t.slots[0]!.value).toEqual({ kind: "expression", expression: "{$session.a}-{$session.b}", needs: ["$session.b"] });
  });

  it("sends known values as they are, whatever they look like", () => {
    const parameters = [{ name: "id", in: "path" }, { name: "q", in: "query" }, { name: "sid", in: "cookie" }, { name: "prefs", in: "cookie" }, { name: "sku", in: "body", bodyPath: "/items/0/sku" }];
    const t = build({ method: "POST", path: "/p/{id}", parameters }, [
      { parameter: "id", literal: "${7*7}" },
      { parameter: "q", literal: "{$session.a}" },
      { parameter: "sid", expression: "$session.sid" },
      { parameter: "prefs", literal: "dGhlbWU=" },
      { parameter: "sku", literal: "{$session.a}" },
    ], { scope: { session: { a: "no" } } });
    expect(t.request.url).toBe("https://p.test/p/%24%7B7*7%7D?q=%7B%24session.a%7D");
    expect(t.request.headers).toContainEqual({ name: "Cookie", value: "sid=$session.sid; prefs=dGhlbWU=" });
    expect(t.request.body!.text).toBe('{"items":[{"sku":"{$session.a}"}]}');
  });

  it("lets the caller write unknown values in another way", () => {
    const placeholder: MaterializeOptions["placeholder"] = (s) => (s.value.kind === "fuzz" ? `§${s.parameter}§` : undefined);
    expect(build(q(), [{ parameter: "q", fuzz: {} }], { placeholder }).request.url).toBe("https://p.test/a?q=§q§");
    expect(build(q(), [{ parameter: "q", external: {} }], { placeholder }).request.url).toBe("https://p.test/a?q=${q}");
  });

  it("writes a URL and cookies that stay one request", () => {
    expect(build({ path: "/a b/é/{my id}/../c", parameters: [{ name: "my id", in: "path" }] }, [{ parameter: "my id", literal: "x/y" }]).request.url).toBe("https://p.test/a%20b/%C3%A9/x%2Fy/../c");
    expect(build({ path: "/a?x=1", ...q() }, [{ parameter: "q", literal: "2" }], { baseUrl: "https://p.test/app/?y=1#z" }).request.url).toBe("https://p.test/app/a?x=1&q=2");
    const t = build({}, [], { state: [{ name: "c", location: "cookie", literal: 'a=b; "c"' }, { name: "d", literal: "1" }] });
    expect(t.request.headers).toEqual([{ name: "Cookie", value: 'c=a=b%3B "c"' }]);
    expect(t.diagnostics).toEqual([{ code: "unknown-parameter", message: "State input d has no HTTP location.", target: "d" }]);
  });
});

describe("discriminators", () => {
  const FORM = "application/x-www-form-urlencoded";
  const template = (representation: object, values?: Record<string, string>, protocol = "rest") => {
    const ref = (type: string) => `${type}_01KC0000000000000000000002`;
    const schema = (name: string) => `https://wasms.dev/schemas/0.6/core/${name}.json`;
    const provenance = { origin: "manual" };
    const docs = [
      { $schema: schema("target-scope"), id: ref("tgt"), applicationRef: ref("app"), baseUrl: "https://p.test", provenance },
      { $schema: schema("interface"), id: ref("ifc"), applicationRef: ref("app"), targetScopeRef: ref("tgt"), name: "Pages", provenance },
      { $schema: schema("interaction"), id: ref("int"), interfaceRef: ref("ifc"), name: "Delete", protocol, safety: "destructive", representation: { method: "POST", path: "/issues", ...representation }, provenance },
    ];
    return materialize(new Graph(docs as unknown as WasmsDocument[]), { interactionId: ref("int"), ...(values ? { values } : {}) });
  };
  const method = { in: "body", nameOrPath: "_method", value: "delete" };

  it("fill the parameter they name, unless it has a value", () => {
    const rep = { requestContentType: FORM, discriminator: method, parameters: [{ name: "_method", in: "body", bodyPath: "_method" }, { name: "reason", in: "body", bodyPath: "reason" }] };
    const t = template(rep);
    expect(t.request.body).toEqual({ contentType: FORM, text: "_method=delete" });
    expect(t.slots.map((s) => [s.id, s.value])).toEqual([["_method", { kind: "literal", value: "delete" }], ["reason", { kind: "missing" }]]);
    expect(template(rep, { _method: "patch" }).request.body!.text).toBe("_method=patch");
  });

  it("are sent when no parameter names them", () => {
    expect(template({ requestContentType: FORM, discriminator: method }).request.body!.text).toBe("_method=delete");
    expect(template({ requestContentType: "multipart/form-data", discriminator: method }).request.body!.text).toContain('name="_method"\r\n\r\ndelete');
    const json = template({ requestContentType: "application/json", discriminator: { in: "body", nameOrPath: "op", value: "drop" }, parameters: [{ name: "id", in: "body", bodyPath: "/id", presence: "required" }] });
    expect(JSON.parse(json.request.body!.text)).toEqual({ id: "${id}", op: "drop" });
    expect(slot(json, "op").locator).toEqual([{ in: "body" }, { decode: "json", pointer: "/op" }]);
    expect(template({ discriminator: { in: "query", nameOrPath: "action", value: "save" } }).request.url).toBe("https://p.test/issues?action=save");
    const header = { in: "header", nameOrPath: "X-HTTP-Method", value: "PUT" };
    expect(template({ discriminator: header }).request.headers).toEqual([{ name: "X-HTTP-Method", value: "PUT" }]);
    expect(template({ discriminator: header, parameters: [{ name: "x-http-method", in: "header" }] }).request.headers).toEqual([{ name: "x-http-method", value: "PUT" }]);
  });

  it("are reported when the body is one value, and ignored while incomplete", () => {
    const xml = template({ requestContentType: "text/plain", discriminator: method, parameters: [{ name: "text", in: "body", presence: "required" }] });
    expect(xml.diagnostics).toContainEqual(expect.objectContaining({ code: "discriminator-not-applied", target: "_method" }));
    expect(xml.request.body!.text).toBe("${text}");
    for (const discriminator of [{ in: "body" }, { in: "bod", nameOrPath: "_method", value: "delete" }, { in: "body", nameOrPath: 1, value: "x" }]) expect(template({ discriminator })).toMatchObject({ slots: [], diagnostics: [] });
  });

  it("are sent as a form by a document that does not say how it sends its body", () => {
    const form = { navigationKind: "form-post", discriminator: method, parameters: [{ name: "reason", in: "body", bodyPath: "reason" }] };
    expect(template(form, { reason: "a b" }, "document").request.body).toEqual({ contentType: FORM, text: "reason=a%20b&_method=delete" });
    expect(template({ ...form, requestContentType: "application/json", parameters: [] }, undefined, "document").request.body!.text).toBe('{"_method":"delete"}');
    expect(template({ discriminator: method }).request.body).toEqual({ contentType: "application/json", text: '{"_method":"delete"}' });
  });
});

describe("graphql", () => {
  it("locates variables in the POST body and inline arguments in the document", () => {
    const graph = new Graph([
      { $schema: "https://wasms.dev/schemas/0.6/core/target-scope.json", id: "tgt_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", baseUrl: "https://api.example.test", provenance: { origin: "manual" } },
      { $schema: "https://wasms.dev/schemas/0.6/core/interface.json", id: "ifc_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", targetScopeRef: "tgt_01KC0000000000000000000001", name: "API", provenance: { origin: "manual" } },
      {
        $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
        id: "int_01KC0000000000000000000002",
        interfaceRef: "ifc_01KC0000000000000000000001",
        name: "Author",
        protocol: "graphql",
        representation: {
          path: "/graphql",
          operationType: "query",
          operationName: "Author",
          document: 'query Author($id: ID!) { author(id: $id) { books(first: 5, filter: {genre: "poetry"}) { title } } }',
          variables: [{ name: "id", shape: { kind: "string" } }],
          arguments: [
            { name: "first", fieldPath: "author.books", argument: "first", shape: { kind: "integer" } },
            { name: "genre", fieldPath: "author.books", argument: "filter", valuePath: "/genre", shape: { kind: "string" } },
          ],
        },
        observations: [{ id: "obs_01KC0000000000000000000002", stateRef: "st_01KC0000000000000000000001", inputs: [{ parameter: "id", literal: "a1" }] }],
        provenance: { origin: "manual" },
      },
      { $schema: "https://wasms.dev/schemas/0.6/core/state.json", id: "st_01KC0000000000000000000001", applicationRef: "app_01KC0000000000000000000001", name: "Anon", provenance: { origin: "manual" } },
    ] as unknown as WasmsDocument[]);
    const t = materialize(graph, { interactionId: "int_01KC0000000000000000000002", observationId: "obs_01KC0000000000000000000002" });
    expect(JSON.parse(t.request.body!.text).variables).toEqual({ id: "a1" });
    expect(slot(t, "id").locator).toEqual([{ in: "body" }, { decode: "json", pointer: "/variables/id" }]);
    expect(slot(t, "genre").locator).toEqual([
      { in: "body" },
      { decode: "json", pointer: "/query" },
      { decode: "graphql-argument", fieldPath: "author.books", argument: "filter", valuePath: "/genre" },
    ]);
    expect(slot(t, "first").value.kind).toBe("in-document");
  });

  it("sends persisted GET queries as query parameters", async () => {
    const graph = await load("graphql-api");
    const t = materialize(graph, { interactionId: "int_01M8T0T30H000000000000000H", observationId: "obs_01M8T0T30S000000000000000S" });
    const url = new URL(t.request.url);
    expect(JSON.parse(url.searchParams.get("extensions")!).persistedQuery.sha256Hash).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.has("query")).toBe(false);
    const term = slot(t, "term");
    expect(term.locator).toEqual([{ in: "query", name: "variables" }, { decode: "json", pointer: "/term" }]);
    expect(term.value).toEqual({ kind: "fuzz", fuzz: { payloadSet: "nosql" } });
  });
});

describe("soap", () => {
  it("builds the envelope and locates body and header elements", async () => {
    const graph = await load("soap-service");
    const t = materialize(graph, { interactionId: "int_01M8WK6T0B000000000000000B", observationId: "obs_01M8WK6T0E000000000000000E" });
    expect(t.request.headers).toContainEqual({ name: "SOAPAction", value: '"urn:acme:billing:v2#GetInvoice"' });
    expect(t.request.body!.text).toContain('<GetInvoice xmlns="urn:acme:billing:v2">');
    expect(t.request.body!.text).toContain("<invoiceNumber>INV-00012345</invoiceNumber>");
    expect(t.request.body!.text).toContain('xmlns:wsse="http://docs.oasis-open.org/wss/');
    expect(slot(t, "invoiceNumber").locator).toEqual([{ in: "body" }, { decode: "xml", path: "/Envelope/Body/GetInvoice/invoiceNumber" }]);
    expect(slot(t, "wsse:Security/wsse:UsernameToken/wsse:Password").insertable).toBe(false);
  });

  it("writes an @attribute path as an attribute and keeps the element's text", async () => {
    const base = await load("soap-service");
    const clerk = "st_01M8WK6T070000000000000007";
    const docs = [...base.documents.values()].map((e) => {
      if (e.doc.id !== clerk) return e.doc;
      const state = structuredClone(e.doc) as unknown as { request: { inputs: Record<string, unknown>[] } };
      state.request.inputs.push({
        location: "soap-header",
        name: "wsse:Security/wsse:UsernameToken/wsse:Password/@Type",
        literal: "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText",
      });
      state.request.inputs.push({ location: "soap-header", name: "wsse:Security/wsu:Timestamp/@wsu:Id", literal: "TS-1" });
      return state as unknown as WasmsDocument;
    });
    const t = materialize(new Graph(docs), { interactionId: "int_01M8WK6T0B000000000000000B", stateId: clerk });
    const body = t.request.body!.text;
    expect(body).toContain('<wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">$secrets.billing/svc-finance-test</wsse:Password>');
    expect(body).toContain('<wsu:Timestamp wsu:Id="TS-1"></wsu:Timestamp>');
    expect(body).toContain('xmlns:wsu="http://docs.oasis-open.org/wss/');
    expect(body).not.toContain("<@");
    expect(slot(t, "wsse:Security/wsse:UsernameToken/wsse:Password/@Type").locator).toEqual([
      { in: "body" },
      { decode: "xml", path: "/Envelope/Header/wsse:Security/wsse:UsernameToken/wsse:Password/@Type" },
    ]);
  });
});
