// Fixes from the agent mapping experiment (wasms-experiments/REPORT.md).
import { describe, expect, it } from "vitest";
import { parseExpression } from "./expressions.js";
import { Graph } from "./graph.js";
import { newId } from "./ids.js";
import { lintGraph, type LintOptions } from "./lint.js";
import { schemaUrl } from "./validate.js";

const prov = { origin: "manual", verified: true, confidence: 1 } as const;

interface Ids {
  app: string;
  tgt: string;
  ifc: string;
  int: string;
  st: string;
}

function graph(opts: { iface?: object; observations?: object[]; extra?: (ids: Ids) => object[]; interaction?: object } = {}) {
  const ids: Ids = { app: newId("application"), tgt: newId("targetScope"), ifc: newId("interface"), int: newId("interaction"), st: newId("state") };
  return {
    ids,
    graph: new Graph([
      { $schema: schemaUrl("core/application.json"), id: ids.app, name: "A", description: "d", provenance: prov },
      { $schema: schemaUrl("core/target-scope.json"), id: ids.tgt, applicationRef: ids.app, name: "t", description: "d", urlRegex: "^https://x", baseUrl: "https://x.test", provenance: prov },
      { $schema: schemaUrl("core/interface.json"), id: ids.ifc, applicationRef: ids.app, targetScopeRef: ids.tgt, name: "i", description: "d", protocol: "rest", provenance: prov, ...opts.iface },
      { $schema: schemaUrl("core/state.json"), id: ids.st, applicationRef: ids.app, name: "Anonymous", description: "d", provenance: prov },
      {
        $schema: schemaUrl("core/interaction.json"),
        id: ids.int,
        interfaceRef: ids.ifc,
        name: "Me",
        description: "d",
        protocol: "rest",
        safety: "safe",
        representation: { method: "GET", path: "/me" },
        observations: (opts.observations ?? []).map((o) => ({ id: newId("observation"), stateRef: ids.st, ...o })),
        provenance: prov,
        ...opts.interaction,
      },
      ...(opts.extra?.(ids) ?? []),
    ] as unknown as ConstructorParameters<typeof Graph>[0]),
  };
}
const findings = (g: Graph, options: LintOptions = {}) => lintGraph(g, options);
const rules = (g: Graph, options: LintOptions = {}) => findings(g, options).map((f) => f.rule);

describe("Interface defaultSignatures.unauthenticated", () => {
  it("is schema-valid and satisfies L202", () => {
    const { graph: g } = graph({
      iface: { defaultSignatures: { unauthenticated: [{ condition: "$statusCode == 302" }], denied: [{ condition: "$statusCode == 403" }] } },
      observations: [{ disposition: "unauthenticated", response: { status: 302 } }],
    });
    const r = rules(g);
    expect(r).not.toContain("WASMS-L001");
    expect(r).not.toContain("WASMS-L202");
  });

  it("still rejects keys that are not dispositions", () => {
    const { graph: g } = graph({ iface: { defaultSignatures: { forbidden: [{ condition: "$statusCode == 403" }] } } });
    expect(rules(g)).toContain("WASMS-L001");
  });
});

describe("$request and $response members", () => {
  it.each(["$request.method", "$request.url", "$request.path", "$request.body", "$request.header.X-LL-Key", "$request.query.page", "$response.status", "$response.cookie.sid", "$response.body#/id", "$request"])(
    "accepts %s",
    (source) => expect(() => parseExpression(source)).not.toThrow(),
  );

  it.each([
    ["$request.pathname", /unknown member \$request\.pathname/],
    ["$request.header", /needs one name/],
    ["$response.header.a.b", /needs one name/],
    ["$response.body.items", /has no members/],
    ["$response.query.x", /unknown member/],
  ])("rejects %s", (source, message) => expect(() => parseExpression(source)).toThrow(message));

  it("reports an unknown member as L010", () => {
    const { graph: g } = graph({ observations: [{ disposition: "allowed", outputs: [{ name: "p", from: { location: "body", path: "/p" } }], variables: [{ name: "sig", expression: "$request.pathname" }] }] });
    expect(findings(g).filter((f) => f.rule === "WASMS-L010").map((f) => f.message)).toContainEqual(expect.stringMatching(/unknown member/));
  });
});

describe("secret values in document text (L019)", () => {
  const withDescription = (description: string, extra?: (ids: Ids) => object[]) =>
    graph({ interaction: { description }, observations: [{ disposition: "allowed" }], extra }).graph;

  it("reports a known secret value written into a description", () => {
    const g = withDescription("Service key bh_svc_catalog_7f3a may add books.");
    expect(rules(g)).not.toContain("WASMS-L019");
    const hit = findings(g, { secretValues: ["bh_svc_catalog_7f3a"] }).find((f) => f.rule === "WASMS-L019");
    expect(hit?.path).toBe("/description");
  });

  it("reports well-known credential formats without a secrets list", () => {
    expect(rules(withDescription("Signature is HMAC-SHA256('whsec_test_123', ts.body)"))).toContain("WASMS-L019");
    expect(rules(withDescription("Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl"))).toContain("WASMS-L019");
  });

  it("does not report secret handles that spell out the value", () => {
    const g = withDescription("Uses $secrets.shop/whsec_test_123 for signing; SOAP handle ledgerline/carla-soap-pw.", (ids) => [
      { $schema: schemaUrl("core/principal.json"), id: newId("principal"), applicationRef: ids.app, name: "carla", description: "d", credential: { type: "password", secretRef: "ledgerline/carla-soap-pw" }, provenance: prov },
    ]);
    expect(rules(g, { secretValues: ["carla-soap-pw", "whsec_test_123"] })).not.toContain("WASMS-L019");
  });

  it("ignores recorded responses, which may hold session values", () => {
    const { graph: g } = graph({ observations: [{ disposition: "allowed", response: { status: 200, signature: [{ type: "regex", context: "$response.body", condition: "eyJhbGciOiJIUzI1NiJ9\\.eyJzdWIiOiIxMjM0NSJ9\\.c2lnbmF0dXJlLXZhbHVl" }] } }] });
    expect(rules(g)).not.toContain("WASMS-L019");
  });

  it("ignores values shorter than 6 characters", () => {
    expect(rules(withDescription("Order total is 12345 cents."), { secretValues: ["12345"] })).not.toContain("WASMS-L019");
  });
});
