// The additions on the way to 1.0: parameter defaults (ADR 0033), intended access (ADR 0034),
// operations (ADR 0035), transport and direction (ADR 0036), open lists (ADR 0037).
import { describe, expect, it } from "vitest";
import { Graph } from "./graph.js";
import { lintGraph } from "./lint.js";
import { schemaUrl, validateAgainst } from "./validate.js";

export const prov = { origin: "manual", verified: true, confidence: 1 };
export const id = (prefix: string, n: number) => `${prefix}_01KC00000000000000000000${String(n).padStart(2, "0")}`;
export const IDS = { app: id("app", 1), tgt: id("tgt", 1), ifc: id("ifc", 1), int: id("int", 1), admin: id("rol", 1), user: id("rol", 2), adminState: id("st", 1), userState: id("st", 2), anonymous: id("st", 3), alice: id("prn", 1), bob: id("prn", 2), order: id("ent", 1) };

type Doc = Record<string, unknown>;

/** A small valid model: one REST Interaction, two Roles, their States and an anonymous State. */
export function model(interaction: Doc = {}, change: (docs: Doc[]) => void = () => {}) {
  const doc = (schema: string, docId: string, name: string, rest: Doc) => ({ $schema: schemaUrl(`core/${schema}.json`), id: docId, name, description: "d", provenance: prov, ...rest });
  const docs: Doc[] = [
    doc("application", IDS.app, "App", {}),
    doc("target-scope", IDS.tgt, "Shop API", { applicationRef: IDS.app, urlRegex: "^https://api\\.shop\\.test/", baseUrl: "https://api.shop.test" }),
    doc("interface", IDS.ifc, "API", { applicationRef: IDS.app, targetScopeRef: IDS.tgt, protocol: "rest" }),
    doc("entity", IDS.order, "Order", { applicationRef: IDS.app }),
    doc("role", IDS.admin, "Admin", { applicationRef: IDS.app }),
    doc("role", IDS.user, "Customer", { applicationRef: IDS.app }),
    doc("principal", IDS.alice, "Alice", { applicationRef: IDS.app, roleRefs: [IDS.admin], owns: [{ entityRef: IDS.order, literal: "1001" }] }),
    doc("principal", IDS.bob, "Bob", { applicationRef: IDS.app, roleRefs: [IDS.user], owns: [{ entityRef: IDS.order, literal: "2002" }] }),
    doc("state", IDS.adminState, "Admin", { applicationRef: IDS.app, roleRefs: [IDS.admin], principalRef: IDS.alice, request: { inputs: [{ location: "header", name: "X-User", literal: "alice" }] } }),
    doc("state", IDS.userState, "Customer", { applicationRef: IDS.app, roleRefs: [IDS.user], principalRef: IDS.bob, request: { inputs: [{ location: "header", name: "X-User", literal: "bob" }] } }),
    doc("state", IDS.anonymous, "Anonymous", { applicationRef: IDS.app }),
    doc("interaction", IDS.int, "Get order", {
      interfaceRef: IDS.ifc,
      protocol: "rest",
      safety: "safe",
      representation: { method: "GET", path: "/orders/{orderId}", parameters: [{ name: "orderId", in: "path", presence: "required", entityRef: IDS.order, shape: { kind: "integer" } }] },
      ...interaction,
    }),
  ];
  change(docs);
  return docs;
}

export const graphOf = (docs: Doc[]) => new Graph(docs as unknown as ConstructorParameters<typeof Graph>[0]);
export const schemaErrors = (docs: Doc[]) => docs.flatMap((d) => validateAgainst((d.$schema as string).replace("https://wasms.dev/schemas/0.6/", ""), d).errors.map((e) => `${e.path} ${e.message}`));
export const lint = (docs: Doc[], rule?: string) =>
  lintGraph(graphOf(docs))
    .filter((f) => !rule || f.rule === rule)
    .map((f) => `${f.rule} ${f.path ?? ""}`);
export const observation = (n: number, stateRef: string, rest: Doc = {}) => ({ id: id("obs", n), stateRef, disposition: "allowed", provenance: { ...prov, evidence: ["sha256:" + "0".repeat(64)] }, ...rest });

