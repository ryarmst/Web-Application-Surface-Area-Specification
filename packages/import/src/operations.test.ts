import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Graph, judgeEvidence, lintGraph, newId, schemaUrl, validateDocument, type AuthScheme, type Exchange, type GraphqlRepresentation, type HarEntry, type Interaction, type Observation, type SoapRepresentation, type State, type WasmsDocument } from "@wasms/core";
import { checkMapping, describeMapping, type MappingReport } from "@wasms/materialize";
import { SqliteStore } from "@wasms/store";
import { importIntoStore, planDecisions, planImport, type Decision, type ImportPlan } from "./index.js";

let clock = 0;
type Headers = Record<string, string>;
const list = (h: Headers) => Object.entries(h).map(([name, value]) => ({ name, value }));
function entry(method: string, url: string, body: string | undefined, type: string | undefined, answer: { status?: number; body?: string; type?: string; headers?: Headers }, headers: Headers = {}): HarEntry {
  const mimeType = answer.type ?? "application/json";
  return {
    startedDateTime: new Date(1.8e12 + clock++ * 1000).toISOString(),
    request: { method, url, headers: list({ ...(type ? { "Content-Type": type } : {}), "User-Agent": "test", ...headers }), ...(body !== undefined ? { postData: { mimeType: type ?? "", text: body } } : {}) },
    response: { status: answer.status ?? 200, headers: list({ "Content-Type": mimeType, ...answer.headers }), content: { mimeType, text: answer.body ?? "" } },
  } as unknown as HarEntry;
}
const API = "https://books.test/graphql";
const gql = (payload: unknown, answer: unknown, headers: Headers = {}, response: Headers = {}) => entry("POST", API, JSON.stringify(payload), "application/json", { body: JSON.stringify(answer), headers: response }, headers);
const refused = (code?: string) => ({ data: null, errors: [{ message: "no", ...(code ? { extensions: { code } } : {}) }] });

const BOOK = "query Book($id: ID!, $full: Boolean = false) { book(id: $id) { ...Fields reviews(first: 5, sort: NEWEST, filter: { stars: 4, by: $id }) { text } } }\nfragment Fields on Book { title }";
const bob = { Cookie: "sid=bbbbbbbbbbbbbbbbbbbb" };
const books = () => [
  gql({ operationName: "Login", query: "mutation Login($input: LoginInput!) { login(input: $input) { user { name } } }", variables: { input: { email: "bob@books.test", password: "hunter22" } } }, { data: { login: { user: { name: "Bob" } } } }, {}, { "Set-Cookie": "sid=bbbbbbbbbbbbbbbbbbbb; HttpOnly" }),
  gql({ operationName: "Book", query: BOOK, variables: { id: "7" } }, { data: { book: { title: "Dune" } } }, bob),
  gql({ operationName: "Book", query: BOOK.replace("first: 5", "first: 10").replace("NEWEST", "OLDEST"), variables: { id: "b-8", full: true } }, { data: { book: { title: "Emma" } } }, bob),
  gql({ operationName: "Book", query: BOOK, variables: { id: "9" } }, { data: { book: null }, errors: [{ message: "no", extensions: { code: "FORBIDDEN" } }] }, bob),
  gql({ operationName: "Book", query: BOOK, variables: { id: "7" } }, refused("UNAUTHENTICATED")),
  gql({ query: "{ book(id: 7) { title } }" }, { data: { book: { title: "Dune" } } }, bob),
  gql({ query: "{\n  book(id: 8) {\n    title\n  }\n}", variables: null }, { data: { book: { title: "Emma" } } }, bob),
  gql({ query: "{ me { name } }", extensions: { clientLibrary: { name: "x" } } }, refused(), bob),
  entry("GET", `${API}?operationName=Top&variables=${encodeURIComponent('{"n":3}')}&extensions=${encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: "ab".repeat(32) } }))}`, undefined, undefined, { body: '{"data":{"top":[]}}' }, bob),
];

const ENVELOPES = { "1.1": "http://schemas.xmlsoap.org/soap/envelope/", "1.2": "http://www.w3.org/2003/05/soap-envelope" };
const WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
function soap(operation: string, inner: string, options: { fault?: boolean; status?: number; header?: string; version?: "1.1" | "1.2"; prefix?: string } = {}): HarEntry {
  const { version = "1.1", prefix = "led" } = options;
  const wrap = (body: string, header = "") => `<?xml version="1.0"?>\n<S:Envelope xmlns:S="${ENVELOPES[version]}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${header && `<S:Header>${header}</S:Header>`}<S:Body>${body}</S:Body></S:Envelope>`;
  const answer = options.fault ? `<S:Fault><faultcode>S:Client</faultcode></S:Fault>` : `<r:${operation}Response xmlns:r="urn:ledger"/>`;
  return entry(
    "POST",
    "https://ledger.test/services/ledger",
    wrap(`<${prefix}:${operation} xmlns:${prefix}="urn:ledger">${inner}</${prefix}:${operation}>`, options.header),
    version === "1.1" ? "text/xml; charset=utf-8" : `application/soap+xml; charset=utf-8; action="urn:ledger/${operation}"`,
    { status: options.status ?? 200, type: "text/xml", body: wrap(answer) },
    version === "1.1" ? { SOAPAction: `"urn:ledger/${operation}"` } : {},
  );
}
const security = `<w:Security xmlns:w="${WSSE}" S:mustUnderstand="1"><w:UsernameToken><w:Username>clerk</w:Username><w:Password Type="text">secret1</w:Password></w:UsernameToken></w:Security>`;
const line = (account: string, amount: number) => `<line currency="EUR"><account>${account}</account><amount>${amount}</amount></line>`;
const ledger = () => [
  soap("GetEntry", "<id>7</id>", { header: security }),
  soap("GetEntry", "<id>8</id><note xsi:nil=\"true\"/>", { header: security, prefix: "x" }),
  soap("GetEntry", "<id>9</id>", { fault: true }),
  soap("PostEntry", `<memo>Rent &amp; heat</memo><lines>${line("100", 5)}</lines>`, { header: security }),
  soap("PostEntry", `<memo/><lines>${line("100", 5)}${line("200", -5)}</lines>`, { header: security }),
  soap("Ping", "", { version: "1.2" }),
];

