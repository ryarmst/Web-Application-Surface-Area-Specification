import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Graph, lintGraph, newId, validateDocument, type HttpParameter, type Interaction, type WasmsDocument } from "@wasms/core";
import { inferOperation, inferOperations, parseHar, parseOpenApi, planImport, planOpenApi } from "./index.js";
import { untouched } from "./combine.js";

const FIXTURES = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const fixture = (name: string) => readFile(`${FIXTURES}${name}`, "utf8");

const APP = "app_01M8QEDC1N000000000000001N";
const IFC = "ifc_01M8QEDC030000000000000003";
const ORDER = "ent_01M8QEDC0H000000000000000H";
const USER = "ent_01M8QEDC0G000000000000000G";
const provenance = { origin: "observed" as const, verified: false, confidence: 0.8, source: "wasms import har" };
const entity = (id: string, name: string) => ({ $schema: "https://wasms.dev/schemas/0.6/core/entity.json", id, applicationRef: APP, name, provenance: { origin: "manual", verified: false, confidence: 1 } }) as unknown as WasmsDocument;

/** A REST Interaction; `{name}` segments become path parameters, with the Entities given by name. */
function rest(method: string, path: string, entities: Record<string, string> = {}, more: Partial<Interaction> = {}): Interaction {
  const parameters: HttpParameter[] = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name: name!, in: "path", presence: "required", shape: { kind: "string" }, ...(entities[name!] ? { entityRef: entities[name!] } : {}) }));
  return { $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: newId("interaction"), interfaceRef: IFC, name: `${method} ${path}`, protocol: "rest", representation: { method, path, ...(parameters.length ? { parameters } : {}) }, provenance, ...more } as Interaction;
}

const graphOf = (...interactions: Interaction[]) => new Graph([entity(ORDER, "Order"), entity(USER, "User"), ...interactions]);
const infer = (target: Interaction, ...others: Interaction[]) => inferOperation(graphOf(target, ...others), target);

describe("inferOperation", () => {
  const one = rest("GET", "/orders/{orderId}", { orderId: ORDER });

  it("reads, updates and deletes one instance where the path ends in a parameter with an Entity", () => {
    expect(infer(one)).toEqual({ action: "read", entityRef: ORDER, scope: "instance" });
    expect(infer(rest("PUT", "/orders/{orderId}", { orderId: ORDER }))).toEqual({ action: "update", entityRef: ORDER, scope: "instance" });
    expect(infer(rest("PATCH", "/orders/{orderId}/", { orderId: ORDER }))).toEqual({ action: "update", entityRef: ORDER, scope: "instance" });
    expect(infer(rest("DELETE", "/users/{userId}/orders/{orderId}", { userId: USER, orderId: ORDER }))).toEqual({ action: "delete", entityRef: ORDER, scope: "instance" });
  });

  it("reads and creates in the collection that an instance path continues", () => {
    expect(infer(rest("GET", "/orders"), one)).toEqual({ action: "read", entityRef: ORDER, scope: "collection" });
    expect(infer(rest("POST", "/orders/"), one)).toEqual({ action: "create", entityRef: ORDER, scope: "collection" });
    // The instance path may be known from any method.
    expect(infer(rest("POST", "/users"), rest("DELETE", "/users/{id}", { id: USER }))).toEqual({ action: "create", entityRef: USER, scope: "collection" });
  });

  it("says nothing where the evidence is weak", () => {
    // No Entity on the parameter, or an Entity the model does not have.
    expect(infer(rest("GET", "/orders/{orderId}"))).toBeUndefined();
    expect(infer(rest("GET", "/orders/{orderId}", { orderId: "ent_01M8QEDC0H00000000000000ZZ" }))).toBeUndefined();
    // The parameter is not the last segment, or the method says nothing about one instance.
    expect(infer(rest("GET", "/orders/{orderId}/invoice", { orderId: ORDER }))).toBeUndefined();
    expect(infer(rest("POST", "/orders/{orderId}", { orderId: ORDER }))).toBeUndefined();
    expect(infer(rest("HEAD", "/orders/{orderId}", { orderId: ORDER }))).toBeUndefined();
    // A collection without a known instance path, with one on another Interface, or with two Entities.
    expect(infer(rest("GET", "/orders"))).toBeUndefined();
    expect(infer(rest("GET", "/orders"), rest("GET", "/orders/{orderId}", { orderId: ORDER }, { interfaceRef: "ifc_01M8QEDC040000000000000004" }))).toBeUndefined();
    expect(infer(rest("GET", "/things"), rest("GET", "/things/{id}", { id: ORDER }), rest("DELETE", "/things/{key}", { key: USER }))).toBeUndefined();
    expect(infer(rest("PUT", "/orders"), one)).toBeUndefined();
    expect(infer(rest("DELETE", "/orders"), one)).toBeUndefined();
    expect(infer(rest("GET", "/"), rest("GET", "/{id}", { id: ORDER }))).toBeUndefined();
  });

  it("says nothing for other protocols, outbound requests and requests that a discriminator tells apart", () => {
    expect(infer({ ...one, protocol: "document" })).toBeUndefined();
    expect(infer({ ...one, direction: "outbound" })).toBeUndefined();
    const form = rest("POST", "/orders/{orderId}", { orderId: ORDER });
    (form.representation as { discriminator?: unknown }).discriminator = { in: "body", nameOrPath: "_method", value: "delete" };
    expect(infer(form)).toBeUndefined();
    expect(infer({ ...one, protocol: "graphql", representation: { operationType: "query", operationName: "order" } } as unknown as Interaction)).toBeUndefined();
  });
});

