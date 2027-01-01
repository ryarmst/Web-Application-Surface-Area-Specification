// Requests built from parameter defaults, without an Observation (ADR 0033).
import { Graph, type WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
import { materialize, materializeInteraction, NOT_MATERIALISED, toRawRequest } from "./index.js";

const ref = (type: string, n = 1) => `${type}_01KC000000000000000000000${n}`;
const schema = (name: string) => `https://wasms.dev/schemas/0.6/core/${name}.json`;
const provenance = { origin: "manual", verified: true, confidence: 1 };

function graph(protocol: string, representation: object, observations: object[] = []) {
  const docs = [
    { $schema: schema("target-scope"), id: ref("tgt"), applicationRef: ref("app"), name: "Shop API", urlRegex: "^https://p\\.test/", baseUrl: "https://p.test", provenance },
    { $schema: schema("interface"), id: ref("ifc"), applicationRef: ref("app"), targetScopeRef: ref("tgt"), name: "API", protocol, provenance },
    { $schema: schema("principal"), id: ref("prn"), applicationRef: ref("app"), name: "Alice", owns: [{ entityRef: ref("ent"), literal: "1001" }], provenance },
    { $schema: schema("principal"), id: ref("prn", 2), applicationRef: ref("app"), name: "Bob", owns: [{ entityRef: ref("ent"), literal: "2002" }], provenance },
    { $schema: schema("state"), id: ref("st"), applicationRef: ref("app"), name: "Alice", principalRef: ref("prn"), request: { inputs: [{ location: "header", name: "X-User", literal: "alice" }] }, provenance },
    { $schema: schema("interaction"), id: ref("int"), interfaceRef: ref("ifc"), name: "Order", protocol, representation, observations, provenance },
  ];
  return new Graph(docs as unknown as WasmsDocument[]);
}

const orderId = { name: "orderId", in: "path", presence: "required", entityRef: ref("ent"), shape: { kind: "integer" } };
const rest = (parameters: object[]) => ({ method: "POST", path: "/orders/{orderId}", requestContentType: "application/json", parameters });

describe("requests from defaults", () => {
  it("fill each parameter from its default and say what the request rests on", () => {
    const g = graph("rest", rest([
      { ...orderId, default: { roleRelative: { ownership: "self" } } },
      { name: "note", in: "body", bodyPath: "/note", presence: "required", shape: { kind: "string" }, default: { literal: "hello" } },
      { name: "gift", in: "body", bodyPath: "/gift", presence: "optional", shape: { kind: "boolean" }, default: { literal: false } },
      { name: "coupon", in: "query", presence: "optional", shape: { kind: "string" } },
      { name: "key", in: "header", presence: "required", shape: { kind: "uuid" }, default: { generated: { strategy: "uuid" } } },
    ]));
    const t = materialize(g, { interactionId: ref("int"), stateId: ref("st") });
    expect(t.source.basis).toBe("defaults");
    expect(t.request.url).toBe("https://p.test/orders/1001");
    expect(t.request.body!.text).toBe('{"note":"hello","gift":false}');
    expect(t.request.headers).toContainEqual({ name: "X-User", value: "alice" });
    expect(t.diagnostics).toEqual([]);
    const value = (id: string) => t.slots.find((s) => s.id === id)!.value;
    expect(value("orderId")).toEqual({ kind: "role-relative", value: "1001", fromDefault: true });
    expect(value("note")).toEqual({ kind: "literal", value: "hello", fromDefault: true });
    expect(value("key")).toEqual({ kind: "generated", generated: { strategy: "uuid" }, fromDefault: true });
    expect(value("coupon")).toEqual({ kind: "missing" });
    // A default is a base value like any other: the slot is an insertion point.
    expect(t.slots.filter((s) => s.insertable).map((s) => s.id)).toEqual(["orderId", "note", "gift", "coupon", "key"]);
  });

  it("report a required parameter that has no default", () => {
    const t = materialize(graph("rest", rest([orderId, { name: "note", in: "body", bodyPath: "/note", shape: { kind: "string" } }])), { interactionId: ref("int") });
    expect(t.diagnostics).toEqual([{ code: "no-default", message: "Parameter orderId is required and has no default, and no Observation was given.", target: "orderId" }]);
    expect(t.request.url).toBe("https://p.test/orders/${orderId}");
    // A value the caller gives is as good as a default.
    expect(materialize(graph("rest", rest([orderId])), { interactionId: ref("int"), values: { orderId: 5 } }).diagnostics).toEqual([]);
  });

  it("leave a request from an Observation as the Observation has it", () => {
    const g = graph("rest", rest([{ ...orderId, default: { literal: 7 } }, { name: "coupon", in: "query", shape: { kind: "string" }, default: { literal: "SPRING" } }]), [
      { id: ref("obs"), stateRef: ref("st"), inputs: [{ parameter: "orderId", literal: 2002 }] },
    ]);
    const t = materialize(g, { interactionId: ref("int"), observationId: ref("obs") });
    expect(t.source.basis).toBe("observation");
    expect(t.request.url).toBe("https://p.test/orders/2002");
    expect(t.slots.some((s) => s.value.fromDefault)).toBe(false);
    expect(materialize(g, { interactionId: ref("int") }).request.url).toBe("https://p.test/orders/7?coupon=SPRING");
  });

  it("work for GraphQL variables and arguments, and for SOAP elements", () => {
    const gql = graph("graphql", {
      path: "/graphql",
      operationType: "query",
      operationName: "Order",
      document: "query Order($id: ID!) { order(id: $id, first: 10) { id } }",
      variables: [{ name: "id", presence: "required", shape: { kind: "string" }, default: { literal: "1001" } }],
      arguments: [{ name: "first", fieldPath: "order", argument: "first", shape: { kind: "integer" }, default: { literal: 5 } }],
    });
    const body = JSON.parse(materialize(gql, { interactionId: ref("int") }).request.body!.text);
    expect(body.variables).toEqual({ id: "1001" });
    expect(body.query).toContain("first: 5");
    const soap = graph("soap", { path: "/ws", soapVersion: "1.1", operation: "GetOrder", namespace: "urn:orders", parameters: [{ name: "orderId", in: "soap-body", presence: "required", shape: { kind: "integer" }, default: { literal: 1001 } }] });
    expect(materialize(soap, { interactionId: ref("int") }).request.body!.text).toContain("<orderId>1001</orderId>");
  });
});

describe("what is never built (ADR 0036)", () => {
  it("is a request that the Application sends", () => {
    const g = graph("rest", rest([{ ...orderId, default: { literal: 7 } }]));
    const interaction = { ...g.interactions[0]!, direction: "outbound" as const };
    const t = materializeInteraction(g, interaction, { stateId: ref("st") });
    expect(t.diagnostics.map((d) => d.code)).toEqual(["outbound"]);
    expect(t.slots).toEqual([]);
    // The stand-in doesn't carry the Application's address, so a caller that ignores the diagnostic sends nothing to it.
    expect(t.sendable).toBe(false);
    expect(t.request).toEqual({ method: "GET", url: NOT_MATERIALISED, headers: [] });
  });

  it("is GraphQL over WebSocket, by the Interface or by the operation", () => {
    const rep = { path: "/graphql", operationType: "subscription", operationName: "S", document: "subscription S { orders { id } }" };
    const own = graph("graphql", { ...rep, transport: "websocket" });
    expect(materialize(own, { interactionId: ref("int") }).diagnostics).toEqual([{ code: "unsupported-transport", message: "graphql over websocket is not materialised.", target: ref("int") }]);
    const http = graph("graphql", rep);
    expect(materialize(http, { interactionId: ref("int") }).diagnostics).toEqual([]);
    Object.assign(http.interfaces[0]!, { transport: "websocket" });
    expect(materialize(http, { interactionId: ref("int") }).diagnostics.map((d) => d.code)).toEqual(["unsupported-transport"]);
  });
});

describe("open lists (ADR 0037)", () => {
  it("sends a method it has no name for, and leaves out a parameter in a location it does not know", () => {
    const parameters = [{ name: "depth", in: "header", shape: { kind: "string" }, default: { literal: "1" } }, { name: "trace", in: "x-trailer", presence: "required", shape: { kind: "string" }, default: { literal: "abc" } }];
    const g = graph("rest", { method: "PROPFIND", path: "/files", parameters }, [{ id: ref("obs"), stateRef: ref("st"), inputs: [{ parameter: "trace", literal: "xyz" }, { parameter: "depth", literal: "0" }] }]);
    const unknown = [{ code: "unknown-location", message: "Parameter trace is sent in x-trailer, which is not a location this renderer knows. It is left out of the request.", target: "trace" }];
    const t = materialize(g, { interactionId: ref("int") });
    expect(t.request.method).toBe("PROPFIND");
    expect(t.request.headers).toContainEqual({ name: "depth", value: "1" });
    expect(t.slots.map((s) => s.id)).toEqual(["depth"]);
    expect(t.diagnostics).toEqual(unknown);
    const seen = materialize(g, { interactionId: ref("int"), observationId: ref("obs") });
    expect(seen.slots.map((s) => s.id)).toEqual(["X-User", "depth"]);
    expect(seen.diagnostics).toEqual(unknown);
    expect(toRawRequest(seen).split("\r\n")[0]).toBe("PROPFIND /files HTTP/1.1");
  });
});