const after = (existing: WasmsDocument[], plan: ImportPlan) => {
  const changed = new Set([...plan.documents.map((d) => d.id), ...plan.deleted]);
  return [...existing.filter((d) => !changed.has(d.id)), ...plan.documents];
};
const interactions = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("int_")) as Interaction[];
const states = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("st_")) as State[];
const named = (docs: WasmsDocument[], name: string) => interactions(docs).find((i) => i.name === name)!;
const results = (i: Interaction) => (i.observations ?? []).map((o) => `${o.name} ${o.disposition}`);
const problems = (r: MappingReport) => r.problems.map((p) => `${p.rule} ${p.message} ×${p.exchanges.length}`);
const importHar = (entries: HarEntry[], existing: WasmsDocument[] = []) => planImport(existing, entries, { format: "har", slug: "app" });
/** Schema errors and lint errors. */
const broken = (docs: WasmsDocument[]) => [...docs.flatMap((d) => validateDocument(d).errors ?? []), ...lintGraph(new Graph(docs), { level: "error" })];

describe("a GraphQL capture", () => {
  it("becomes one Interaction for each operation, with its variables and inline arguments", async () => {
    const plan = await importHar(books());
    expect(broken(plan.documents)).toEqual([]);
    expect(interactions(plan.documents).map((i) => i.name).sort()).toEqual(["mutation Login", "query Book", "query Top", "query { book }", "query { me }"]);
    const book = named(plan.documents, "query Book").representation as GraphqlRepresentation;
    expect(book.variables).toEqual([
      { name: "id", presence: "required", shape: { kind: "string" } },
      { name: "full", presence: "optional", shape: { kind: "boolean" } },
    ]);
    expect(book.arguments).toMatchObject([
      { name: "first", fieldPath: "book.reviews", argument: "first", shape: { kind: "integer" } },
      { name: "sort", fieldPath: "book.reviews", argument: "sort", shape: { kind: "string" } },
      { name: "stars", fieldPath: "book.reviews", argument: "filter", valuePath: "/stars" },
    ]);
    // The operation without a name is one, whatever values and layout its document has.
    expect(named(plan.documents, "query { book }").observations).toHaveLength(1);
    expect(named(plan.documents, "mutation Login").safety).toBe("state-changing");
    expect(plan.documents.find((d) => d.id.startsWith("ifc_"))).toMatchObject({ protocol: "graphql", name: "GraphQL API at books.test" });
  });

  it("tells results apart that come with status 200, and who signed in", async () => {
    const plan = await importHar(books());
    const book = named(plan.documents, "query Book");
    expect(results(book)).toEqual(["bob@books.test, 200 allowed", "bob@books.test, 200 denied denied", "Anonymous, 200 unauthenticated unauthenticated"]);
    expect(book.observations![1]!.response!.signature).toContainEqual({ context: "$response.body", type: "jsonpath", condition: '$.errors[0].extensions.code == "FORBIDDEN"' });
    expect(results(named(plan.documents, "query { me }"))).toEqual(["bob@books.test, 200 error error"]);
    // The password stays out of the model.
    expect(named(plan.documents, "mutation Login").observations![0]!.inputs).toEqual([{ parameter: "input", literal: { email: "bob@books.test" } }]);
  });

  it("is explained by the model in full, and changes nothing when it is imported again", async () => {
    const plan = await importHar(books());
    expect(plan.report.mapping).toMatchObject({ exchanges: 9, passed: 9, problems: [], leftOut: ["mutation Login: input/password"] });
    const again = await importHar(books(), plan.documents);
    expect(again.documents.map((d) => d.id)).toEqual([]);
    expect(again.deleted).toEqual([]);
  });

  it("finds the document of an operation that another request sends by its hash", async () => {
    const extensions = { persistedQuery: { version: 1, sha256Hash: "cd".repeat(32) } };
    const plan = await importHar([
      gql({ variables: { id: 1 }, extensions }, refused("PERSISTED_QUERY_NOT_FOUND")),
      gql({ query: "mutation ($id: Int!) { vote(id: $id) }", variables: { id: 1 }, extensions }, { data: { vote: true } }),
    ]);
    expect(interactions(plan.documents).map((i) => i.name)).toEqual(["mutation { vote }"]);
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });

  it("knows such an operation from an earlier import too, and without its name", async () => {
    const extensions = { persistedQuery: { version: 1, sha256Hash: "cd".repeat(32) } };
    const first = await importHar([gql({ operationName: "Vote", query: "mutation Vote($id: Int!) { vote(id: $id) }", variables: { id: 1 }, extensions }, { data: { vote: true } })]);
    for (const payload of [{ operationName: "Vote", variables: { id: 2 }, extensions }, { variables: { id: 2 }, extensions }]) {
      const plan = await importHar([gql(payload, { data: { vote: true } })], first.documents);
      expect(interactions(after(first.documents, plan)).map((i) => i.name)).toEqual(["mutation Vote"]);
      expect(plan.report.mapping).toMatchObject({ passed: 1, problems: [] });
    }
  });

  it("reports what cannot be modelled: what it cannot read in a batch, unknown members, and documents that differ", async () => {
    const batch = await importHar([gql([{ query: "{ a }" }, { query: "{ b" }], [{ data: { a: 1 } }, refused()])]);
    expect(problems(batch.report.mapping)).toEqual(["WASMS-M002 POST /graphql: operation 2 of a batch of 2 cannot be read ×1"]);
    expect(interactions(batch.documents).map((i) => i.name)).toEqual(["query { a }"]);
    const member = await importHar([gql({ query: "query A { a }", tenant: "t1" }, { data: { a: 1 } })]);
    expect(problems(member.report.mapping)).toEqual(["WASMS-M003 Not modelled: member tenant ×1"]);
    const fields = await importHar([gql({ query: "query A { a }" }, { data: { a: 1 } }), gql({ query: "query A { a b }" }, { data: { a: 1, b: 2 } })]);
    expect(fields.report.mapping.passed).toBe(2);
    expect(problems(fields.report.mapping)).toEqual(["WASMS-M006 Requests with this operation name ask for different fields. The model holds one document. ×1"]);
  });

  it("models each operation of a batch, with its own answer", async () => {
    const batch = gql([{ query: "{ a }" }, { query: "query B($id: ID!) { b(id: $id) }", variables: { id: "7" } }, { query: "{ c }" }], [{ data: { a: 1 } }, refused("FORBIDDEN"), { data: { c: { d: "x" } } }], bob);
    const alone = gql({ query: "{ a }" }, { data: { a: 1 } }, bob);
    for (const sent of [[batch, alone], [alone, batch], [batch]]) {
      const plan = await importHar(sent);
      const graph = new Graph(plan.documents);
      expect(graph.interactions.map((i) => `${i.name}: ${i.observations!.map((o) => o.disposition).join()}`).sort()).toEqual(["query B: denied", "query { a }: allowed", "query { c }: allowed"]);
      expect(plan.exchanges).toHaveLength(sent.length);
      expect(plan.report.mapping).toMatchObject({ exchanges: sent.length, passed: sent.length, problems: [] });
      const b = graph.interactions.find((i) => i.name === "query B")!;
      expect(b.observations![0]!.inputs).toEqual([{ parameter: "id", literal: "7" }]);
      const stored = new Map(plan.exchanges.map((e) => [e.hash, e]));
      for (const i of graph.interactions) for (const o of i.observations!) for (const { ref } of o.evidence!) expect(judgeEvidence(graph, i, o, stored.get(ref)!)).toMatchObject({ verdict: "pass" });
      // The other operations of the batch say nothing about this one.
      expect(judgeEvidence(graph, b, { ...b.observations![0]!, disposition: "allowed", response: { status: 200, signature: [{ context: "$response.body", condition: "$.data.b", type: "jsonpath" }] } }, [...stored.values()].find((e) => b.observations![0]!.evidence![0]!.ref === e.hash)!).verdict).toBe("fail");
      const again = await planImport(plan.documents, sent, { format: "har" });
      expect({ documents: again.documents, deleted: again.deleted }).toEqual({ documents: [], deleted: [] });
      const decided = await planDecisions(plan.documents, plan.exchanges, []);
      expect({ documents: decided.documents, deleted: decided.deleted }).toEqual({ documents: [], deleted: [] });
    }
  });

  it("keeps the results of an operation that a batch calls twice apart", async () => {
    const call = (id: string) => ({ query: "query B($id: ID!) { b(id: $id) }", variables: { id } });
    const plan = await importHar([gql([call("1"), call("2"), call("3")], [refused("FORBIDDEN"), { data: { b: 1 } }, { data: { b: 2 } }], bob)]);
    const [b, ...others] = interactions(plan.documents);
    expect(others).toEqual([]);
    expect(b!.observations!.map((o) => [o.disposition, o.inputs![0]!.literal])).toEqual([["denied", "1"], ["allowed", "2"]]);
    expect(plan.report.mapping).toMatchObject({ passed: 1, problems: [] });
    // A planning run leaves what somebody corrected, whichever of the two it is.
    for (const n of [0, 1]) {
      const corrected = structuredClone(plan.documents);
      interactions(corrected)[0]!.observations![n]!.disposition = "not-found";
      const again = await planDecisions(corrected, plan.exchanges, []);
      expect({ documents: again.documents, deleted: again.deleted }).toEqual({ documents: [], deleted: [] });
    }
    // A decision about one result leaves the other, and a second run changes nothing.
    const decisions: Decision[] = [{ kind: "disposition", on: b!.id, when: [{ context: "$response.body", condition: "$.errors[0].extensions.code == 'FORBIDDEN'", type: "jsonpath" }], means: "not-found" }];
    const done = await planDecisions(plan.documents, plan.exchanges, decisions);
    expect(done.effects).toEqual(["disposition not-found on query B: 1 exchange of 3"]);
    const after = [...plan.documents.filter((d) => !done.documents.some((x) => x.id === d.id)), ...done.documents];
    expect(interactions(after)[0]!.observations!.map((o) => [o.id, o.disposition])).toEqual(expect.arrayContaining([[b!.observations![0]!.id, "not-found"], [b!.observations![1]!.id, "allowed"]]));
    expect((await planDecisions(after, plan.exchanges, decisions)).documents).toEqual([]);
  });

  it("takes the one answer to a whole batch as the answer to each operation", async () => {
    const plan = await importHar([gql([{ query: "{ a }" }, { query: "{ b }" }], refused("UNAUTHENTICATED"))]);
    expect(interactions(plan.documents).map((i) => `${i.name}: ${i.observations!.map((o) => o.disposition).join()}`).sort()).toEqual(["query { a }: unauthenticated", "query { b }: unauthenticated"]);
    expect(plan.report.mapping).toMatchObject({ passed: 1, problems: [] });
  });

  it("reads an answer that withholds a field as partial, and tells it from one that does not", async () => {
    const query = { operationName: "Book", query: "query Book($id: ID!) { book(id: $id) { title notes } }" };
    const full = gql({ ...query, variables: { id: "7" } }, { data: { book: { title: "Dune", notes: "Signed" } } });
    const withheld = gql({ ...query, variables: { id: "8" } }, { data: { book: { title: "Emma", notes: null } }, errors: [{ message: "no", path: ["book", "notes"], extensions: { code: "FORBIDDEN" } }] });
    const plan = await importHar([full, withheld]);
    expect(results(named(plan.documents, "query Book"))).toEqual(["Anonymous, 200 allowed", "Anonymous, 200 partial partial"]);
    expect(problems(plan.report.mapping)).toEqual([]);
  });

  it("leaves a search parameter called query alone", async () => {
    const plan = await importHar([entry("GET", "https://books.test/api/search?query=dune", undefined, undefined, { body: "[]" }), entry("POST", "https://books.test/api/search", '{"query":"dune"}', "application/json", { body: "[]" })]);
    expect(interactions(plan.documents).map((i) => i.protocol)).toEqual(["rest", "rest"]);
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });
});

