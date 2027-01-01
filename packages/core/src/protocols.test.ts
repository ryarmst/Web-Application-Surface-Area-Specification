// The protocol registry (registry/protocols.json, ADR 0032) and custom protocols.
import { describe, expect, it } from "vitest";
import { operationOf } from "./describe.js";
import { registries } from "./generated/registries.js";
import { schemas, SCHEMA_BASE } from "./generated/schemas.js";
import { Graph } from "./graph.js";
import { newId } from "./ids.js";
import { lintGraph, parametersOf } from "./lint.js";
import { declaredParameters, isProtocolName, PROTOCOL_REGISTRY, PROTOCOLS, protocolInfo, SENDABLE_PROTOCOLS } from "./protocols.js";
import { interactionSignature } from "./signature.js";
import type { Interaction } from "./types.js";
import { schemaUrl, validateAgainst } from "./validate.js";

const of = (protocol: string, representation: object) => ({ protocol, representation }) as unknown as Interaction;

describe("protocol registry", () => {
  it("is what the schemas and the generated list are made from", () => {
    const names = registries.protocols!.entries.map((e) => e.name);
    expect([...PROTOCOLS]).toEqual(names);
    expect((schemas[`${SCHEMA_BASE}protocols/protocol.json`] as { anyOf: Array<{ enum?: string[] }> }).anyOf[0]!.enum).toEqual(names);
    const branches = (schemas[`${SCHEMA_BASE}core/interaction.json`] as { allOf: Array<{ if?: { properties: { protocol: { const: string } } }; then?: { properties: { representation: { $ref: string } } } }> }).allOf.filter((b) => b.if);
    expect(branches.map((b) => [b.if!.properties.protocol.const, b.then!.properties.representation.$ref])).toEqual(PROTOCOLS.map((p) => [p, `../${PROTOCOL_REGISTRY[p].schema}`]));
  });

  it("names a representation schema that exists, and parameter lists that the schema has", () => {
    for (const p of PROTOCOLS) {
      const schema = schemas[SCHEMA_BASE + PROTOCOL_REGISTRY[p].schema] as { properties: Record<string, unknown> } | undefined;
      expect(schema, p).toBeDefined();
      for (const list of PROTOCOL_REGISTRY[p].parameters) expect(schema!.properties[list.member], `${p}.${list.member}`).toBeDefined();
    }
  });

  it("knows a registered name from a custom one", () => {
    expect(protocolInfo("graphql")?.title).toBe("GraphQL");
    expect(protocolInfo("x-grpc")).toBeUndefined();
    expect(protocolInfo("toString")).toBeUndefined();
    expect(["rest", "x-grpc", "x-", "grpc", "X-Grpc"].map(isProtocolName)).toEqual([true, true, false, false, false]);
    expect(SENDABLE_PROTOCOLS).toEqual(["rest", "graphql", "soap", "document"]);
  });

  it("finds the parameters of every protocol", () => {
    const p = (name: string) => ({ name });
    expect(parametersOf(of("rest", { parameters: [p("a")] })).map((x) => x.name)).toEqual(["a"]);
    expect(parametersOf(of("graphql", { headers: [p("h")], arguments: [p("a")], variables: [p("v")], parameters: [p("no")] })).map((x) => x.name)).toEqual(["v", "a", "h"]);
    expect(parametersOf(of("soap", { parameters: [p("s")] })).map((x) => x.name)).toEqual(["s"]);
    expect(parametersOf(of("websocket", { parameters: [p("w")] })).map((x) => x.name)).toEqual(["w"]);
    expect(declaredParameters(of("x-grpc", { parameters: [p("x")], variables: [p("no")] })).map((x) => x.name)).toEqual(["x"]);
    expect(declaredParameters(of("x-grpc", { parameters: "none" }))).toEqual([]);
  });

  it("labels an operation from the entry", () => {
    expect(operationOf(of("rest", { method: "GET", path: "/me" }))).toEqual({ verb: "GET", target: "/me" });
    expect(operationOf(of("graphql", { operationType: "query", operationName: "Me" }))).toEqual({ verb: "query", target: "Me" });
    expect(operationOf(of("graphql", {}))).toEqual({ verb: "graphql", target: "(persisted)" });
    expect(operationOf(of("soap", { operation: "GetInvoice" }))).toEqual({ verb: "SOAP", target: "GetInvoice" });
    expect(operationOf(of("websocket", { direction: "client-to-server", messageName: "subscribe" }))).toEqual({ verb: "WS client-to-server", target: "subscribe" });
    expect(operationOf(of("x-grpc", { method: "Get" }))).toEqual({ verb: "x-grpc", target: "" });
  });
});