const param = (rest: Doc) => ({ representation: { method: "GET", path: "/orders/{orderId}", parameters: [{ name: "orderId", in: "path", presence: "required", entityRef: IDS.order, shape: { kind: "integer", minimum: 1 }, ...rest }] } });

describe("parameter defaults (ADR 0033)", () => {
  it("take exactly one of the five sources", () => {
    for (const value of [{ literal: 7 }, { expression: "$principal.id" }, { computed: { fn: "uuid" } }, { roleRelative: { ownership: "self" } }, { generated: { strategy: "uuid" } }]) {
      expect(schemaErrors(model(param({ default: value }))), JSON.stringify(value)).toEqual([]);
    }
    for (const value of [{}, { literal: 1, expression: "x" }, { fuzz: {} }, { external: {} }, { variable: "v" }]) {
      expect(schemaErrors(model(param({ default: value }))), JSON.stringify(value)).not.toEqual([]);
    }
  });

  it("are accepted on the parameters of every protocol", () => {
    const def = { default: { literal: "x" }, shape: { kind: "string" } };
    const reps: Array<[string, Doc]> = [
      ["graphql", { path: "/graphql", operationType: "query", operationName: "Q", variables: [{ name: "v", ...def }], arguments: [{ name: "a", fieldPath: "f", argument: "id", ...def }], headers: [{ name: "h", in: "header", ...def }] }],
      ["soap", { path: "/ws", soapVersion: "1.1", operation: "Get", namespace: "urn:x", parameters: [{ name: "p", in: "soap-body", ...def }] }],
      ["websocket", { path: "/ws", direction: "client-to-server", messageName: "m", parameters: [{ name: "p", ...def }] }],
      ["document", { method: "GET", path: "/", navigationKind: "page", parameters: [{ name: "p", in: "query", ...def }] }],
    ];
    for (const [protocol, representation] of reps) expect(schemaErrors(model({ protocol, representation }).slice(-1)), protocol).toEqual([]);
  });

  it("must fit the parameter's Shape when they are literals (WASMS-L022)", () => {
    expect(lint(model(param({ default: { literal: 7 } })), "WASMS-L022")).toEqual([]);
    expect(lint(model(param({ default: { literal: "abc" } })), "WASMS-L022")).toEqual(["WASMS-L022 /representation/parameters/0/default/literal"]);
    expect(lint(model(param({ default: { literal: 0 } })), "WASMS-L022")).toEqual(["WASMS-L022 /representation/parameters/0/default/literal"]);
    // Other sources have no value to check yet.
    expect(lint(model(param({ default: { roleRelative: { ownership: "self" } } })), "WASMS-L022")).toEqual([]);
  });

  it("are not literals for a secret Shape, and cannot read Variables", () => {
    expect(lint(model(param({ shape: { kind: "string", tracking: "secret" }, default: { literal: "hunter2" } })), "WASMS-L011")).toEqual(["WASMS-L011 /representation/parameters/0/default/literal"]);
    expect(lint(model(param({ default: { expression: "$vars.order" } })), "WASMS-L009")).toEqual(["WASMS-L009 /representation/parameters/0/default/expression"]);
  });

  it("decide whether a request can be built without an Observation (WASMS-L209)", () => {
    const l209 = ["WASMS-L209 /representation"];
    expect(lint(model(), "WASMS-L209")).toEqual(l209);
    expect(lint(model(param({ default: { literal: 7 } })), "WASMS-L209")).toEqual([]);
    // An Observation that got through has values that work; one that was denied does not.
    expect(lint(model({ observations: [observation(1, IDS.userState)] }), "WASMS-L209")).toEqual([]);
    expect(lint(model({ observations: [observation(1, IDS.userState, { disposition: "redirected" })] }), "WASMS-L209")).toEqual([]);
    expect(lint(model({ observations: [observation(1, IDS.userState, { disposition: "denied" })] }), "WASMS-L209")).toEqual(l209);
    // Nothing is required, so the request is complete as it is.
    expect(lint(model({ representation: { method: "GET", path: "/orders", parameters: [{ name: "q", in: "query", shape: { kind: "string" } }] } }), "WASMS-L209")).toEqual([]);
  });
});