describe("a SOAP capture", () => {
  it("becomes one Interaction for each operation, with its elements and headers", async () => {
    const plan = await importHar(ledger());
    expect(broken(plan.documents)).toEqual([]);
    expect(interactions(plan.documents).map((i) => i.name)).toEqual(["GetEntry", "PostEntry", "Ping"]);
    const get = named(plan.documents, "GetEntry").representation as SoapRepresentation;
    expect(get).toMatchObject({ path: "/ledger", soapVersion: "1.1", soapAction: "urn:ledger/GetEntry", namespace: "urn:ledger", elementForm: "unqualified" });
    expect(get.parameters!.map((p) => `${p.in} ${p.name} ${p.elementPath} ${p.presence ?? ""}`)).toEqual([
      "soap-header Username wsse:Security/wsse:UsernameToken/wsse:Username optional",
      "soap-header Password wsse:Security/wsse:UsernameToken/wsse:Password optional",
      "soap-header Type wsse:Security/wsse:UsernameToken/wsse:Password/@Type optional",
      "soap-body id id ",
      "soap-body note note optional",
    ]);
    // An element that occurs once in one request and twice in another is one repeated parameter.
    const post = named(plan.documents, "PostEntry");
    expect((post.representation as SoapRepresentation).parameters!.filter((p) => p.in === "soap-body")).toMatchObject([
      { name: "memo" },
      { name: "line", elementPath: "lines/line", repeatable: true, shape: { kind: "xml-element", attributes: [{ key: "currency" }], children: [{ key: "account" }, { key: "amount", shape: { kind: "integer" } }] } },
    ]);
    expect(post.observations![0]!.inputs).toContainEqual({ parameter: "line", literal: [{ "@currency": "EUR", account: "100", amount: "5" }] });
    expect(JSON.stringify(plan.documents)).not.toContain("secret1");
  });

  it("tells a refused token from other Faults", async () => {
    const answer = (code: string) => {
      const e = soap("GetEntry", "<id>7</id>", { fault: true, status: 500, header: security });
      e.response!.content!.text = e.response!.content!.text!.replace("S:Client", code);
      return e;
    };
    const plan = await importHar([answer("wsse:FailedAuthentication"), answer("wsse:MessageExpired"), answer("S:Client")]);
    expect(named(plan.documents, "GetEntry").observations!.map((o) => o.disposition)).toEqual(["unauthenticated", "error"]);
    expect(problems(plan.report.mapping)).toEqual([]);
  });

  it("attributes a request to the user that its WS-Security header names", async () => {
    const as = (user: string, id: number) => soap("GetEntry", `<id>${id}</id>`, { header: security.replace("clerk", user) });
    const first = await importHar([as("clerk", 1), as("auditor", 2), soap("GetEntry", "<id>3</id>")]);
    expect(broken(first.documents)).toEqual([]);
    expect(first.report.byState).toEqual({ clerk: 1, auditor: 1, Anonymous: 1 });
    const schemes = first.documents.filter((d) => d.id.startsWith("auth_"));
    expect(schemes).toMatchObject([{ type: "ws-security", sessionIdentifiers: [{ location: "body", name: "wsse:Username" }] }]);
    expect(states(first.documents).find((s) => s.name === "clerk")).toMatchObject({ authSchemeRef: schemes[0]!.id, principalRef: expect.stringMatching(/^prn_/) });
    const later = await importHar([as("auditor", 4), as("guard", 5)], first.documents);
    expect(later.report.byState).toEqual({ auditor: 1, guard: 1 });
    expect(later.report.created).toMatchObject({ state: 1, principal: 1 });
    expect(later.report.created.authScheme).toBeUndefined();
    // A cookie that one client sends for both users does not make them one.
    const withCookie = (user: string, id: number) => {
      const e = as(user, id);
      e.request.headers.push({ name: "Cookie", value: "JSESSIONID=0123456789abcdef" });
      e.response!.headers = [...e.response!.headers, { name: "Set-Cookie", value: "JSESSIONID=0123456789abcdef; HttpOnly" }];
      return e;
    };
    expect((await importHar([withCookie("clerk", 1), withCookie("auditor", 2), withCookie("clerk", 3)])).report.byState).toEqual({ clerk: 2, auditor: 1 });
  });

  it("finds the States of WS-Security users that somebody else modelled, beside those for another way to sign in", async () => {
    const as = (user: string, id: number) => soap("GetEntry", `<id>${id}</id>`, { header: security.replace("clerk", user) });
    const { documents } = await importHar([as("clerk", 1)]);
    const mine = states(documents).find((s) => s.name === "clerk")!;
    for (const identifiers of [[{ location: "body", name: "Username" }], undefined]) {
      const docs = structuredClone(documents) as WasmsDocument[];
      const scheme = docs.find((d) => d.id.startsWith("auth_")) as AuthScheme;
      if (identifiers) scheme.sessionIdentifiers = identifiers as AuthScheme["sessionIdentifiers"];
      else delete scheme.sessionIdentifiers;
      const key = { ...scheme, id: newId("authScheme"), name: "Key", type: "api-key", sessionIdentifiers: [{ location: "header", name: "X-Key" }] } as AuthScheme;
      const byKey = { ...mine, extensions: undefined, id: newId("state"), name: "clerk, key", authSchemeRef: key.id } as State;
      const own = docs.find((d) => d.id === mine.id) as State;
      own.name = "clerk, SOAP";
      delete own.extensions;
      const again = await importHar([as("clerk", 2)], [key, byKey, ...docs]);
      expect(again.report.byState).toEqual({ "clerk, SOAP": 1 });
      expect(again.report.created).toEqual({});
    }
  });

  it("sees a Fault that comes with status 200, and is explained in full", async () => {
    const plan = await importHar(ledger());
    expect(results(named(plan.documents, "GetEntry"))).toEqual(["clerk, 200 allowed", "Anonymous, 200 error error"]);
    expect(plan.report.mapping).toMatchObject({ exchanges: 6, passed: 6, problems: [] });
    expect((await importHar(ledger(), plan.documents)).documents).toEqual([]);
  });

  it("keeps elements in the namespaces that the service uses", async () => {
    const qualified = soap("Move", '<led:from>1</led:from><o:trace xmlns:o="urn:other">t</o:trace>', { header: '<led:Key xmlns:led="urn:ledger">k1</led:Key>' });
    const plan = await importHar([qualified]);
    expect(broken(plan.documents)).toEqual([]);
    const rep = named(plan.documents, "Move").representation as SoapRepresentation;
    expect(rep.elementForm).toBeUndefined();
    expect(rep.namespaces).toEqual({ led: "urn:ledger", o: "urn:other" });
    expect(rep.parameters!.map((p) => p.elementPath)).toEqual(["led:Key", "from", "o:trace"]);
    expect(plan.report.mapping).toMatchObject({ passed: 1, problems: [] });
  });
});