describe("inferOperations", () => {
  it("keeps an operation that is there, and leaves what a person verified or accepted", () => {
    const stated = rest("GET", "/orders/{orderId}", { orderId: ORDER }, { operation: { action: "other" } });
    const verified = rest("DELETE", "/orders/{orderId}", { orderId: ORDER }, { provenance: { ...provenance, verified: true } });
    const accepted = rest("PUT", "/orders/{orderId}", { orderId: ORDER }, { provenance: { ...provenance, review: { state: "accepted" } } });
    const asked = rest("PATCH", "/orders/{orderId}", { orderId: ORDER }, { provenance: { ...provenance, review: { state: "question", note: "Is this one order?" } } });
    const list = rest("GET", "/orders");
    const changed = inferOperations(graphOf(stated, verified, accepted, asked, list));
    expect(changed.map((i) => i.name)).toEqual(["PATCH /orders/{orderId}", "GET /orders"]);
    expect(stated.operation).toEqual({ action: "other" });
    expect(verified.operation).toBeUndefined();
    expect(accepted.operation).toBeUndefined();
    expect(list.operation).toEqual({ action: "read", entityRef: ORDER, scope: "collection" });
    // An Interaction that an import made still counts as one nobody worked on.
    expect(untouched(list)).toBe(true);
  });
});

/** The documents after a plan: the earlier ones with the plan's documents in place. */
const after = (existing: WasmsDocument[], documents: WasmsDocument[]) => [...existing.map((d) => documents.find((c) => c.id === d.id) ?? d), ...documents.filter((d) => !existing.some((e) => e.id === d.id))];
const named = (docs: WasmsDocument[], name: string) => docs.find((d) => d.name === name) as Interaction;
const pathParameter = (i: Interaction, name: string) => (i.representation as { parameters: HttpParameter[] }).parameters.find((p) => p.in === "path" && p.name === name)!;

