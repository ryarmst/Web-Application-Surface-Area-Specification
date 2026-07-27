import { describe, expect, it } from "vitest";
import { transformRestRequest, type TransformRequest } from "./index.js";

const base: TransformRequest = {
  targetScope: {
    id: "acme:store:target:production",
    baseUrl: "https://api.example.test/v1/",
    protocol: "HTTP/1.1",
  },
  interaction: {
    id: "acme:store:iface:rest:get-user",
    representation: {
      formType: "rest",
      method: "PATCH",
      path: "/users/{userId}",
      requestContentType: "application/json",
      parameters: [
        { name: "userId", in: "path", required: true },
        { name: "expand", in: "query" },
        { name: "displayName", in: "body", bodyPath: "/profile/displayName", required: true },
      ],
    },
  },
  state: {
    id: "acme:store:state:customer",
    request: {
      inputs: [
        {
          name: "Authorization",
          location: "header",
          from: "$principal.credential.secretRef",
        },
      ],
    },
  },
  observation: {
    id: "acme:store:iface:rest:get-user:obs:self",
    stateRef: "acme:store:state:customer",
    inputs: [
      { name: "userId", parameter: "userId", value: "${userId}" },
      { name: "expand", parameter: "expand", value: "orders" },
      { name: "displayName", parameter: "displayName", value: "Alice" },
    ],
  },
};

describe("transformRestRequest", () => {
  it("builds a raw REST request from target, state, representation, and observation", () => {
    const result = transformRestRequest({
      ...base,
      values: { userId: "user/123" },
      runtimeValues: {
        "$principal.credential.secretRef": "Bearer test-token",
      },
    });

    expect(result.unresolved).toEqual([]);
    expect(result.request.url).toBe("https://api.example.test/v1/users/user%2F123?expand=orders");
    expect(result.request.raw).toContain("PATCH /v1/users/user%2F123?expand=orders HTTP/1.1");
    expect(result.request.raw).toContain("Authorization: Bearer test-token");
    expect(JSON.parse(result.request.body ?? "")).toEqual({
      profile: { displayName: "Alice" },
    });
  });

  it("preserves unresolved placeholders and returns structured diagnostics", () => {
    const result = transformRestRequest(base);

    expect(result.request.raw).toContain("/v1/users/${userId}");
    expect(result.unresolved.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["unresolved-variable", "unresolved-expression"]),
    );
  });

  it("uses caller-provided values without an Observation", () => {
    const result = transformRestRequest({
      targetScope: base.targetScope,
      interaction: {
        id: "acme:store:iface:rest:list-products",
        representation: {
          formType: "rest",
          method: "GET",
          path: "/products",
          parameters: [{ name: "category", in: "query" }],
        },
      },
      values: { category: "security tools" },
    });

    expect(result.request.url).toBe("https://api.example.test/v1/products?category=security+tools");
    expect(result.unresolved).toEqual([]);
  });

  it("creates arrays while applying JSON Pointer body paths", () => {
    const result = transformRestRequest({
      targetScope: base.targetScope,
      interaction: {
        id: "acme:store:iface:rest:create-order",
        representation: {
          formType: "rest",
          method: "POST",
          path: "/orders",
          requestContentType: "application/json",
          parameters: [
            { name: "sku", in: "body", bodyPath: "/items/0/sku", required: true },
          ],
        },
      },
      values: { sku: "SKU-1" },
    });

    expect(JSON.parse(result.request.body ?? "")).toEqual({
      items: [{ sku: "SKU-1" }],
    });
  });
});