describe("names that clash across requests", () => {
  it("leave what is sent as it is", async () => {
    const header = soap("Move", "<id>7</id>");
    const second = structuredClone(header);
    second.request.headers.push({ name: "id", value: "h1" });
    const plan = await importHar([header, second]);
    expect(broken(plan.documents)).toEqual([]);
    expect((named(plan.documents, "Move").representation as SoapRepresentation).parameters).toMatchObject([{ name: "id", in: "soap-body" }, { name: "id_2", in: "http-header", elementPath: "id" }]);
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });
});

describe("a SOAP element that is repeated only in a later import", () => {
  it("is modelled when it is one parameter, and reported when its parts are", async () => {
    const first = await importHar([soap("Move", `<tag>a</tag><lines>${line("100", 5)}</lines>`)]);
    const tags = await importHar([soap("Move", `<tag>a</tag><tag>b</tag><lines>${line("100", 5)}</lines>`)], first.documents);
    expect(tags.report.mapping).toMatchObject({ passed: 1, problems: [] });
    const lines = await importHar([soap("Move", `<tag>a</tag><lines>${line("100", 5)}${line("200", 5)}</lines>`)], first.documents);
    expect(broken(after(first.documents, lines))).toEqual([]);
    expect(problems(lines.report.mapping)).toEqual(["WASMS-M003 Not modelled: element lines/line ×1"]);
  });
});

