import { describe, expect, it } from "vitest";
import {
  classifyExchange, Graph, entriesOf, graphqlBatch, graphqlDocumentHash, graphqlError, isSoapFault, jsonRpcMethod, normalizeGraphqlDocument, readGraphql, readInputs, readSoap, requestInputs, requestParameters, withGraphqlArguments,
  type CapturedRequest, type HarEntry, type Interaction, type WasmsDocument,
} from "./index.js";

const post = (body: string, type = "application/json", headers: Record<string, string> = {}): CapturedRequest => ({ method: "POST", url: "https://a.test/graphql", headers: Object.entries({ "Content-Type": type, ...headers }).map(([name, value]) => ({ name, value })), body });
const gql = (payload: unknown) => post(JSON.stringify(payload));
const DOC = `query Find($id: ID!, $n: Int = 5, $tags: [String!]) {
  mine: book(id: $id, lang: EN, where: { year: 1965, by: $id, in: [1, 2] }) { ...F }
}
fragment F on Book { covers(size: "s", odd: null) { url } }`;

describe("reading GraphQL requests", () => {
  it("gives the operation, its variables and the values in its document", () => {
    const call = readGraphql(gql({ query: DOC, variables: { id: "7", extra: 1 } }))!;
    expect(call).toMatchObject({ operationType: "query", operationName: "Find", fields: ["mine"], unknown: [] });
    expect(call.variables).toEqual([
      { name: "id", value: "7", required: true, shape: { kind: "string" } },
      { name: "n", required: false, shape: { kind: "integer" } },
      { name: "tags", required: false, shape: { kind: "json-array", items: { shape: { kind: "string" } } } },
      { name: "extra", value: 1, required: false },
    ]);
    expect(call.arguments).toEqual([
      { fieldPath: "mine", argument: "lang", value: "EN" },
      { fieldPath: "mine", argument: "where", valuePath: "/year", value: 1965 },
      { fieldPath: "mine", argument: "where", valuePath: "/in", value: [1, 2] },
      { fieldPath: "mine.covers", argument: "size", value: "s" },
      { fieldPath: "mine.covers", argument: "odd", value: null },
    ]);
  });

  it("takes only what is GraphQL", () => {
    for (const payload of [{ query: "dune" }, { query: "" }, { query: "fragment F on B { a }" }, { query: "query A { a } query B { b }" }, [], "x", null]) expect(readGraphql(gql(payload))).toBeUndefined();
    expect(readGraphql(gql({ query: "query A { a } query B { b }", operationName: "B" }))?.operationName).toBe("B");
    expect(readGraphql({ method: "GET", url: "https://a.test/search?query=dune", headers: [] })).toBeUndefined();
    // A fragment that contains itself does not loop.
    expect(readGraphql(gql({ query: "{ a { ...F } } fragment F on A { b(x: 1) { ...F } }" }))?.arguments).toHaveLength(1);
  });

  it("takes a batch apart, each operation with its own answer", () => {
    const sent = [{ query: "query A { a }" }, { query: "query B { b }" }, { query: "query A { a }" }, { query: "{ c(x: 1) }" }];
    const batch = (payload: unknown, answer: unknown) => ({ request: { method: "POST", url: "https://a.test/graphql", headers: [], postData: { mimeType: "application/json", text: JSON.stringify(payload) } }, response: { status: 200, headers: [], content: { mimeType: "application/json", text: JSON.stringify(answer) } } }) as HarEntry;
    const answers = (entries: HarEntry[] | undefined) => entries?.map((e) => JSON.parse(e.response!.content!.text!) as unknown);
    const whole = batch(sent, [1, 2, 3, 4]);
    expect(graphqlBatch(whole)?.map((e) => JSON.parse(e.request.postData!.text!) as unknown)).toEqual(sent);
    expect(answers(graphqlBatch(whole))).toEqual([1, 2, 3, 4]);
    // One answer to all of them, such as a refusal, is the answer to each.
    expect(answers(graphqlBatch(batch(sent.slice(0, 2), { errors: [] })))).toEqual([{ errors: [] }, { errors: [] }]);
    for (const other of [[{ a: 1 }], [{ query: "shoes" }], [], { query: "{ a }" }]) expect(graphqlBatch(batch(other, {}))).toBeUndefined();

    const of = (representation: object, entry = whole) => answers(entriesOf({ protocol: "graphql", representation: { path: "/graphql", operationType: "query", ...representation } as never }, entry));
    expect(of({ operationName: "A" })).toEqual([1, 3]);
    expect(of({ documentHash: "sha256:0", document: "{ c(x: 2) }" })).toEqual([4]);
    expect(of({ operationName: "Z" })).toEqual([]);
    expect(of({ operationName: "Z" }, batch({ query: "{ a }" }, 1))).toEqual([1]);
  });

  it("gives one hash to one operation, whatever its layout and values", async () => {
    expect(await graphqlDocumentHash('{ book(id: 7, name: "a", on: true) { title } }')).toBe(await graphqlDocumentHash('# c\n{\n book(id: 8, name: "", on: false) {\n title } }'));
    expect(await graphqlDocumentHash("{ book(id: 7) { title } }")).not.toBe(await graphqlDocumentHash("{ book(id: 7) { title author } }"));
    expect(normalizeGraphqlDocument("not graphql")).toBe("not graphql");
  });

  it("writes values into a document and leaves the rest of it alone", () => {
    const { document, missing } = withGraphqlArguments(DOC, "Find", [
      { fieldPath: "mine", argument: "lang", value: "FR" },
      { fieldPath: "mine", argument: "where", valuePath: "/year", value: 2000 },
      { fieldPath: "mine.covers", argument: "size", value: 'a"b' },
      { fieldPath: "mine", argument: "gone", value: 1 },
    ]);
    expect(document).toBe(DOC.replace("EN", "FR").replace("1965", "2000").replace('"s"', '"a\\"b"'));
    expect(missing.map((m) => m.argument)).toEqual(["gone"]);
  });
});

