import { describe, expect, it } from "vitest";
import { carriesDiscriminator, dispositionForStatus, inferShape, matchPathTemplate, methodOverride, requestInputs, requestParameters, safetyForMethod, type HarHeader } from "./index.js";

describe("capture helpers", () => {
  it("match a concrete path to a template", () => {
    expect(matchPathTemplate("/orders/{orderId}/invoice", "/orders/ord_1/invoice")).toEqual({ values: { orderId: "ord_1" }, literals: 13 });
    expect(matchPathTemplate("/orders/{orderId}", "/orders")).toBeUndefined();
    expect(matchPathTemplate("/a/{x}", "/a/%ZZ")?.values).toEqual({ x: "%ZZ" });
  });

  it("guess Shapes, including base64-encoded JSON", () => {
    expect(inferShape("eyJjYXRlZ29yeSI6Im91dGRvb3IifQ==")).toEqual({ kind: "json-object", properties: [{ key: "category", shape: { kind: "string" } }], encodings: ["base64"] });
    expect(inferShape("abcd")).toEqual({ kind: "string" });
    expect(inferShape("42")).toEqual({ kind: "integer" });
  });

  it("scaffold parameters and read Inputs back from the same request", () => {
    const request = {
      method: "POST",
      url: "https://shop.test/api/orders/ord_7c1f00a1/notes?draft=1",
      headers: [
        { name: "Content-Type", value: "application/json; charset=utf-8" },
        { name: "X-XSRF-TOKEN", value: "abc" },
        { name: "X-Trace", value: "t1" },
      ],
      body: '{"text":"hi","n":2}',
    };
    const { template, parameters, requestContentType } = requestParameters(request, "/orders/ord_7c1f00a1/notes", { ignoreHeaders: ["x-xsrf-token"] });
    expect(template).toBe("/orders/{orderId}/notes");
    expect(requestContentType).toBe("application/json");
    expect(parameters.map((p) => `${p.in}:${p.name}`)).toEqual(["path:orderId", "query:draft", "header:X-Trace", "body:text", "body:n"]);
    expect(requestInputs(parameters, template, request, "/orders/ord_7c1f00a1/notes")).toEqual([
      { parameter: "orderId", literal: "ord_7c1f00a1" },
      { parameter: "draft", literal: "1" },
      { parameter: "X-Trace", literal: "t1" },
      { parameter: "text", literal: "hi" },
      { parameter: "n", literal: 2 },
    ]);
  });

  it("read multipart form parts; file parts are binary and get no literal", () => {
    const body = ["--b1", 'Content-Disposition: form-data; name="caption"', "", "me", "--b1", 'Content-Disposition: form-data; name="avatar"; filename="me.svg"', "Content-Type: image/svg+xml", "", "<svg/>", "--b1--", ""].join("\r\n");
    const request = { method: "POST", url: "https://shop.test/me/avatar", headers: [{ name: "Content-Type", value: "multipart/form-data; boundary=b1" }], body };
    const { parameters, requestContentType } = requestParameters(request, "/me/avatar");
    expect(requestContentType).toBe("multipart/form-data");
    expect(parameters).toEqual([
      { name: "caption", in: "body", bodyPath: "caption", shape: { kind: "string" } },
      { name: "avatar", in: "body", bodyPath: "avatar", shape: { kind: "binary", contentType: "image/svg+xml" } },
    ]);
    expect(requestInputs(parameters, "/me/avatar", request, "/me/avatar")).toEqual([{ parameter: "caption", literal: "me" }]);
  });

  it("read the method that a POST asks for, wherever it is", () => {
    const post = (body: string, type = "application/x-www-form-urlencoded", url = "https://a.test/x", extra: HarHeader[] = []) => ({ method: "POST", url, headers: [{ name: "Content-Type", value: type }, ...extra], body });
    expect(methodOverride(post("_method=delete&id=1"))).toEqual({ in: "body", nameOrPath: "_method", value: "delete" });
    expect(methodOverride(post('--b\r\nContent-Disposition: form-data; name="_method"\r\n\r\npatch\r\n--b--\r\n', "multipart/form-data; boundary=b"))).toMatchObject({ value: "patch" });
    expect(methodOverride(post('{"_method":"PUT"}', "application/json"))).toMatchObject({ in: "body", value: "PUT" });
    expect(methodOverride(post("", "text/plain", "https://a.test/x?_method=DELETE"))).toMatchObject({ in: "query" });
    expect(methodOverride(post("", "text/plain", undefined, [{ name: "x-http-method-override", value: "PATCH" }]))).toEqual({ in: "header", nameOrPath: "X-HTTP-Method-Override", value: "PATCH" });
    expect([methodOverride(post("_method=post")), methodOverride(post("method=delete")), methodOverride({ method: "GET", url: "https://a.test/?_method=delete", headers: [] })]).toEqual([undefined, undefined, undefined]);
    const carries = (value: string, body: string) => carriesDiscriminator(post(body), { in: "body", nameOrPath: value === "a" ? "action" : "_method", value });
    expect([carries("delete", "_method=DELETE"), carries("delete", "_method=patch"), carries("a", "action=A"), carries("a", "action=a")]).toEqual([true, false, false, true]);
  });

  it("map status codes and methods", () => {
    expect([401, 403, 404, 422, 302, 503, 200].map(dispositionForStatus)).toEqual(["unauthenticated", "denied", "not-found", "invalid", "redirected", "error", "allowed"]);
    expect(["GET", "PATCH", "DELETE"].map(safetyForMethod)).toEqual(["safe", "state-changing", "destructive"]);
  });
});