describe("SOAP clients with different prefixes", () => {
  const element = (prefix: string, uri: string, name: string) => `<${prefix}:${name} xmlns:${prefix}="${uri}">1</${prefix}:${name}>`;
  const paths = (docs: WasmsDocument[]) => (named(docs, "Move").representation as SoapRepresentation).parameters!.map((p) => p.elementPath);
  it("give one parameter for one element", async () => {
    const plan = await importHar([soap("Move", element("c", "urn:common", "currency")), soap("Move", element("com", "urn:common", "currency"))]);
    expect(paths(plan.documents)).toEqual(["c:currency"]);
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });
  it("keep two namespaces apart that have the same prefix", async () => {
    const [one, two] = [soap("Move", element("p", "urn:a", "foo")), soap("Move", element("p", "urn:b", "bar"))];
    const plan = await importHar([one, two]);
    expect(broken(plan.documents)).toEqual([]);
    expect(Object.values((named(plan.documents, "Move").representation as SoapRepresentation).namespaces!).sort()).toEqual(["urn:a", "urn:b"]);
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
    // Across two imports as well.
    const first = await importHar([one]);
    expect((await importHar([two], first.documents)).report.mapping).toMatchObject({ passed: 1, problems: [] });
  });
});

describe("a JSON-RPC capture", () => {
  const rpc = (method: string, params: unknown) => entry("POST", "https://rpc.test/rpc", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), "application/json", { body: '{"jsonrpc":"2.0","id":1,"result":{}}' });
  it("becomes one Interaction for each method", async () => {
    const plan = await importHar([rpc("user.get", { id: 1 }), rpc("user.get", { id: 2 }), rpc("user.delete", { id: 2 })]);
    expect(broken(plan.documents)).toEqual([]);
    expect(interactions(plan.documents).map((i) => [i.name, (i.representation as { discriminator?: unknown }).discriminator])).toEqual([
      ["POST /rpc (method=user.get)", { in: "body", nameOrPath: "/method", value: "user.get" }],
      ["POST /rpc (method=user.delete)", { in: "body", nameOrPath: "/method", value: "user.delete" }],
    ]);
    expect(plan.report.mapping).toMatchObject({ passed: 3, problems: [] });
  });

  it("replaces one Interaction for all methods, from an earlier import, and loses no request", async () => {
    const calls = [rpc("user.get", { id: 1 }), rpc("user.delete", { id: 2 })];
    const plan = await importHar(calls);
    const [get, del] = interactions(plan.documents) as [Interaction, Interaction];
    const old = structuredClone(get) as Interaction & { representation: { discriminator?: unknown } };
    old.name = "POST /rpc";
    delete old.representation.discriminator;
    old.observations![0]!.evidence!.push({ ref: del.observations![0]!.evidence![0]!.ref, role: "latest" });
    const docs = [...plan.documents.filter((d) => d.id !== get.id && d.id !== del.id), old as unknown as WasmsDocument];
    const again = await importHar(calls, docs);
    const now = after(docs, again);
    expect(broken(now)).toEqual([]);
    expect(interactions(now).map((i) => i.name)).toEqual(["POST /rpc (method=user.get)", "POST /rpc (method=user.delete)"]);
    expect(again.deleted).toEqual([old.id]);
    expect(again.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });
});