const envelope = (body: string, header = "", ns = "http://schemas.xmlsoap.org/soap/envelope/") =>
  post(`<e:Envelope xmlns:e="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${header && `<e:Header>${header}</e:Header>`}<e:Body>${body}</e:Body></e:Envelope>`, "text/xml", { SOAPAction: '"urn:x#Do"' });

describe("reading SOAP requests", () => {
  it("gives the operation, its elements, attributes and headers", () => {
    const call = readSoap(envelope('<a:Do xmlns:a="urn:x" mode="fast"><a:id xsi:type="int">7</a:id><a:to><a:name>A &amp; B</a:name></a:to><a:gone xsi:nil="true"/><a:tag>1</a:tag><a:tag>2</a:tag></a:Do>', '<t:Tx xmlns:t="urn:t" e:mustUnderstand="1">9</t:Tx>'))!;
    expect(call).toMatchObject({ soapVersion: "1.1", soapAction: "urn:x#Do", operation: "Do", namespace: "urn:x", namespaces: { t: "urn:t" } });
    expect(call.elementForm).toBeUndefined();
    expect(call.parts).toEqual([
      { in: "soap-header", elementPath: "t:Tx", value: "9" },
      { in: "soap-body", elementPath: "@mode", value: "fast" },
      { in: "soap-body", elementPath: "id", value: "7" },
      { in: "soap-body", elementPath: "to/name", value: "A & B" },
      { in: "soap-body", elementPath: "gone", value: null },
      { in: "soap-body", elementPath: "tag", repeatable: true, value: ["1", "2"] },
    ]);
    expect(call.valuesAt("soap-body", "to")).toEqual([{ name: "A & B" }]);
  });

  it("sees elements without a namespace, SOAP 1.2, and what is no SOAP", () => {
    expect(readSoap(envelope('<a:Do xmlns:a="urn:x"><id>7</id></a:Do>'))).toMatchObject({ elementForm: "unqualified", parts: [{ elementPath: "id" }] });
    const v12 = { ...envelope('<Do xmlns="urn:x"/>', "", "http://www.w3.org/2003/05/soap-envelope"), headers: [{ name: "Content-Type", value: 'application/soap+xml; action="urn:x#Do"' }] };
    expect(readSoap(v12)).toMatchObject({ soapVersion: "1.2", soapAction: "urn:x#Do", parts: [] });
    for (const body of ["<Envelope/>", "<e:Envelope", '<Envelope xmlns="urn:other"><Body/></Envelope>', '{"Envelope":1}']) expect(readSoap(post(body, "text/xml"))).toBeUndefined();
  });

  it("uses the prefixes of the model", () => {
    const call = readSoap(envelope('<a:Do xmlns:a="urn:x"><a:i/><z:k xmlns:z="urn:t">1</z:k></a:Do>'), { t: "urn:t" })!;
    expect(call.parts.map((p) => p.elementPath)).toEqual(["i", "t:k"]);
  });
});