describe("intended access (ADR 0034)", () => {
  const role = (roleRef: string, access: string, rest: Doc = {}) => ({ who: { roleRef }, access, ...rest });
  const run = async (docs: Doc[], rule: string) => {
    const { analyzeGraph } = await import("./analysis.js");
    return analyzeGraph(graphOf(docs), { rules: [rule] }).map((r) => `${r.id} ${r.key.split(":").slice(2).join(":")}`.trim());
  };

  it("takes one key in `who`, and allowed or denied", () => {
    const ok = [role(IDS.admin, "allowed", { objects: "any", basis: "stated", note: "n" }), { who: { anyone: true }, access: "denied" }, { who: { authenticated: true }, access: "allowed", objects: "own" }];
    expect(schemaErrors(model({ intendedAccess: ok }))).toEqual([]);
    for (const bad of [{ who: {}, access: "allowed" }, { who: { anyone: true, authenticated: true }, access: "allowed" }, { who: { anyone: false }, access: "allowed" }, { who: { anyone: true } }, { who: { anyone: true }, access: "maybe" }]) {
      expect(schemaErrors(model({ intendedAccess: [bad] })), JSON.stringify(bad)).not.toEqual([]);
    }
  });

  it("decides for a State by its Roles first, then by whether it is signed in", async () => {
    const { intendedAccess } = await import("./access.js");
    const rules = [role(IDS.admin, "allowed"), { who: { authenticated: true }, access: "allowed", objects: "own" }, { who: { anyone: true }, access: "denied" }];
    const of = (roleRefs: string[], principalRef?: string) => intendedAccess({ intendedAccess: rules } as never, { roleRefs, ...(principalRef ? { principalRef } : {}) });
    expect(of([IDS.admin], IDS.alice)).toMatchObject({ access: "allowed", objects: "any", rules: [0] });
    expect(of([IDS.user], IDS.bob)).toMatchObject({ access: "allowed", objects: "own", rules: [1] });
    expect(of([])).toMatchObject({ access: "denied", rules: [2] });
    // One Role that is allowed is enough, and a Role rule wins over a general one.
    const mixed = { intendedAccess: [role(IDS.admin, "allowed"), role(IDS.user, "denied"), { who: { anyone: true }, access: "allowed" }] } as never;
    expect(intendedAccess(mixed, { roleRefs: [IDS.user, IDS.admin] })?.access).toBe("allowed");
    expect(intendedAccess(mixed, { roleRefs: [IDS.user] })?.access).toBe("denied");
    // Nothing is stated for a State that no rule covers.
    expect(intendedAccess({ intendedAccess: [role(IDS.admin, "allowed")] } as never, { roleRefs: [IDS.user] })).toBeUndefined();
    expect(intendedAccess({ intendedAccess: [{ who: { authenticated: true }, access: "allowed" }] } as never, {})).toBeUndefined();
  });

  it("reports access that is not intended (WASMS-A017)", async () => {
    const rules = [role(IDS.admin, "allowed"), role(IDS.user, "denied"), { who: { anyone: true }, access: "denied" }];
    const docs = model({ intendedAccess: rules, observations: [observation(1, IDS.adminState), observation(2, IDS.userState), observation(3, IDS.anonymous), observation(4, IDS.userState, { disposition: "denied" })] });
    expect(await run(docs, "WASMS-A017")).toEqual([`${id("obs", 2)} not-intended`, `${id("obs", 3)} not-intended`]);
    // Without rules, and for a State no rule covers, nothing is reported.
    expect(await run(model({ observations: [observation(2, IDS.userState)] }), "WASMS-A017")).toEqual([]);
    expect(await run(model({ intendedAccess: [role(IDS.admin, "allowed")], observations: [observation(2, IDS.userState)] }), "WASMS-A017")).toEqual([]);
  });

  it("reports access to another user's object where only own objects are meant (WASMS-A017)", async () => {
    const own = [role(IDS.user, "allowed", { objects: "own" }), role(IDS.admin, "allowed")];
    const input = (value: Doc) => ({ inputs: [{ parameter: "orderId", ...value }] });
    const docs = model({
      intendedAccess: own,
      observations: [
        observation(1, IDS.userState, input({ literal: "2002" })),
        observation(2, IDS.userState, input({ literal: 1001 })),
        observation(3, IDS.userState, input({ roleRelative: { ownership: "other" } })),
        observation(4, IDS.userState, input({ literal: "9999" })),
        observation(5, IDS.adminState, input({ literal: "2002" })),
      ],
    });
    expect(await run(docs, "WASMS-A017")).toEqual([`${id("obs", 2)} not-own`, `${id("obs", 3)} not-own`]);
  });

  it("notes intended access that was denied (WASMS-A018)", async () => {
    const rules = [role(IDS.user, "allowed"), role(IDS.admin, "allowed", { objects: "own" })];
    const denied = { disposition: "denied", response: { signature: [{ condition: "$statusCode == 403" }] } };
    expect(await run(model({ intendedAccess: rules, observations: [observation(1, IDS.userState, denied)] }), "WASMS-A018")).toEqual([id("obs", 1)]);
    // The State got in with other inputs, so the denial is about the inputs.
    expect(await run(model({ intendedAccess: rules, observations: [observation(1, IDS.userState, denied), observation(2, IDS.userState)] }), "WASMS-A018")).toEqual([]);
    // With own objects only, a denial counts when the object is the State's own.
    expect(await run(model({ intendedAccess: rules, observations: [observation(1, IDS.adminState, denied)] }), "WASMS-A018")).toEqual([]);
    expect(await run(model({ intendedAccess: rules, observations: [observation(1, IDS.adminState, { ...denied, inputs: [{ parameter: "orderId", literal: 1001 }] })] }), "WASMS-A018")).toEqual([id("obs", 1)]);
  });

  it("a rule can say who wrote it, and an inferred one counts as unverified (ADR 0034, amendment)", async () => {
    const provenance = { origin: "inferred", verified: false, confidence: 0.5, source: "llm" };
    const documented = { origin: "documented", verified: false, confidence: 0.9, source: "docs/api.md" };
    const rules = [role(IDS.user, "allowed", { provenance }), role(IDS.admin, "allowed", { provenance: documented }), { who: { anyone: true }, access: "denied" }];
    expect(schemaErrors(model({ intendedAccess: rules }))).toEqual([]);
    expect(schemaErrors(model({ intendedAccess: [role(IDS.user, "allowed", { provenance: { origin: "guessed", verified: false, confidence: 1 } })] }))).not.toEqual([]);
    expect(schemaErrors(model({ intendedAccess: [role(IDS.user, "allowed", { provenance: { origin: "inferred" } })] }))).not.toEqual([]);
    // Like an inferred document or Observation, an inferred rule is reported until somebody verifies it.
    expect(lint(model({ intendedAccess: rules }), "WASMS-L103")).toEqual(["WASMS-L103 /intendedAccess/0/provenance"]);
    expect(lint(model({ intendedAccess: [role(IDS.user, "allowed", { provenance: { ...provenance, verified: true } })] }), "WASMS-L103")).toEqual([]);
    // A rule is a statement, so it needs no evidence, and its provenance changes nothing about what it decides.
    expect(lint(model({ intendedAccess: [role(IDS.user, "allowed", { provenance: { origin: "observed", verified: false, confidence: 0.7 } })] }), "WASMS-L206")).toEqual([]);
    const { intendedAccess } = await import("./access.js");
    const state = { principalRef: undefined, roleRefs: [IDS.user] };
    expect(intendedAccess({ intendedAccess: rules as never }, state)).toEqual(intendedAccess({ intendedAccess: rules.map(({ provenance: _p, ...r }: Record<string, unknown>) => r) as never }, state));
  });

  it("checks the rules themselves (WASMS-L002, WASMS-L109)", () => {
    const missing = id("rol", 9);
    expect(lint(model({ intendedAccess: [role(missing, "allowed")] }), "WASMS-L002")).toEqual(["WASMS-L002 /intendedAccess/0/who/roleRef"]);
    expect(lint(model({ intendedAccess: [role(IDS.user, "allowed"), role(IDS.admin, "allowed"), role(IDS.user, "denied")] }), "WASMS-L109")).toEqual(["WASMS-L109 /intendedAccess/2"]);
    expect(lint(model({ intendedAccess: [{ who: { anyone: true }, access: "allowed", objects: "own" }, { who: { anyone: true }, access: "allowed" }] }), "WASMS-L109")).toEqual(["WASMS-L109 /intendedAccess/1"]);
    expect(lint(model({ intendedAccess: [role(IDS.user, "allowed"), role(IDS.user, "allowed", { note: "again" })] }), "WASMS-L109")).toEqual([]);
  });
});

