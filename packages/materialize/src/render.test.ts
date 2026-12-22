import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { loadFolder } from "@wasms/core/node";
import { describe, expect, it } from "vitest";
import { hasBrokenLines, materialize, openSlots, toCurl, toRawRequest, type RequestTemplate } from "./index.js";

const examples = join(import.meta.dirname, "../../../examples");
const load = async (name: string) => (await loadFolder(join(examples, name))).graph;
const template = (request: RequestTemplate["request"]): RequestTemplate => ({
  format: "wasms-request-template/1",
  source: { interactionRef: "int_x", protocol: "rest" },
  request,
  slots: [],
  diagnostics: [],
});

describe("toRawRequest", () => {
  it("writes REST, GraphQL and SOAP requests", async () => {
    const rest = materialize(await load("simple-spa"), { interactionId: "int_01M8QEDC0W000000000000000W", observationId: "obs_01M8QEDC1D000000000000001D" });
    expect(toRawRequest(rest)).toBe(
      ["GET /orders/3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f HTTP/1.1", "Host: api.acme-store.test", "Authorization: Bearer {$session.accessToken}", "", ""].join("\r\n"),
    );
    const graphql = toRawRequest(materialize(await load("graphql-api"), { interactionId: "int_01M8T0T30F000000000000000F", observationId: "obs_01M8T0T30M000000000000000M" }));
    const [head, body] = graphql.split("\r\n\r\n") as [string, string];
    expect(head).toMatch(/^POST \/\S* HTTP\/1\.1\r\nHost: /);
    expect(head).toContain("Content-Type: application/json");
    expect(JSON.parse(body).operationName).toBe("GetBook");
    const soap = toRawRequest(materialize(await load("soap-service"), { interactionId: "int_01M8WK6T0B000000000000000B", observationId: "obs_01M8WK6T0E000000000000000E" }));
    expect(soap).toContain('SOAPAction: "urn:acme:billing:v2#GetInvoice"');
    expect(soap).toContain("<invoiceNumber>INV-00012345</invoiceNumber>");
  });

  it("keeps placeholders, ports and a query without a path, and does not repeat Host", () => {
    expect(toRawRequest(template({ method: "GET", url: "${baseUrl}/a?b=1", headers: [] }))).toBe("GET /a?b=1 HTTP/1.1\r\nHost: ${host}\r\n\r\n");
    expect(toRawRequest(template({ method: "GET", url: "http://u:p@h.test:8080?q=1", headers: [] }))).toBe("GET /?q=1 HTTP/1.1\r\nHost: h.test:8080\r\n\r\n");
    expect(toRawRequest(template({ method: "GET", url: "https://h.test/../x", headers: [{ name: "host", value: "other.test" }] }))).toBe("GET /../x HTTP/1.1\r\nhost: other.test\r\n\r\n");
  });
});

describe("the request head", () => {
  it("never lets a value start a header of its own", () => {
    const t = template({ method: "GET", url: "https://h.test/a", headers: [{ name: "X-A", value: "1\r\nX-Evil: 2" }] });
    expect(toRawRequest(t).split("\r\n")).toEqual(["GET /a HTTP/1.1", "Host: h.test", "X-A: 1 X-Evil: 2", "", ""]);
    expect(toCurl(t)).toContain("-H 'X-A: 1 X-Evil: 2'");
    expect(hasBrokenLines(t)).toBe(true);
    expect(hasBrokenLines(template({ method: "POST", url: "https://h.test/a", headers: [], body: { text: "a\r\nb" } }))).toBe(false);
  });

  it("leaves out a fragment but keeps a placeholder that has a #", () => {
    expect(toRawRequest(template({ method: "GET", url: "https://h.test/app?x=1#settings", headers: [] }))).toMatch(/^GET \/app\?x=1 HTTP/);
    const expression = "$steps.a.outputs.b#/id";
    const t = template({ method: "GET", url: `https://h.test/app?x=${expression}#settings`, headers: [] });
    t.slots.push({ id: "x", parameter: "x", origin: "observation", locator: [{ in: "query", name: "x" }], value: { kind: "expression", expression }, insertable: true });
    expect(toRawRequest(t)).toContain(`GET /app?x=${expression} HTTP`);
    expect(toCurl(t)).toContain(`--url 'https://h.test/app?x=${expression}'`);
  });
});

describe("toCurl", () => {
  it("passes every value to curl unchanged through a shell", () => {
    const nasty = "it's $(id) `id` \"q\" \\ {a,b} [1-3]\nnext";
    const command = toCurl(
      template({ method: "POST", url: `https://h.test/{x}?q=[1]'`, headers: [{ name: "X-A", value: nasty }, { name: "X-Empty", value: "" }], body: { text: `@/etc/passwd ${nasty}` } }),
    );
    // The shell runs a stand-in that prints its arguments, one per NUL.
    const out = execFileSync("sh", ["-c", `curl() { printf '%s\\0' "$@"; }\n${command}`], { encoding: "utf8" }).split("\0").slice(0, -1);
    expect(out).toEqual(["--globoff", "--path-as-is", "-X", "POST", "-H", `X-A: ${nasty.replace("\n", " ")}`, "-H", "X-Empty;", "--data-raw", `@/etc/passwd ${nasty}`, "--url", `https://h.test/{x}?q=[1]'`]);
  });
});

describe("openSlots", () => {
  it("lists what a person must supply, not optional parameters nobody set", async () => {
    const graph = await load("simple-spa");
    const t = materialize(graph, { interactionId: "int_01M8QEDC0S000000000000000S", observationId: "obs_01M8QEDC150000000000000015" });
    expect(openSlots(t).map((s) => [s.parameter, s.value.kind])).toEqual([["password", "expression"]]);
    expect(openSlots(materialize(graph, { interactionId: "int_01M8QEDC0S000000000000000S" })).map((s) => s.parameter)).toEqual(["username", "password"]);
  });
});