/** The model with all operations in one Interaction, as imports used to leave it. */
async function collapsed(entries: HarEntry[]): Promise<{ docs: WasmsDocument[]; plan: ImportPlan; old: Interaction }> {
  const plan = await importHar(entries);
  const provenance = { origin: "observed" as const, verified: false, confidence: 0.8, source: "wasms import har", evidence: [plan.exchanges[0]!.hash] };
  const iface = plan.documents.find((d) => d.id.startsWith("ifc_"))!;
  const state = plan.documents.find((d) => d.id.startsWith("st_"))!;
  const rest = { ...iface, id: newId("interface"), name: "HTTP API at books.test", protocol: "rest", provenance } as unknown as WasmsDocument;
  const old = {
    $schema: schemaUrl("core/interaction.json"),
    id: newId("interaction"),
    interfaceRef: rest.id,
    name: "POST /graphql",
    protocol: "rest",
    representation: { method: "POST", path: "/graphql", requestContentType: "application/json", parameters: ["query", "variables", "operationName"].map((name) => ({ name, in: "body", bodyPath: `/${name}`, shape: { kind: "opaque" } })) },
    safety: "state-changing",
    observations: [{ id: newId("observation"), name: "Anonymous, 200", stateRef: state.id, disposition: "allowed", response: { status: 200 }, evidence: [{ ref: plan.exchanges[0]!.hash, role: "first" }, { ref: plan.exchanges.at(-1)!.hash, role: "latest" }], provenance }],
    provenance,
  } as unknown as Interaction;
  const others = plan.documents.filter((d) => !d.id.startsWith("int_") && d !== iface);
  return { docs: [...others, rest, old as unknown as WasmsDocument], plan, old };
}
const pair = () => [gql({ query: "query A { a }" }, { data: { a: 1 } }), gql({ query: "query B { b }" }, { data: { b: 1 } })];