describe("operation (ADR 0035)", () => {
  it("takes an action from the vocabulary of Outcome.effect, an Entity and a scope", async () => {
    const { schemas, SCHEMA_BASE } = await import("./generated/schemas.js");
    expect(schemaErrors(model({ operation: { action: "read", entityRef: IDS.order, scope: "instance" } }))).toEqual([]);
    expect(schemaErrors(model({ operation: { action: "search", scope: "collection" } }))).toEqual([]);
    for (const bad of [{}, { action: "fetch" }, { action: "read", scope: "one" }, { action: "read", extra: 1 }]) expect(schemaErrors(model({ operation: bad })), JSON.stringify(bad)).not.toEqual([]);
    // One list for both: the Outcome and the operation refer to it.
    const ref = { $ref: "../primitives/effect.json" };
    expect((schemas[`${SCHEMA_BASE}core/outcome.json`] as { properties: { effect: unknown } }).properties.effect).toEqual(ref);
    expect((schemas[`${SCHEMA_BASE}core/interaction.json`] as { properties: { operation: { properties: { action: unknown } } } }).properties.operation.properties.action).toMatchObject(ref);
    expect(schemaErrors(model({ observations: [observation(1, IDS.userState, { outcomes: [{ effect: "read" }] })] }))).toEqual([]);
    expect(schemaErrors(model({ observations: [observation(1, IDS.userState, { outcomes: [{ effect: "fetch" }] })] }))).not.toEqual([]);
  });

  it("must not contradict the safety level in an obvious way (WASMS-L110)", () => {
    const l110 = ["WASMS-L110 /operation/action"];
    expect(lint(model({ operation: { action: "read" }, safety: "safe" }), "WASMS-L110")).toEqual([]);
    expect(lint(model({ operation: { action: "read" }, safety: "destructive" }), "WASMS-L110")).toEqual(l110);
    expect(lint(model({ operation: { action: "search" }, safety: "destructive" }), "WASMS-L110")).toEqual(l110);
    expect(lint(model({ operation: { action: "delete" }, safety: "safe" }), "WASMS-L110")).toEqual(l110);
    expect(lint(model({ operation: { action: "create" }, safety: "safe" }), "WASMS-L110")).toEqual(l110);
    // A read that is logged or billed is not a contradiction, and neither is a sign-in.
    expect(lint(model({ operation: { action: "read" }, safety: "external-side-effect" }), "WASMS-L110")).toEqual([]);
    expect(lint(model({ operation: { action: "authenticate" }, safety: "safe" }), "WASMS-L110")).toEqual([]);
    expect(lint(model({ operation: { action: "delete" }, safety: undefined }), "WASMS-L110")).toEqual([]);
  });

  it("is compared with the outcomes of allowed Observations (WASMS-L210)", () => {
    const seen = (effect: string, disposition = "allowed") => observation(effect.length, IDS.userState, { disposition, outcomes: [{ effect }] });
    expect(lint(model({ operation: { action: "read" }, observations: [seen("read")] }), "WASMS-L210")).toEqual([]);
    expect(lint(model({ operation: { action: "read" }, observations: [seen("update")] }), "WASMS-L210")).toEqual(["WASMS-L210 /operation/action"]);
    expect(lint(model({ operation: { action: "read" }, observations: [seen("update"), seen("read")] }), "WASMS-L210")).toEqual([]);
    // No outcomes, or only those of a request that did not get through, say nothing.
    expect(lint(model({ operation: { action: "read" }, observations: [observation(1, IDS.userState)] }), "WASMS-L210")).toEqual([]);
    expect(lint(model({ operation: { action: "read" }, observations: [seen("update", "denied")] }), "WASMS-L210")).toEqual([]);
  });

  it("is named in the description of an Interaction", async () => {
    const { operationPhrase } = await import("./describe.js");
    const graph = graphOf(model({ operation: { action: "read", entityRef: IDS.order, scope: "instance" } }));
    expect(operationPhrase(graph, graph.interactions[0]!)).toBe("read Order (instance)");
    expect(operationPhrase(graph, { ...graph.interactions[0]!, operation: { action: "search" } })).toBe("search");
    expect(operationPhrase(graphOf(model()), graphOf(model()).interactions[0]!)).toBeUndefined();
  });
});

