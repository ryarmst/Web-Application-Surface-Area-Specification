// Spec changes for scanner integration (TODO-http-engine-integration.md).
import { describe, expect, it } from "vitest";
import { Graph } from "./graph.js";
import { newId } from "./ids.js";
import { lintGraph } from "./lint.js";
import { schemaUrl, validateAgainst } from "./validate.js";

const prov = { origin: "manual", verified: true, confidence: 1 } as const;

function graph(extra: (ids: { app: string; tgt: string; ifc: string; int: string }) => object[], observations: object[] = []) {
  const ids = { app: newId("application"), tgt: newId("targetScope"), ifc: newId("interface"), int: newId("interaction") };
  return new Graph([
    { $schema: schemaUrl("core/application.json"), id: ids.app, name: "A", description: "d", provenance: prov },
    { $schema: schemaUrl("core/target-scope.json"), id: ids.tgt, applicationRef: ids.app, name: "t", description: "d", urlRegex: "^https://x", baseUrl: "https://x.test", provenance: prov },
    { $schema: schemaUrl("core/interface.json"), id: ids.ifc, applicationRef: ids.app, targetScopeRef: ids.tgt, name: "i", description: "d", protocol: "rest", provenance: prov },
    {
      $schema: schemaUrl("core/interaction.json"),
      id: ids.int,
      interfaceRef: ids.ifc,
      name: "Me",
      protocol: "rest",
      safety: "safe",
      representation: { method: "GET", path: "/me" },
      observations,
      provenance: prov,
    },
    ...extra(ids),
  ] as unknown as ConstructorParameters<typeof Graph>[0]);
}
const rules = (g: Graph) => lintGraph(g).map((f) => f.rule);

describe("unauthenticated disposition", () => {
  it("is a valid disposition", () => {
    expect(validateAgainst(schemaUrl("primitives/disposition.json"), "unauthenticated").valid).toBe(true);
  });

  it("needs a signature (L202), which an Auth Scheme or the State can supply", () => {
    const st = newId("state");
    const auth = newId("authScheme");
    const obs = [{ id: newId("observation"), stateRef: st, disposition: "unauthenticated", response: { status: 401 } }];
    const state = (ids: { app: string }, more: object = {}) => ({ $schema: schemaUrl("core/state.json"), id: st, applicationRef: ids.app, name: "Expired", authSchemeRef: auth, provenance: prov, ...more });
    const scheme = (ids: { app: string }, more: object = {}) => ({ $schema: schemaUrl("core/auth-scheme.json"), id: auth, applicationRef: ids.app, name: "Bearer", type: "bearer-token", provenance: prov, ...more });

    expect(rules(graph((ids) => [state(ids), scheme(ids)], obs))).toContain("WASMS-L202");
    expect(rules(graph((ids) => [state(ids), scheme(ids, { unauthenticatedSignature: [{ condition: "$statusCode == 401" }] })], obs))).not.toContain("WASMS-L202");
    expect(rules(graph((ids) => [state(ids, { session: { loggedOutSignature: [{ condition: "$statusCode == 401" }] } }), scheme(ids)], obs))).not.toContain("WASMS-L202");
  });
});

describe("Auth Scheme session check (L208)", () => {
  const setup = (check?: (ids: { int: string }) => object) =>
    graph((ids) => {
      const auth = newId("authScheme");
      const wf = newId("workflow");
      return [
        { $schema: schemaUrl("core/auth-scheme.json"), id: auth, applicationRef: ids.app, name: "Bearer", type: "bearer-token", provenance: prov, ...(check ? { sessionCheck: check(ids) } : {}) },
        { $schema: schemaUrl("core/state.json"), id: newId("state"), applicationRef: ids.app, name: "User", authSchemeRef: auth, establishedBy: { workflowRef: wf }, provenance: prov },
        { $schema: schemaUrl("core/workflow.json"), id: wf, applicationRef: ids.app, name: "Log in", steps: [{ stepId: "s", interactionRef: ids.int }], provenance: prov },
      ];
    });

  it("is reported when a Workflow-established session has no check", () => {
    expect(rules(setup())).toContain("WASMS-L208");
  });

  it("is satisfied by a session check, which validates", () => {
    const g = setup((ids) => ({ interactionRef: ids.int, successCriteria: [{ condition: "$statusCode == 200" }] }));
    expect(rules(g)).not.toContain("WASMS-L208");
    for (const scheme of g.authSchemes) expect(validateAgainst(scheme.$schema, scheme).errors).toEqual([]);
  });
});

