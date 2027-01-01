// The additions on the way to 1.0: parameter defaults (ADR 0033), intended access (ADR 0034),
// operations (ADR 0035), transport and direction (ADR 0036), open lists (ADR 0037).
import { describe, expect, it } from "vitest";
import { Graph } from "./graph.js";
import { lintGraph } from "./lint.js";
import { schemaUrl, validateAgainst } from "./validate.js";

const prov = { origin: "manual", verified: true, confidence: 1 };
const id = (prefix: string, n: number) => `${prefix}_01KC00000000000000000000${String(n).padStart(2, "0")}`;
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