describe("transport, style and direction (ADR 0036)", () => {
  const load = async () => ({ ...(await import("./protocols.js")), ...(await import("./graph.js")), ...(await import("./signature.js")), ...(await import("./generated/registries.js")) });
  const of = (protocol: string, representation: Doc = {}) => ({ protocol, representation }) as never;
  /** A second Interface with one outbound Interaction that the first Interaction causes. */
  const webhook = (interaction: Doc = {}, cause: Doc = {}) =>
    model(cause, (docs) => {
      const [, tgt, ifc, , , , , , , , , int] = docs as [Doc, Doc, Doc, Doc, Doc, Doc, Doc, Doc, Doc, Doc, Doc, Doc];
      docs.push({ ...tgt, id: id("tgt", 2), name: "Webhook receiver", urlRegex: "^https://hooks\\.partner\\.test/", baseUrl: "https://hooks.partner.test" });
      docs.push({ ...ifc, id: id("ifc", 2), name: "Webhooks", targetScopeRef: id("tgt", 2) });
      docs.push({ ...int, id: id("int", 2), name: "Order webhook", interfaceRef: id("ifc", 2), safety: undefined, observations: [], representation: { method: "POST", path: "/orders" }, direction: "outbound", triggeredBy: [IDS.int], ...interaction });
    });

  it("gives every protocol a style, a default transport and the transports it allows", async () => {
    const { PROTOCOLS, PROTOCOL_REGISTRY, TRANSPORTS, registries } = await load();
    expect(PROTOCOLS.map((p) => [p, PROTOCOL_REGISTRY[p].style, PROTOCOL_REGISTRY[p].transport, PROTOCOL_REGISTRY[p].transports])).toEqual([
      ["rest", "rest", "http", ["http"]],
      ["graphql", "graphql", "http", ["http", "websocket"]],
      ["soap", "soap", "http", ["http"]],
      ["document", "document", "http", ["http"]],
      ["websocket", "messages", "websocket", ["websocket"]],
    ]);
    expect([...TRANSPORTS]).toEqual(registries.transports!.entries.map((e) => e.term));
    const styles = registries["protocol-styles"]!.entries.map((e) => e.term);
    for (const p of PROTOCOLS) expect(styles).toContain(PROTOCOL_REGISTRY[p].style);
  });

  it("finds the transport of an Interaction: its own, its Interface's, or the protocol's", async () => {
    const { transportOf, effectiveMethod } = await load();
    expect(transportOf(of("rest"))).toBe("http");
    expect(transportOf(of("websocket"))).toBe("websocket");
    expect(transportOf(of("graphql"))).toBe("http");
    expect(transportOf(of("graphql"), { transport: "websocket" })).toBe("websocket");
    expect(transportOf(of("graphql", { transport: "http" }), { transport: "websocket" })).toBe("http");
    expect(transportOf(of("x-grpc"))).toBeUndefined();
    expect(transportOf(of("x-grpc"), { transport: "x-http2" })).toBe("x-http2");
    // Only a request over HTTP has a method.
    expect(effectiveMethod(of("graphql"))).toBe("POST");
    expect(effectiveMethod(of("graphql"), { transport: "websocket" })).toBeUndefined();
    expect(effectiveMethod(of("graphql", { transport: "websocket" }))).toBeUndefined();
    expect(effectiveMethod(of("websocket"))).toBeUndefined();
    expect(effectiveMethod(of("soap"))).toBe("POST");
    expect(effectiveMethod(of("rest", { method: "PUT" }))).toBe("PUT");
    expect(effectiveMethod(of("x-grpc", { method: "Get" }))).toBe("Get");
  });

  it("lets an Interface name a transport that its protocol allows (WASMS-L024)", () => {
    const withTransport = (protocol: string, transport: string, representation: Doc) =>
      model({ protocol, representation }, (docs) => Object.assign(docs[2]!, { protocol, transport }));
    const gql = { path: "/graphql", operationType: "subscription", operationName: "S" };
    expect(schemaErrors(withTransport("graphql", "websocket", gql))).toEqual([]);
    expect(lint(withTransport("graphql", "websocket", gql), "WASMS-L024")).toEqual([]);
    expect(lint(withTransport("rest", "websocket", { method: "GET", path: "/a" }), "WASMS-L024")).toEqual(["WASMS-L024 /transport"]);
    expect(lint(withTransport("x-grpc", "x-http2", { service: "a" }), "WASMS-L024")).toEqual([]);
    expect(schemaErrors(withTransport("rest", "carrier-pigeon", { method: "GET", path: "/a" }))).not.toEqual([]);
  });

  it("keeps the signature of an inbound Interaction, and sets an outbound one apart", async () => {
    const { interactionSignature } = await load();
    const rep = { method: "POST", path: "/orders" };
    expect(interactionSignature({ protocol: "rest", representation: rep })).toBe("rest POST /orders");
    expect(interactionSignature({ protocol: "rest", representation: rep, direction: "inbound" })).toBe("rest POST /orders");
    expect(interactionSignature({ protocol: "rest", representation: rep, direction: "outbound" })).toBe("outbound rest POST /orders");
  });

  it("accepts an outbound Interaction with what causes it, and an outcome that names it", () => {
    const docs = webhook({}, { observations: [observation(1, IDS.userState, { outcomes: [{ effect: "side-effect", outboundRef: id("int", 2) }] })] });
    expect(schemaErrors(docs)).toEqual([]);
    expect(lint(docs, "WASMS-L023")).toEqual([]);
    // It is not sent, so it needs neither a safety level nor a working request.
    expect(lintGraph(graphOf(docs)).filter((f) => f.id === id("int", 2)).map((f) => f.rule)).toEqual(["WASMS-L201"]);
    expect(schemaErrors(webhook({ direction: "sideways" }))).not.toEqual([]);
    expect(schemaErrors(webhook({ triggeredBy: [] }))).not.toEqual([]);
  });

  it("reports links that go the wrong way (WASMS-L023)", () => {
    // triggeredBy on an inbound Interaction, and one that names an outbound Interaction.
    expect(lint(model({ triggeredBy: [IDS.int] }), "WASMS-L023")).toEqual(["WASMS-L023 /triggeredBy/0"]);
    expect(lint(webhook({ triggeredBy: [id("int", 2)] }), "WASMS-L023")).toEqual(["WASMS-L023 /triggeredBy/0"]);
    // outboundRef that names an inbound Interaction.
    expect(lint(model({ observations: [observation(1, IDS.userState, { outcomes: [{ effect: "side-effect", outboundRef: IDS.int }] })] }), "WASMS-L023")).toEqual(["WASMS-L023 /observations/0/outcomes/0/outboundRef"]);
    // One Interface with both directions.
    expect(lint(webhook({ interfaceRef: IDS.ifc }), "WASMS-L023")).toEqual(["WASMS-L023 /direction"]);
    expect(lint(webhook({ triggeredBy: [id("int", 9)] }), "WASMS-L002")).toEqual(["WASMS-L002 /triggeredBy/0"]);
  });

  it("says where an outbound Interaction is used as a request to send (WASMS-L211)", () => {
    const docs = webhook({}, {});
    docs.push({ $schema: schemaUrl("workflows/workflow.json"), id: id("wf", 1), applicationRef: IDS.app, name: "Flow", description: "d", provenance: prov, steps: [{ stepId: "a", interactionRef: IDS.int }, { stepId: "b", interactionRef: id("int", 2) }] });
    expect(schemaErrors(docs)).toEqual([]);
    expect(lint(docs, "WASMS-L211")).toEqual(["WASMS-L211 /steps/1/interactionRef"]);
  });
});