describe("Auth Scheme fields", () => {
  it("accepts rotation and companion tokens", () => {
    const doc = {
      $schema: schemaUrl("core/auth-scheme.json"),
      id: newId("authScheme"),
      applicationRef: newId("application"),
      name: "Cookie",
      type: "session-cookie",
      sessionIdentifiers: [{ location: "cookie", name: "SID", rotation: "per-response" }],
      companionTokens: [{ name: "csrf", purpose: "csrf", issuedIn: { location: "cookie", name: "XSRF-TOKEN" }, sendAs: { location: "header", name: "X-XSRF-TOKEN" }, rotation: "on-login" }],
      provenance: prov,
    };
    expect(validateAgainst(doc.$schema, doc).errors).toEqual([]);
    expect(validateAgainst(doc.$schema, { ...doc, companionTokens: [{ name: "csrf", issuedIn: { location: "cookie" } }] }).valid).toBe(false);
  });
});

describe("Criterion syntax (L018)", () => {
  it("reports invalid Criteria wherever they appear", () => {
    const obs = [{ id: newId("observation"), stateRef: newId("state"), disposition: "denied", response: { status: 403, signature: [{ condition: "$statusCode = 403" }] } }];
    const found = lintGraph(graph(() => [], obs)).filter((f) => f.rule === "WASMS-L018");
    expect(found).toHaveLength(1);
    expect(found[0]!.path).toMatch(/signature\/0$/);
  });

  it("accepts every Criterion type in its portable form", () => {
    const obs = [
      {
        id: newId("observation"),
        stateRef: newId("state"),
        disposition: "denied",
        response: {
          status: 403,
          signature: [
            { condition: "$statusCode == 403 && $response.header.content-type != 'text/html'" },
            { type: "regex", context: "$response.body", condition: "(?i)forbidden" },
            { type: "jsonpath", context: "$response.body", condition: "$.error.code == 'E403'" },
            { type: "xpath", context: "$response.body", condition: "//fault" },
          ],
        },
      },
    ];
    expect(rules(graph(() => [], obs))).not.toContain("WASMS-L018");
  });
});

describe("GraphQL arguments, wire records and detection", () => {
  it("validates inline arguments", () => {
    const rep = { path: "/graphql", operationType: "query", operationName: "Author", arguments: [{ name: "first", fieldPath: "author.books", argument: "first", shape: { kind: "integer" } }] };
    expect(validateAgainst(schemaUrl("protocols/graphql.json"), rep).errors).toEqual([]);
    expect(validateAgainst(schemaUrl("protocols/graphql.json"), { ...rep, arguments: [{ name: "x", fieldPath: "a..b", argument: "x", shape: { kind: "integer" } }] }).valid).toBe(false);
  });

  it("validates a wire record and an exchange that references one", () => {
    const hash = `sha256:${"a".repeat(64)}`;
    expect(validateAgainst(schemaUrl("evidence/wire.json"), { $schema: schemaUrl("evidence/wire.json"), hash, protocol: "h2", frames: [{ direction: "sent", type: 1, flags: 4, streamId: 1 }] }).errors).toEqual([]);
    const exchange = {
      $schema: schemaUrl("evidence/exchange.json"),
      hash,
      wireRef: hash,
      batch: { id: "b1", strategy: "http2-single-packet", size: 20, position: 3 },
      entry: { request: { method: "GET", url: "https://x.test/", httpVersion: "HTTP/2", headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: 0 } },
    };
    expect(validateAgainst(exchange.$schema, exchange).errors).toEqual([]);
  });

  it("validates detection on a Finding", () => {
    const finding = {
      $schema: schemaUrl("core/finding.json"),
      id: newId("finding"),
      applicationRef: newId("application"),
      name: "SQL injection in orderId",
      kind: "vulnerability",
      targetRefs: [newId("interaction")],
      status: "open",
      severity: "high",
      provenance: { origin: "observed", verified: false, confidence: 0.9, source: "http-engine" },
      detection: { tool: "http-engine/0.1.0", jobRef: "job-42", testCaseRef: "sqli-numeric", parameter: "orderId", payload: { set: "sqli-numeric", hash: `sha256:${"b".repeat(64)}`, index: 7 } },
    };
    expect(validateAgainst(finding.$schema, finding).errors.map((e) => `${e.path} ${e.message}`)).toEqual([]);
  });
});
