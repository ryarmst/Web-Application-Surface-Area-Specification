import { describe, expect, it } from "vitest";
import { evaluateCriterion, scopeFromExchange, type HarEntry } from "./index.js";

const entry: HarEntry = {
  request: {
    method: "GET",
    url: "https://api.example.test/orders/42?expand=items",
    headers: [
      { name: "Cookie", value: "sid=abc; theme=dark" },
      { name: "Accept", value: "application/json" },
    ],
  },
  response: {
    status: 403,
    headers: [
      { name: "Content-Type", value: "application/json" },
      { name: "Set-Cookie", value: "sid=new; Path=/; HttpOnly" },
      { name: "Vary", value: "Accept" },
      { name: "vary", value: "Cookie" },
    ],
    content: { text: '{"error":{"code":"forbidden"}}' },
  },
};

describe("scopeFromExchange", () => {
  const scope = scopeFromExchange(entry);
  const holds = (condition: string, extra: Record<string, string> = {}) => evaluateCriterion({ condition, ...extra }, scope).matched;

  it("exposes the response to Criteria", () => {
    expect(holds("$statusCode == 403")).toBe(true);
    expect(holds("$response.header.content-type == 'application/json'")).toBe(true);
    expect(holds("$response.body#/error/code == 'forbidden'")).toBe(true);
    expect(holds("$.error.code == 'forbidden'", { type: "jsonpath", context: "$response.body" })).toBe(true);
  });

  it("joins repeated headers and reads cookies from headers", () => {
    expect(holds("$response.header.Vary == 'Accept, Cookie'")).toBe(true);
    expect(holds("$response.cookie.sid == 'new'")).toBe(true);
    expect(holds("$request.cookie.theme == 'dark'")).toBe(true);
  });

  it("splits the request URL", () => {
    expect(holds("$request.path == '/orders/42'")).toBe(true);
    expect(holds("$request.query.expand == 'items'")).toBe(true);
    expect(holds("$method == 'GET'")).toBe(true);
  });

  it("has no response members when the exchange has no response", () => {
    const s = scopeFromExchange({ request: entry.request });
    expect(s.response).toBeUndefined();
    expect(evaluateCriterion({ condition: "$statusCode == 403" }, s).matched).toBe(false);
  });
});