describe("open lists (ADR 0037)", () => {
  const rest = (method: string, parameters: Doc[] = []) => ({ safety: "safe", representation: { method, path: "/files", parameters } });

  it("takes any HTTP method that is a token in upper case", async () => {
    const { interactionSignature } = await import("./signature.js");
    const { isStateChanging } = await import("./analysis.js");
    for (const method of ["GET", "PROPFIND", "QUERY", "PURGE", "M-SEARCH", "VERSION-CONTROL"]) expect(schemaErrors(model(rest(method))), method).toEqual([]);
    for (const method of ["get", "Propfind", "PRO PFIND", "", "GET/1"]) expect(schemaErrors(model(rest(method))), method).not.toEqual([]);
    expect(interactionSignature({ protocol: "rest", representation: { method: "PROPFIND", path: "/files/{id}" } })).toBe("rest PROPFIND /files/{}");
    // A method nobody knows counts as state-changing until `safety` says otherwise.
    const propfind = graphOf(model({ ...rest("PROPFIND"), safety: undefined })).interactions[0]!;
    expect(isStateChanging(propfind)).toBe(true);
    expect(isStateChanging({ ...propfind, safety: "safe" })).toBe(false);
    expect(lint(model({ ...rest("PROPFIND"), safety: undefined }), "WASMS-L204")).toEqual(["WASMS-L204 /safety"]);
    // A Control names methods from the same list.
    const control = { $schema: schemaUrl("core/control.json"), id: id("ctl", 1), applicationRef: IDS.app, name: "WAF", provenance: prov, type: "waf", appliesTo: { methods: ["PROPFIND"] } };
    expect(schemaErrors([control])).toEqual([]);
  });

  it("takes an x- Shape Kind, checked against what every Shape has", () => {
    const shaped = (shape: Doc) => model(rest("GET", [{ name: "q", in: "query", shape }]));
    expect(schemaErrors(shaped({ kind: "x-protobuf", description: "d", semantic: "identifier", messageType: "shop.Order", fields: [{ number: 1 }] }))).toEqual([]);
    expect(schemaErrors(shaped({ kind: "protobuf" }))).not.toEqual([]);
    expect(schemaErrors(shaped({ kind: "x-protobuf", tracking: "sometimes" }))).not.toEqual([]);
    // A known Kind is as strict as before.
    expect(schemaErrors(shaped({ kind: "string", messageType: "x" }))).not.toEqual([]);
    expect(lint(shaped({ kind: "x-protobuf" }), "WASMS-L212")).toEqual(["WASMS-L212 /representation/parameters/0/shape/kind"]);
    // The kind of another document is no Shape Kind, also if a later version allows extensions there.
    const finding = { $schema: schemaUrl("core/finding.json"), id: id("fnd", 1), applicationRef: IDS.app, name: "F", provenance: prov, kind: "x-custom" };
    expect(lint([...model(), finding], "WASMS-L212")).toEqual([]);
    const standalone = { $schema: schemaUrl("core/shape.json"), id: id("shp", 1), applicationRef: IDS.app, name: "Order message", provenance: prov, kind: "x-protobuf", messageType: "shop.Order" };
    expect(schemaErrors([standalone])).toEqual([]);
    expect(lint([...model(), standalone], "WASMS-L212")).toEqual(["WASMS-L212 /kind"]);
  });

  it("takes an x- parameter location", () => {
    const docs = model(rest("GET", [{ name: "trace", in: "x-trailer", shape: { kind: "string" } }, { name: "q", in: "query", shape: { kind: "string" } }]));
    expect(schemaErrors(docs)).toEqual([]);
    expect(schemaErrors(model(rest("GET", [{ name: "trace", in: "trailer", shape: { kind: "string" } }])))).not.toEqual([]);
    expect(lint(docs, "WASMS-L212")).toEqual(["WASMS-L212 /representation/parameters/0/in"]);
    expect(lint(docs).filter((f) => f.startsWith("WASMS-L0"))).toEqual([]);
  });
});

describe("addresses and scope rules (ADR 0038)", () => {
  it("notes a Target Scope whose name is only its address (WASMS-L213)", () => {
    const named = (name: string) => model({}, (docs) => Object.assign(docs[1]!, { name }));
    const baseUrl = named("x")[1]!.baseUrl as string;
    const host = new URL(baseUrl).host;
    for (const name of [host, host.toUpperCase(), baseUrl, `${baseUrl}/`]) expect(lint(named(name), "WASMS-L213"), name).toEqual(["WASMS-L213 /name"]);
    for (const name of ["Shop API", `API on ${host}`, "API"]) expect(lint(named(name), "WASMS-L213"), name).toEqual([]);
  });
});
