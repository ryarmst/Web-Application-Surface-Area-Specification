import { join } from "node:path";
import { type Interaction, type Principal, type State, type TargetScope } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { describe, expect, it } from "vitest";
import { transformHttpRequest, type TransformRequest } from "./index.js";

const prov = { origin: "manual", verified: true, confidence: 1 } as const;
const targetScope = { id: "tgt_01KC0000000000000000000001", baseUrl: "https://api.example.test/v1/", urlRegex: "^https://api" } as TargetScope;

const patchUser = {
  id: "int_01KC0000000000000000000001",
  interfaceRef: "ifc_01KC0000000000000000000001",
  name: "Update user",
  protocol: "rest",
  representation: {
    method: "PATCH",
    path: "/users/{userId}",
    requestContentType: "application/json",
    parameters: [
      { name: "userId", in: "path", presence: "required", shapeRef: "shp_01KC0000000000000000000001" },
      { name: "expand", in: "query", shape: { kind: "string" } },
      { name: "displayName", in: "body", bodyPath: "/profile/displayName", presence: "required", shape: { kind: "string" } },
    ],
  },
  provenance: prov,
} as unknown as Interaction;

const customer = {
  id: "st_01KC0000000000000000000001",
  name: "Customer",
  principalRef: "prn_01KC0000000000000000000001",
  request: { inputs: [{ location: "header", name: "Authorization", expression: "Bearer {$session.accessToken}" }] },
  provenance: prov,
} as unknown as State;

const base: TransformRequest = {
  targetScope,
  interaction: patchUser,
  state: customer,
  observation: {
    id: "obs_01KC0000000000000000000001",
    stateRef: customer.id,
    inputs: [
      { parameter: "userId", roleRelative: { ownership: "self" } },
      { parameter: "expand", literal: "orders" },
      { parameter: "displayName", literal: "Alice {$not.an.expression}" },
    ],
  },
  principals: [
    { id: "prn_01KC0000000000000000000001", name: "Alice", owns: [{ entityRef: "ent_01KC0000000000000000000001", shapeRef: "shp_01KC0000000000000000000001", literal: "user/123" }] },
    { id: "prn_01KC0000000000000000000002", name: "Bob", owns: [{ entityRef: "ent_01KC0000000000000000000001", shapeRef: "shp_01KC0000000000000000000001", literal: "usr_2" }] },
  ] as unknown as Principal[],
};