describe("an application that was imported with all operations in one Interaction", () => {
  it("gets one for each, in place of the old one", async () => {
    const { docs, old } = await collapsed(pair());
    const plan = await importHar(pair(), docs);
    expect(plan.deleted).toEqual([old.id, old.interfaceRef]);
    const now = after(docs, plan);
    expect(broken(now)).toEqual([]);
    expect(interactions(now).map((i) => i.name)).toEqual(["query A", "query B"]);
    expect(plan.report.notes).toContain("Replaced POST /graphql by an Interaction for each operation that is sent there.");
    expect(plan.report.mapping).toMatchObject({ passed: 2, problems: [] });
  });

  it("keeps the old one when somebody has worked on it, or when requests that it came from are missing", async () => {
    const { docs, old } = await collapsed(pair());
    const described = docs.map((d) => (d.id === old.id ? { ...d, description: "The API." } : d)) as WasmsDocument[];
    const worked = await importHar(pair(), described);
    expect(worked.deleted).toEqual([]);
    expect(worked.report.notes.join()).toMatch(/because somebody has worked on it/);
    // The check says that both now claim the same requests.
    expect(worked.report.mapping.passed).toBe(0);
    expect(worked.report.mapping.problems.every((p) => p.rule === "WASMS-M002" && p.message.includes(old.id))).toBe(true);
    const part = await importHar(pair().slice(0, 1), docs);
    expect(part.deleted).toEqual([]);
    expect(part.report.notes.join()).toMatch(/because this capture lacks requests/);
  });

  it("is replaced in a store too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wasms-ops-"));
    const store = await SqliteStore.open(dir, { create: true });
    try {
      const { docs, plan } = await collapsed(pair());
      await store.createApp("app", { documents: docs, exchanges: plan.exchanges }, { source: "import" });
      await importIntoStore(store, "app", pair(), { format: "har" });
      expect(interactions((await store.listDocuments("app")).map((d) => d.document)).map((i) => i.name).sort()).toEqual(["query A", "query B"]);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the mapping checks", () => {
  /** What the checks say after one change to a model that explains its capture. */
  async function changed(entries: HarEntry[], name: string, change: (i: Interaction, docs: WasmsDocument[]) => void): Promise<string[]> {
    const plan = await importHar(entries);
    expect(plan.report.mapping.problems).toEqual([]);
    const docs = structuredClone(plan.documents);
    change(named(docs, name), docs);
    return problems(await checkMapping(new Graph(docs), plan.exchanges));
  }
  const rep = <T>(i: Interaction) => i.representation as unknown as T;
  const orders = () => [
    entry("GET", "https://shop.test/api/orders/1?tag=a&tag=b", undefined, undefined, { body: "{}" }, { "X-Trace": "t" }),
    entry("GET", "https://shop.test/api/orders/2", undefined, undefined, { status: 404, body: "{}" }),
    entry("POST", "https://shop.test/api/orders", '{"items":[{"sku":"a"},{"sku":"b","qty":2}],"note":null}', "application/json", { status: 201, body: "{}" }),
  ];

  it("pass on what the importer makes of REST traffic with lists, repeated and null values", async () => {
    const plan = await importHar(orders());
    expect(broken(plan.documents)).toEqual([]);
    expect(plan.report.mapping).toMatchObject({ exchanges: 3, passed: 3, problems: [] });
  });

  it("pass when a later request repeats a parameter that was sent once before", async () => {
    const get = (query: string) => entry("GET", `https://shop.test/api/items?${query}`, undefined, undefined, { body: "[]" });
    const form = (body: string) => entry("POST", "https://shop.test/api/items", body, "application/x-www-form-urlencoded", { body: "{}" });
    const plan = await importHar([get("tag=a"), get("tag=a&tag=b"), form("id=1"), form("id=1&id=2")]);
    expect(problems(plan.report.mapping)).toEqual([]);
    // Also when the first request came in an earlier import, whose model nobody has worked on.
    const first = await importHar([get("tag=a")]);
    expect(problems((await importHar([get("tag=a&tag=b")], first.documents)).report.mapping)).toEqual([]);
  });

  it("read form fields whose names look like JSON pointers", async () => {
    const plan = await importHar([entry("POST", "https://shop.test/api/form", "%2Faction=save&b=1", "application/x-www-form-urlencoded", { body: "{}" })]);
    expect(plan.report.mapping).toMatchObject({ passed: 1, problems: [] });
  });

  it("know an operation without a name by its document when the model has another hash", async () => {
    const other = `sha256:${"ef".repeat(32)}`;
    expect(await changed(books(), "query { book }", (i) => (rep<GraphqlRepresentation>(i).documentHash = other))).toEqual([]);
    const { documents } = await importHar(books());
    rep<GraphqlRepresentation>(named(documents, "query { book }")).documentHash = other;
    expect((await importHar(books(), documents)).report.created).toEqual({});
  });

  it("find a header and a variable that share one name, and so one Input", async () => {
    const send = (headers: Headers) => gql({ query: "query A($tenant: ID) { a(t: $tenant) }", variables: { tenant: "7" } }, { data: { a: 1 } }, headers);
    const model = await importHar([send({}), send({ tenant: "t1" })]);
    const { variables, headers } = rep<GraphqlRepresentation>(named(model.documents, "query A"));
    expect([variables![0]!.name, headers![0]!.name]).toEqual(["tenant", "tenant"]);
    expect(problems(model.report.mapping)).toContain("WASMS-M004 Rebuilt from the model, the request has other variables ×1");
  });

  it("find an exchange without an Interaction, or with two", async () => {
    expect(await changed(books(), "query Book", (i) => (rep<GraphqlRepresentation>(i).operationName = "Books"))).toEqual(["WASMS-M002 POST /graphql (query Book) belongs to no Interaction ×4"]);
    expect(await changed(ledger(), "Ping", (i) => (rep<SoapRepresentation>(i).namespace = "urn:other"))).toEqual(["WASMS-M002 POST /services/ledger belongs to no Interaction ×1"]);
    expect(await changed(orders(), "GET /api/orders/{orderId}", (i) => (rep<{ path: string }>(i).path = "/order/{orderId}"))).toHaveLength(2);
    const twice = await changed(orders(), "GET /api/orders/{orderId}", (i, docs) => docs.push({ ...structuredClone(i), id: newId("interaction"), name: "Copy", observations: [] } as unknown as WasmsDocument));
    expect(twice).toHaveLength(2);
    expect(twice[0]).toMatch(/GET \/api\/orders\/1 belongs to .* and to Copy/);
  });

  it("find what is not modelled, or does not fit", async () => {
    const drop = (key: string, name: string) => (i: Interaction) => {
      const r = rep<Record<string, Array<{ name: string }>>>(i);
      r[key] = r[key]!.filter((p) => p.name !== name);
      for (const o of i.observations ?? []) o.inputs = (o.inputs ?? []).filter((x) => x.parameter !== name);
    };
    expect(await changed(books(), "query Book", drop("variables", "id"))).toEqual(["WASMS-M003 Not modelled: variable id ×4"]);
    expect(await changed(books(), "query Book", drop("arguments", "stars"))).toEqual(["WASMS-M003 Not modelled: argument book.reviews(filter/stars) ×4"]);
    expect(await changed(ledger(), "PostEntry", drop("parameters", "line"))).toEqual(["WASMS-M003 Not modelled: element lines/line/@currency ×1", "WASMS-M003 Not modelled: element lines/line/account ×1", "WASMS-M003 Not modelled: element lines/line/amount ×1", "WASMS-M003 Not modelled: element lines/line ×1"]);
    expect(await changed(orders(), "GET /api/orders/{orderId}", drop("parameters", "X-Trace"))).toEqual(["WASMS-M003 Not modelled: header X-Trace ×1"]);
    expect(await changed(orders(), "POST /api/orders", drop("parameters", "note"))).toEqual(["WASMS-M003 Not modelled: body field note ×1"]);
    const shape = (name: string, value: unknown) => (i: Interaction) => void (rep<{ parameters: Array<{ name: string; shape: unknown }> }>(i).parameters.find((p) => p.name === name)!.shape = value);
    // Only the request that the server accepted says what the parameter takes.
    expect(await changed(orders(), "GET /api/orders/{orderId}", shape("orderId", { kind: "uuid" }))).toEqual(["WASMS-M003 orderId does not fit its Shape: it is not a UUID ×1"]);
    expect(await changed(orders(), "POST /api/orders", shape("items", { kind: "json-array", items: { shape: { kind: "json-object", properties: [{ key: "sku", shape: { kind: "string" } }] } } }))).toEqual(["WASMS-M003 Not modelled: items/*/qty, which its Shape does not name ×1"]);
  });

  it("find a request that the model does not give back", async () => {
    // Every value is modelled, but the elements would be sent in another namespace.
    expect(await changed(ledger(), "Ping", (i) => (rep<SoapRepresentation>(i).soapVersion = "1.1"))).toEqual(["WASMS-M004 Rebuilt from the model, the request has other elements in the envelope ×1"]);
    expect((await changed(ledger(), "GetEntry", (i) => delete rep<SoapRepresentation>(i).elementForm)).filter((p) => p.startsWith("WASMS-M004"))).toEqual(["WASMS-M004 Rebuilt from the model, the request has other elements in the envelope ×3"]);
    const wrong = (name: string, literal: unknown) => (i: Interaction) => void ((i.observations![0] as Observation).inputs!.find((x) => x.parameter === name)!.literal = literal as string);
    expect(await changed(books(), "query Book", wrong("first", 50))).toEqual(["WASMS-M004 bob@books.test, 200 gives first another value than its exchange sends ×1"]);
    expect(await changed(ledger(), "GetEntry", wrong("id", "70"))).toEqual(["WASMS-M004 clerk, 200 gives id another value than its exchange sends ×1"]);
    expect(await changed(orders(), "GET /api/orders/{orderId}", wrong("tag", ["a"]))).toEqual(["WASMS-M004 Anonymous, 200 gives tag another value than its exchange sends ×1"]);
  });

  it("warn of signatures that are too loose, of several operations in one and of one in several", async () => {
    const loose = await changed(books(), "query Book", (i) => (i.observations![0]!.response!.signature = [{ condition: "$statusCode == 200" }]));
    expect(loose).toEqual(["WASMS-M005 The signature of bob@books.test, 200 (allowed) also matches bob@books.test, 200 denied (denied) ×1", "WASMS-M005 The signature of bob@books.test, 200 (allowed) also matches Anonymous, 200 unauthenticated (unauthenticated) ×1"]);

    const { docs, plan } = await collapsed(pair());
    expect(problems(await checkMapping(new Graph(docs), plan.exchanges))).toEqual(["WASMS-M006 Its requests call 2 GraphQL operations, but it is modelled as rest ×2"]);
    const act = (action: string, extra: object) => entry("POST", "https://x.test/api/do", JSON.stringify({ action, ...extra }), "application/json", { body: "{}" });
    const actions = await importHar([act("save", { a: 1 }), act("remove", { b: 1 })]);
    expect(problems(actions.report.mapping)).toEqual(["WASMS-M006 The body field action has 2 values (save, remove) and may say which operation is meant. A discriminator would tell them apart. ×2"]);

    const split = await importHar([entry("GET", "https://shop.test/api/orders/1", undefined, undefined, { body: "{}" }), entry("GET", "https://shop.test/api/orders/2", undefined, undefined, { body: "{}" })]);
    const [one] = interactions(split.documents);
    const own = (n: number) => ({ ...structuredClone(one!), id: newId("interaction"), name: `GET /api/orders/${n}`, representation: { method: "GET", path: `/orders/${n}` }, observations: [] }) as unknown as WasmsDocument;
    const report = await checkMapping(new Graph([...split.documents.filter((d) => d.id !== one!.id), own(1), own(2)]), split.exchanges);
    expect(report.problems.map((p) => p.rule)).toEqual(["WASMS-M007"]);
    expect(report.passed).toBe(2);
  });

  it("leave out what no capture holds, and do not pass a body that was cut", async () => {
    const plan = await importHar(orders());
    const scan: Exchange = { ...plan.exchanges[0]!, source: "scanner" };
    const cut: Exchange = { ...plan.exchanges[2]!, truncated: { part: "request-body", originalSize: 9e5, originalHash: plan.exchanges[2]!.hash } };
    const graph = new Graph(plan.documents);
    const report = await checkMapping(graph, [scan, cut]);
    expect(report).toMatchObject({ exchanges: 1, passed: 0, notChecked: 1, problems: [] });
    expect(describeMapping(report)[0]).toBe("mapping: 0 of 1 exchange pass, 1 not checked because the stored body is cut");
  });
});