describe("custom protocol signature", () => {
  const rep = { service: "shop.Orders", method: "Get", timeout: 5, parameters: [{ name: "id" }], signature: ["service", "method"] };

  it("is made of the named members, so that editing another member keeps it", () => {
    const before = interactionSignature(of("x-grpc", rep));
    expect(before).toBe('x-grpc {"method":"Get","service":"shop.Orders"}');
    expect(interactionSignature(of("x-grpc", { ...rep, timeout: 30, parameters: [], description: "new" }))).toBe(before);
    expect(interactionSignature(of("x-grpc", { ...rep, method: "List" }))).not.toBe(before);
    expect(interactionSignature(of("x-other", rep))).not.toBe(before);
  });

  it("is the whole representation without a usable `signature`", () => {
    for (const signature of [undefined, [], "service", ["service", 1]]) {
      const r = { service: "a", ...(signature === undefined ? {} : { signature }) };
      expect(interactionSignature(of("x-grpc", r))).toContain('"service":"a"');
      expect(interactionSignature(of("x-grpc", { ...r, timeout: 1 }))).not.toBe(interactionSignature(of("x-grpc", r)));
    }
  });

  it("is not read on a registered protocol", () => {
    expect(interactionSignature(of("rest", { method: "GET", path: "/a", signature: ["method"] }))).toBe("rest GET /a");
  });

  const prov = { origin: "manual", verified: true, confidence: 1 } as const;
  const lint = (representation: object, second?: object) => {
    const ids = { app: newId("application"), tgt: newId("targetScope"), ifc: newId("interface") };
    const interaction = (r: object, name: string) => ({ $schema: schemaUrl("core/interaction.json"), id: newId("interaction"), interfaceRef: ids.ifc, name, description: "d", protocol: "x-grpc", safety: "safe", representation: r, provenance: prov });
    const docs = [
      { $schema: schemaUrl("core/application.json"), id: ids.app, name: "A", description: "d", provenance: prov },
      { $schema: schemaUrl("core/target-scope.json"), id: ids.tgt, applicationRef: ids.app, name: "t", description: "d", urlRegex: "^https://x", baseUrl: "https://x.test", provenance: prov },
      { $schema: schemaUrl("core/interface.json"), id: ids.ifc, applicationRef: ids.app, targetScopeRef: ids.tgt, name: "i", description: "d", protocol: "x-grpc", provenance: prov },
      interaction(representation, "one"),
      ...(second ? [interaction(second, "two")] : []),
    ];
    for (const d of docs.slice(3)) expect(validateAgainst("core/interaction.json", d).errors).toEqual([]);
    return lintGraph(new Graph(docs as unknown as ConstructorParameters<typeof Graph>[0]), { level: "error" }).map((f) => `${f.rule} ${f.path ?? ""}`);
  };

  it("passes lint when every name is a member (WASMS-L021)", () => {
    expect(lint(rep)).toEqual([]);
    expect(lint({ service: "a" })).toEqual([]);
  });

  it("reports a name that is missing, repeated or not a name (WASMS-L021)", () => {
    expect(lint({ ...rep, signature: ["service", "rpc"] })).toEqual(["WASMS-L021 /representation/signature/1"]);
    expect(lint({ ...rep, signature: ["service", "service"] })).toEqual(["WASMS-L021 /representation/signature/1"]);
    expect(lint({ ...rep, signature: ["signature"] })).toEqual(["WASMS-L021 /representation/signature/0"]);
    expect(lint({ ...rep, signature: [1] })).toEqual(["WASMS-L021 /representation/signature/0"]);
    expect(lint({ ...rep, signature: [] })).toEqual(["WASMS-L021 /representation/signature"]);
    expect(lint({ ...rep, signature: "service" })).toEqual(["WASMS-L021 /representation/signature"]);
  });

  it("reports two Interactions with the same named members (WASMS-L005)", () => {
    expect(lint(rep, { ...rep, timeout: 9 })).toEqual(["WASMS-L005 /representation"]);
    expect(lint(rep, { ...rep, method: "List" })).toEqual([]);
  });
});