describe("transformHttpRequest", () => {
  it("builds a request from target, State, representation and Observation", () => {
    const result = transformHttpRequest({ ...base, scope: { session: { accessToken: "t0k" } } });
    expect(result.unresolved).toEqual([]);
    expect(result.request.url).toBe("https://api.example.test/v1/users/user%2F123?expand=orders");
    expect(result.request.raw).toContain("PATCH /v1/users/user%2F123?expand=orders HTTP/1.1");
    expect(result.request.raw).toContain("Authorization: Bearer t0k");
    // literal values are never interpolated
    expect(JSON.parse(result.request.body ?? "")).toEqual({ profile: { displayName: "Alice {$not.an.expression}" } });
  });

  it("resolves roleRelative 'other' from another Principal's ownership", () => {
    const result = transformHttpRequest({
      ...base,
      scope: { session: { accessToken: "t" } },
      observation: { ...base.observation!, inputs: [{ parameter: "userId", roleRelative: { ownership: "other" } }] },
      values: { displayName: "x" },
    });
    expect(result.request.url).toBe("https://api.example.test/v1/users/usr_2");
  });

  it("keeps placeholders and reports what is unresolved", () => {
    const result = transformHttpRequest({ ...base, principals: [] });
    expect(result.request.raw).toContain("/v1/users/${userId}");
    expect(result.request.raw).toContain("Authorization: Bearer {$session.accessToken}");
    expect(result.unresolved.map((u) => u.code).sort()).toEqual(["unresolved-expression", "unresolved-role-relative"]);
  });

  it("keeps placeholders readable in query strings", () => {
    const result = transformHttpRequest({
      targetScope,
      interaction: { ...patchUser, representation: { method: "GET", path: "/cb", parameters: [{ name: "state", in: "query", presence: "required", shape: { kind: "string" } }, { name: "t", in: "query", shape: { kind: "string" } }] } } as Interaction,
      observation: { id: "obs_01KC0000000000000000000003", stateRef: customer.id, inputs: [{ parameter: "state", generated: {} }, { parameter: "t", expression: "{$session.token}" }] },
    });
    expect(result.request.url).toBe("https://api.example.test/v1/cb?state=${state}&t={$session.token}");
  });

  it("marks fuzz inputs as insertion points", () => {
    const result = transformHttpRequest({
      targetScope,
      interaction: { ...patchUser, representation: { method: "GET", path: "/search", parameters: [{ name: "q", in: "query", shape: { kind: "string" } }] } } as Interaction,
      observation: { id: "obs_01KC0000000000000000000002", stateRef: customer.id, inputs: [{ parameter: "q", fuzz: { payloadSet: "sqli" } }] },
    });
    expect(result.request.url).toBe("https://api.example.test/v1/search?q=§q§");
    expect(result.unresolved[0]?.code).toBe("fuzz-insertion-point");
  });

  it("creates arrays for JSON Pointer body paths", () => {
    const result = transformHttpRequest({
      targetScope,
      interaction: { ...patchUser, representation: { method: "POST", path: "/orders", requestContentType: "application/json", parameters: [{ name: "sku", in: "body", bodyPath: "/items/0/sku", presence: "required", shape: { kind: "string" } }] } } as Interaction,
      values: { sku: "SKU-1" },
    });
    expect(JSON.parse(result.request.body ?? "")).toEqual({ items: [{ sku: "SKU-1" }] });
  });

  it("encodes literal values that look like placeholders", () => {
    const result = transformHttpRequest({
      targetScope,
      interaction: {
        ...patchUser,
        representation: {
          method: "GET",
          path: "/p/{a}",
          parameters: [
            { name: "a", in: "path", shape: { kind: "string" } },
            { name: "q", in: "query", shape: { kind: "string" } },
          ],
        },
      } as Interaction,
      observation: { id: "obs_01KC0000000000000000000009", stateRef: customer.id, inputs: [{ parameter: "a", literal: "${7*7}" }, { parameter: "q", literal: "{$x}" }] },
    });
    expect(result.request.url).toBe("https://api.example.test/v1/p/%24%7B7*7%7D?q=%7B%24x%7D");
  });

  it("writes unresolved cookies as readable placeholders and keeps cookie values intact", () => {
    const result = transformHttpRequest({
      targetScope,
      interaction: {
        ...patchUser,
        representation: {
          method: "GET",
          path: "/me",
          parameters: [
            { name: "sid", in: "cookie", shape: { kind: "string" } },
            { name: "prefs", in: "cookie", shape: { kind: "string" } },
          ],
        },
      } as Interaction,
      observation: { id: "obs_01KC0000000000000000000009", stateRef: customer.id, inputs: [{ parameter: "sid", expression: "$session.sid" }, { parameter: "prefs", literal: "dGhlbWU=" }] },
    });
    expect(result.request.headers.find((h) => h.name === "Cookie")?.value).toBe("sid={$session.sid}; prefs=dGhlbWU=");
  });

  it("does not guess an owned value when nothing says which one is meant", () => {
    const result = transformHttpRequest({
      ...base,
      interaction: { ...patchUser, representation: { method: "GET", path: "/users/{userId}", parameters: [{ name: "userId", in: "path", presence: "required", shape: { kind: "string" } }] } } as Interaction,
      observation: { id: "obs_01KC0000000000000000000009", stateRef: customer.id, inputs: [{ parameter: "userId", roleRelative: { ownership: "self" } }] },
    });
    expect(result.unresolved.map((u) => u.code)).toContain("unresolved-role-relative");
  });

  it("builds the Acme Store IDOR probe from the example graph", async () => {
    const { graph } = await loadFolder(join(__dirname, "../../../examples/simple-spa"));
    const getOrder = graph.interactions.find((i) => i.name === "Get order")!;
    const other = getOrder.observations!.find((o) => o.name === "Another customer's order")!;
    const state = graph.get(other.stateRef) as State;
    const result = transformHttpRequest({
      targetScope: graph.targetScopeOf(graph.interfaceOf(getOrder)!)!,
      interaction: getOrder,
      observation: other,
      state,
      principals: graph.principals,
      scope: { session: { accessToken: "eyJ…" } },
    });
    expect(result.unresolved).toEqual([]);
    expect(result.request.raw.split("\r\n")[0]).toBe("GET /orders/7c9e6679-7425-40de-944b-e07fc1f90ae7 HTTP/1.1");
  });
});
