import { Graph, readGraphql, readSoap, type CapturedRequest, type Interaction, type JsonValue, type WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
import { materializeInteraction } from "./index.js";

const scope = { id: "scp_01M8QEDC0S0000000000000001", name: "a.test", baseUrl: "https://a.test" };
function render(protocol: string, representation: object, literals: Record<string, JsonValue>) {
  const iface = { id: "ifc_01M8QEDC0S0000000000000001", targetScopeRef: scope.id, name: "I", protocol };
  const interaction = { id: "int_01M8QEDC0S0000000000000001", interfaceRef: iface.id, name: "X", protocol, representation, observations: [{ id: "o", inputs: Object.entries(literals).map(([parameter, literal]) => ({ parameter, literal })) }] };
  const template = materializeInteraction(new Graph([scope, iface] as unknown as WasmsDocument[]), interaction as unknown as Interaction, { observationId: "o", children: false });
  const { request } = template;
  return { template, body: request.body!.text, sent: { ...request, body: request.body!.text } as CapturedRequest };
}

describe("GraphQL inline arguments", () => {
  const rep = { path: "/graphql", operationType: "query", operationName: "B", document: 'query B { book(id: 7, sort: NEWEST, where: { by: "x" }) { title } }' };
  it("are written into the document", () => {
    const args = [{ name: "id", fieldPath: "book", argument: "id" }, { name: "sort", fieldPath: "book", argument: "sort" }, { name: "by", fieldPath: "book", argument: "where", valuePath: "/by" }];
    const { template, body } = render("graphql", { ...rep, arguments: args }, { id: 8, sort: "OLDEST", by: "y" });
    expect(JSON.parse(body).query).toBe('query B { book(id: 8, sort: OLDEST, where: { by: "y" }) { title } }');
    expect(template.diagnostics).toEqual([]);
  });
  it("are reported when the document has no place for them", () => {
    const { template } = render("graphql", { ...rep, arguments: [{ name: "page", fieldPath: "book", argument: "page" }] }, { page: 2 });
    expect(template.diagnostics.map((d) => d.code)).toEqual(["graphql-argument-not-applied"]);
  });
  it("keep a null variable", () => {
    const { sent } = render("graphql", { path: "/graphql", operationType: "query", document: "query ($a: Int) { x(a: $a) }", variables: [{ name: "a" }] }, { a: null });
    expect(readGraphql(sent)!.variables).toMatchObject([{ name: "a", value: null }]);
  });
});

describe("SOAP elements", () => {
  const soap = (extra: object, parameters: object[], literals: Record<string, JsonValue>) => render("soap", { path: "/s", soapVersion: "1.1", operation: "Do", namespace: "urn:x", ...extra, parameters }, literals);
  const body = (name: string, more: object = {}) => ({ name, in: "soap-body", elementPath: name, ...more });

  it("can hold parts, lists, attributes and nil", () => {
    const line = [{ "@currency": "EUR", account: "1 & 2", tag: ["a", "b"] }, { account: "3", "#text": undefined as unknown as JsonValue }].map((l) => JSON.parse(JSON.stringify(l)) as JsonValue);
    const { sent } = soap({}, [body("line", { elementPath: "lines/line", repeatable: true }), body("note"), body("kind", { elementPath: "@kind" })], { line, note: null, kind: "k" });
    const call = readSoap(sent)!;
    expect(call.valuesAt("soap-body", "lines/line")).toEqual(line);
    expect(call.valuesAt("soap-body", "note")).toEqual([null]);
    expect(call.valuesAt("soap-body", "@kind")).toEqual(["k"]);
  });

  it("are without a namespace, or in another one, when the model says so", () => {
    const local = soap({ elementForm: "unqualified" }, [body("id")], { id: "7" });
    expect(readSoap(local.sent)).toMatchObject({ elementForm: "unqualified", namespace: "urn:x", parts: [{ elementPath: "id", value: "7" }] });
    const other = soap({ namespaces: { o: "urn:other" } }, [body("o:trace"), { name: "Key", in: "soap-header", elementPath: "o:Key" }], { "o:trace": "t", Key: "k" });
    expect(readSoap(other.sent, { o: "urn:other" })!.parts).toEqual([{ in: "soap-header", elementPath: "o:Key", value: "k" }, { in: "soap-body", elementPath: "o:trace", value: "t" }]);
    expect(other.body).toContain('xmlns:o="urn:other"');
  });
});