describe("the importers", () => {
  it("a traffic import writes no operation on its own, and writes one once a path parameter has an Entity", async () => {
    const entries = parseHar(await fixture("shopfront-session.har"));
    const first = await planImport([], entries, { format: "har", slug: "shopfront" });
    expect(first.documents.filter((d) => "operation" in d)).toEqual([]);

    // A person says that orderId names an Order, and what one Interaction does.
    const app = first.documents.find((d) => d.id.startsWith("app_"))!.id;
    const order = { ...entity(newId("entity"), "Order"), applicationRef: app } as WasmsDocument;
    const docs = structuredClone([...first.documents, order]);
    for (const name of ["GET /api/orders/{orderId}", "GET /orders/{orderId}", "GET /api/orders/{orderId}/invoice"]) pathParameter(named(docs, name), "orderId").entityRef = order.id;
    named(docs, "GET /orders/{orderId}").operation = { action: "other" };

    const second = await planImport(docs, entries, { format: "har" });
    const now = after(docs, second.documents);
    expect(named(now, "GET /api/orders/{orderId}").operation).toEqual({ action: "read", entityRef: order.id, scope: "instance" });
    expect(named(now, "GET /api/orders").operation).toEqual({ action: "read", entityRef: order.id, scope: "collection" });
    expect(named(now, "GET /orders/{orderId}").operation).toEqual({ action: "other" });
    expect(named(now, "GET /api/orders/{orderId}/invoice").operation).toBeUndefined();
    expect(named(now, "POST /api/orders").operation).toEqual({ action: "create", entityRef: order.id, scope: "collection" });
    // Only those three changed, the report says so, and the result is a valid model.
    expect(second.documents.map((d) => d.name).sort()).toEqual(["GET /api/orders", "GET /api/orders/{orderId}", "POST /api/orders"]);
    expect(second.report.notes.filter((n) => n.includes("(operation)"))).toEqual([expect.stringMatching(/^Set what 3 Interactions do \(operation\).*: GET \/api\/orders, GET \/api\/orders\/\{orderId\}, POST \/api\/orders\./)]);
    for (const d of second.documents) expect(validateDocument(d).errors).toEqual([]);
    expect(lintGraph(new Graph(now)).filter((f) => f.rule === "WASMS-L110")).toEqual([]);

    // The same capture again changes nothing, and a corrected operation stays.
    named(now, "GET /api/orders").operation = { action: "search", entityRef: order.id, scope: "collection" };
    const third = await planImport(now, entries, { format: "har" });
    expect(third.documents).toEqual([]);
  });

  it("an OpenAPI import fills in the operation of an Interaction that traffic found", async () => {
    const traffic = await planImport([], parseHar(await fixture("shopfront-session.har")), { format: "har", slug: "shopfront" });
    const app = traffic.documents.find((d) => d.id.startsWith("app_"))!.id;
    const order = { ...entity(newId("entity"), "Order"), applicationRef: app } as WasmsDocument;
    const docs = structuredClone([...traffic.documents, order]);
    pathParameter(named(docs, "GET /api/orders/{orderId}"), "orderId").entityRef = order.id;
    named(docs, "POST /api/orders").operation = { action: "side-effect" };

    const plan = planOpenApi(docs, parseOpenApi(await fixture("shopfront.openapi.json")));
    const now = after(docs, plan.documents);
    expect(named(now, "GET /api/orders/{orderId}").operation).toEqual({ action: "read", entityRef: order.id, scope: "instance" });
    expect(named(now, "GET /api/orders").operation).toEqual({ action: "read", entityRef: order.id, scope: "collection" });
    expect(named(now, "POST /api/orders").operation).toEqual({ action: "side-effect" });
    expect((now.filter((d) => d.id.startsWith("int_")) as Interaction[]).filter((i) => i.operation)).toHaveLength(3);
    expect(plan.report.notes.filter((n) => n.includes("(operation)"))).toEqual([expect.stringMatching(/^Set what 2 Interactions do/)]);
    for (const d of plan.documents) expect(validateDocument(d).errors).toEqual([]);
    // The same spec again changes nothing.
    expect(planOpenApi(now, parseOpenApi(await fixture("shopfront.openapi.json"))).documents).toEqual([]);
  });
});