describe("inputs, JSON-RPC and repeated values", () => {
  it("reads the values of an Interaction's parameters for each protocol", () => {
    const graphql = { protocol: "graphql", representation: { path: "/graphql", operationType: "query", variables: [{ name: "id" }, { name: "by", path: "/id" }, { name: "n" }], arguments: [{ name: "language", fieldPath: "mine", argument: "lang" }] } } as unknown as Interaction;
    expect(readInputs(graphql, gql({ query: DOC, variables: { id: "7" } }), "/graphql")).toEqual([{ parameter: "id", literal: "7" }, { parameter: "by", literal: "7" }, { parameter: "language", literal: "EN" }]);
    const soap = { protocol: "soap", representation: { path: "/", operation: "Do", parameters: [{ name: "id", in: "soap-body", elementPath: "id" }, { name: "tag", in: "soap-body", elementPath: "tag", repeatable: true }, { name: "SOAPAction", in: "http-header" }] } } as unknown as Interaction;
    expect(readInputs(soap, envelope('<a:Do xmlns:a="urn:x"><a:id>7</a:id><a:tag>1</a:tag></a:Do>'), "/")).toEqual([{ parameter: "id", literal: "7" }, { parameter: "tag", literal: ["1"] }, { parameter: "SOAPAction", literal: '"urn:x#Do"' }]);
  });

  it("keeps null and every value of a repeated parameter", () => {
    const request = { ...gql({ a: null }), url: "https://a.test/x?t=1&t=2&u=3" };
    const { parameters, template } = requestParameters(request, "/x");
    expect(parameters.map((p) => [p.name, p.repeatable])).toEqual([["t", true], ["u", undefined], ["a", undefined]]);
    expect(requestInputs(parameters, template, request, "/x")).toEqual([{ parameter: "t", literal: ["1", "2"] }, { parameter: "u", literal: "3" }, { parameter: "a", literal: null }]);
  });

  it("tells JSON-RPC methods apart", () => {
    expect(jsonRpcMethod(gql({ jsonrpc: "2.0", method: "user.get" }))).toEqual({ in: "body", nameOrPath: "/method", value: "user.get" });
    expect(jsonRpcMethod(gql({ method: "user.get" }))).toBeUndefined();
  });
});

describe("results under status 200", () => {
  const graph = new Graph([
    { id: "ifc_01M8QEDC0S0000000000000001", protocol: "graphql", name: "G" },
    { id: "ifc_01M8QEDC0S0000000000000002", protocol: "soap", name: "S" },
    { id: "ifc_01M8QEDC0S0000000000000003", protocol: "rest", name: "R" },
  ] as unknown as WasmsDocument[]);
  const entry = (text: string, status = 200) => ({ request: { method: "POST", url: "https://a.test/", headers: [] }, response: { status, headers: [], content: { text } } }) as unknown as HarEntry;
  const says = (n: number, e: HarEntry) => classifyExchange(graph, `ifc_01M8QEDC0S000000000000000${n}`, e).disposition;
  const error = (code: string | undefined, data: unknown = null) => JSON.stringify({ data, errors: [{ message: "m", ...(code ? { extensions: { code } } : {}) }] });

  it("come from the GraphQL error", () => {
    expect(["FORBIDDEN", "UNAUTHENTICATED", "BAD_USER_INPUT", "OTHER", "constructor", undefined].map((c) => says(1, entry(error(c))))).toEqual(["denied", "unauthenticated", "invalid", "error", "error", "error"]);
    // Part of the data is there.
    expect(says(1, entry(error("FORBIDDEN", { a: 1, b: null })))).toBe("partial");
    expect(says(1, entry(error(undefined), 401))).toBe("unauthenticated");
    expect(says(3, entry(error("FORBIDDEN")))).toBe("allowed");
    expect(graphqlError(entry('{"data":{}}'))).toBeUndefined();
  });

  it("come from the codes that WS-Security has for its Faults, whatever the status", () => {
    const fault = (code: string, status: number) => entry(`<s:Envelope xmlns:s="x"><s:Body><s:Fault>${code}</s:Fault></s:Body></s:Envelope>`, status);
    for (const code of ["FailedAuthentication", "MessageExpired", "InvalidSecurityToken"]) {
      expect(says(2, fault(`<faultcode>wsse:${code}</faultcode>`, 500))).toBe("unauthenticated");
      expect(says(2, fault(`<s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>wsse:${code}</s:Value></s:Subcode></s:Code>`, 400))).toBe("unauthenticated");
    }
    // What the application says in the detail is no fault code.
    expect(says(2, fault("<faultcode>s:Client</faultcode><detail><Code><Value>MessageExpired</Value></Code></detail>", 500))).toBe("error");
    expect(says(2, fault("<faultcode>s:Client</faultcode><faultstring>FailedAuthentication</faultstring>", 500))).toBe("error");
  });

  it("come from the SOAP Fault", () => {
    const fault = entry('<s:Envelope xmlns:s="x"><s:Body>\n<s:Fault/></s:Body></s:Envelope>');
    expect(isSoapFault(fault)).toBe(true);
    expect(says(2, fault)).toBe("error");
    expect(says(2, entry("<s:Body><r>a Fault</r></s:Body>"))).toBe("allowed");
    // The status says more than that there is a Fault.
    const text = fault.response!.content!.text!;
    expect([400, 401, 403, 500].map((status) => says(2, entry(text, status)))).toEqual(["invalid", "unauthenticated", "denied", "error"]);
  });
});
