// Regression tests for the 0.6.1 fixes (Gemini's 0.6 implementation review).
import { describe, expect, it } from "vitest";
import { applyRetention, truncateUtf8 } from "./evidence.js";
import { parseExpression, parseTemplate, resolveExpression } from "./expressions.js";
import { Graph } from "./graph.js";
import { newId } from "./ids.js";
import { lintGraph } from "./lint.js";
import { inferPathTemplate, interactionSignature } from "./signature.js";
import type { HarEntry, Interaction } from "./types.js";
import { schemaUrl, validateAgainst } from "./validate.js";

const prov = { origin: "manual", verified: true, confidence: 1 } as const;

/** A minimal graph: Application, Target Scope, one Interface of the given protocol. */
function graphWith(protocol: string, extra: (ids: { app: string; tgt: string; ifc: string }) => object[]) {
  const ids = { app: newId("application"), tgt: newId("targetScope"), ifc: newId("interface") };
  return new Graph(([
    { $schema: schemaUrl("core/application.json"), id: ids.app, name: "A", description: "d", provenance: prov },
    { $schema: schemaUrl("core/target-scope.json"), id: ids.tgt, applicationRef: ids.app, name: "t", description: "d", urlRegex: "^https://x", baseUrl: "https://x.test", provenance: prov },
    { $schema: schemaUrl("core/interface.json"), id: ids.ifc, applicationRef: ids.app, targetScopeRef: ids.tgt, name: "i", description: "d", protocol, provenance: prov },
    ...extra(ids),
  ] as unknown[]) as ConstructorParameters<typeof Graph>[0]);
}

const rules = (g: Graph) => lintGraph(g).map((f) => f.rule);

describe("validator", () => {
  it("reports a value-source conflict (two oneOf branches match)", () => {
    const result = validateAgainst(schemaUrl("core/input.json"), { parameter: "x", literal: "a", expression: "$vars.y" });
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.message)).toContain("matches more than one alternative; give exactly one of the mutually exclusive properties");
  });

  it("forbids shapeRef and shape together on a response header", () => {
    const result = validateAgainst(schemaUrl("core/response.json"), { headers: [{ name: "X-A", shapeRef: newId("shape"), shape: { kind: "string" } }] });
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("accepts truncation as one object (0.6.0) or a list", () => {
    const t = { part: "response-body", originalSize: 10, originalHash: `sha256:${"a".repeat(64)}` };
    const entry = { request: { method: "GET", url: "https://x.test/", httpVersion: "HTTP/1.1", headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: -1 } };
    const base = { $schema: schemaUrl("evidence/exchange.json"), hash: `sha256:${"b".repeat(64)}`, entry };
    expect(validateAgainst("evidence/exchange.json", { ...base, truncated: t }).errors).toEqual([]);
    expect(validateAgainst("evidence/exchange.json", { ...base, truncated: [t, { ...t, part: "request-body" }] }).errors).toEqual([]);
  });
});

describe("linter", () => {
  it("never looks inside recorded data", () => {
    const g = graphWith("rest", ({ ifc }) => [
      {
        $schema: schemaUrl("core/interaction.json"),
        id: newId("interaction"),
        interfaceRef: ifc,
        name: "x",
        description: "d",
        protocol: "rest",
        safety: "read-only",
        representation: { method: "GET", path: "/x", parameters: [{ name: "q", in: "query", shape: { kind: "string", examples: [{ semantic: "nope", id: "int_01M8QEDC0W000000000000000W" }] } }] },
        observations: [
          {
            id: newId("observation"),
            stateRef: newId("state"),
            disposition: "allowed",
            inputs: [{ parameter: "q", literal: { note: "int_01M8QEDC0W000000000000000W", expression: "{oops", kind: "opaque" } }],
          },
        ],
        provenance: prov,
      },
    ]);
    const found = lintGraph(g).filter((f) => f.path?.includes("literal") || f.path?.includes("examples"));
    expect(found).toEqual([]);
  });

  it("reports literals for inline secret Shapes and credential literals in States", () => {
    const g = graphWith("rest", ({ app, ifc }) => {
      const st = newId("state");
      return [
        {
          $schema: schemaUrl("core/state.json"),
          id: st,
          applicationRef: app,
          name: "s",
          description: "d",
          request: {
            inputs: [
              { location: "header", name: "Authorization", literal: "Bearer abc" },
              { location: "header", name: "Accept", literal: "application/json" },
              { location: "soap-header", name: "wsse:Security/wsse:UsernameToken/wsse:Username", literal: "svc" },
            ],
          },
          provenance: prov,
        },
        {
          $schema: schemaUrl("core/interaction.json"),
          id: newId("interaction"),
          interfaceRef: ifc,
          name: "x",
          description: "d",
          protocol: "rest",
          safety: "state-changing",
          representation: { method: "POST", path: "/x", requestContentType: "application/json", parameters: [{ name: "pw", in: "body", bodyPath: "/pw", shape: { kind: "string", tracking: "secret" } }] },
          observations: [{ id: newId("observation"), stateRef: st, disposition: "allowed", inputs: [{ parameter: "pw", literal: "hunter2" }] }],
          provenance: prov,
        },
      ];
    });
    const l011 = lintGraph(g).filter((f) => f.rule === "WASMS-L011");
    expect(l011.map((f) => f.path).sort()).toEqual(["/observations/0/inputs/0/literal", "/request/inputs/0/literal"]);
  });

  it("checks Control and Auth Scheme types against their registries", () => {
    const g = graphWith("rest", ({ app }) => [
      { $schema: schemaUrl("core/control.json"), id: newId("control"), applicationRef: app, name: "c", description: "d", type: "not-a-control", appliesTo: {}, provenance: prov },
      { $schema: schemaUrl("core/auth-scheme.json"), id: newId("authScheme"), applicationRef: app, name: "a", description: "d", type: "not-a-scheme", provenance: prov },
    ]);
    const l102 = lintGraph(g).filter((f) => f.rule === "WASMS-L102").map((f) => f.message);
    expect(l102.some((m) => m.includes("control-types"))).toBe(true);
    expect(l102.some((m) => m.includes("auth-scheme-types"))).toBe(true);
  });

  it("checks computation steps: what they read, and the one value they give", () => {
    const wf = (computed: object, rest: object = {}) => ({
      $schema: schemaUrl("workflows/workflow.json"), id: newId("workflow"), applicationRef: newId("application"), name: "wf", provenance: prov,
      steps: [{ stepId: "make", computed, ...rest }, { stepId: "use", computed: { fn: "sha256", args: { input: { expression: "$steps.make.outputs.value" } } } }],
    });
    const errors = (doc: object) => lintGraph(new Graph([doc] as never)).filter((f) => ["WASMS-L001", "WASMS-L016", "WASMS-L020"].includes(f.rule)).map((f) => `${f.rule} ${f.path}`);
    expect(errors(wf({ fn: "hmac", args: { key: { expression: "$secrets.app/key" }, message: { expression: "{$inputs.a}.{$workflows.w.outputs.b}" } } }))).toEqual([]);
    expect(errors(wf({ fn: "sha256", args: { input: { expression: "$request.body" } } }))).toEqual(["WASMS-L020 /steps/0/computed/args/input/expression"]);
    expect(errors(wf({ fn: "uuid" }, { onSuccess: [{ name: "end", type: "end", criteria: [{ condition: "$statusCode == 200" }] }] }))).toEqual(["WASMS-L020 /steps/0/actions/0/criteria/0"]);
    expect(errors(wf({ fn: "sha256", args: { input: { expression: "$steps.use.outputs.other" } } }))).toEqual(["WASMS-L016 /steps/0/computed/args/input/expression"]);
    // It is a computation or a request, never both.
    for (const both of [{ interactionRef: newId("interaction") }, { bindings: [] }, { outputs: {} }]) expect(errors(wf({ fn: "uuid" }, both)).some((e) => e.startsWith("WASMS-L001"))).toBe(true);
  });

  it("reports $steps outside a Workflow, and unknown steps in criteria and computed args", () => {
    const g = graphWith("rest", ({ app, ifc }) => {
      const int = newId("interaction");
      return [
        {
          $schema: schemaUrl("core/interaction.json"),
          id: int,
          interfaceRef: ifc,
          name: "x",
          description: "d",
          protocol: "rest",
          safety: "read-only",
          representation: { method: "GET", path: "/x", parameters: [{ name: "q", in: "query", shape: { kind: "string" } }] },
          observations: [{ id: newId("observation"), stateRef: newId("state"), disposition: "allowed", inputs: [{ parameter: "q", expression: "$steps.a.outputs.b" }] }],
          provenance: prov,
        },
        {
          $schema: schemaUrl("workflows/workflow.json"),
          id: newId("workflow"),
          applicationRef: app,
          name: "w",
          description: "d",
          steps: [
            {
              stepId: "one",
              interactionRef: int,
              bindings: [{ target: "q", computed: { fn: "sha256", args: { value: { expression: "$steps.ghost.outputs.x" } } } }],
              successCriteria: [{ condition: "$steps.phantom.outputs.y == 1" }],
            },
          ],
          provenance: prov,
        },
      ];
    });
    const found = lintGraph(g);
    expect(found.filter((f) => f.rule === "WASMS-L017")).toHaveLength(1);
    const l016 = found.filter((f) => f.rule === "WASMS-L016").map((f) => f.message);
    expect(l016).toEqual(expect.arrayContaining(["no step 'ghost'", "no step 'phantom'"]));
  });

  it("checks Observation provenance and evidence references", () => {
    const missing = `sha256:${"c".repeat(64)}`;
    const g = graphWith("rest", ({ ifc }) => [
      {
        $schema: schemaUrl("core/interaction.json"),
        id: newId("interaction"),
        interfaceRef: ifc,
        name: "x",
        description: "d",
        protocol: "rest",
        safety: "read-only",
        representation: { method: "GET", path: "/x" },
        observations: [
          { id: newId("observation"), stateRef: newId("state"), disposition: "allowed", provenance: { origin: "inferred", verified: false, confidence: 0.5 } },
          { id: newId("observation"), stateRef: newId("state"), disposition: "allowed", provenance: { origin: "observed", verified: true, confidence: 1 } },
          { id: newId("observation"), stateRef: newId("state"), disposition: "allowed", evidence: [{ ref: missing }] },
        ],
        provenance: prov,
      },
    ]);
    const found = lintGraph(g, { evidence: new Set() });
    expect(found.find((f) => f.rule === "WASMS-L103")?.path).toBe("/observations/0/provenance");
    expect(found.find((f) => f.rule === "WASMS-L206")?.path).toBe("/observations/1/provenance");
    expect(found.some((f) => f.rule === "WASMS-L002" && f.message.includes(missing))).toBe(true);
  });

  it("keeps the source of unparseable files", () => {
    const g = new Graph([]);
    g.problems.push({ code: "parse-error", message: "bad JSON", source: "states/broken.json" });
    expect(lintGraph(g).find((f) => f.rule === "WASMS-L001")?.source).toBe("states/broken.json");
  });
});

describe("expressions", () => {
  it("treats a leading $ that is not an expression token as text", () => {
    expect(parseTemplate("$100 for {$vars.item}")).toEqual([{ text: "$100 for " }, { expression: parseExpression("$vars.item") }]);
    expect(() => parseTemplate("$sesion.token")).toThrow(/unknown expression root/);
  });

  it("follows RFC 6901 for the pointer /", () => {
    expect(resolveExpression(parseExpression("$response.body#/"), { response: { body: { "": 1, a: 2 } } })).toBe(1);
    expect(resolveExpression(parseExpression("$response.body#"), { response: { body: { a: 2 } } })).toEqual({ a: 2 });
  });
});

describe("signatures and path inference", () => {
  const rest = (rep: object) => interactionSignature({ protocol: "rest", representation: rep } as Pick<Interaction, "protocol" | "representation">);

  it("includes the content type of a body-carrying draft", () => {
    expect(rest({ method: "POST", path: "/o", requestContentType: "application/json" })).not.toBe(rest({ method: "POST", path: "/o", requestContentType: "application/xml" }));
    expect(rest({ method: "POST", path: "/o", requestContentType: "application/json" })).toBe(
      rest({ method: "POST", path: "/o", requestContentType: "application/json", parameters: [{ name: "a", in: "body", bodyPath: "/a" }] }),
    );
    expect(rest({ method: "POST", path: "/o", requestContentType: "application/json" })).toBe("rest POST /o application/json");
    expect(rest({ method: "GET", path: "/o", requestContentType: "application/json" })).toBe("rest GET /o");
  });

  it("survives malformed percent-encoding", () => {
    expect(inferPathTemplate("/a/%ZZ/b/100%").template).toBe("/a/%ZZ/b/100%");
    expect(inferPathTemplate("/users/%31%32").parameters[0]?.value).toBe("12");
  });

  it("keeps version and algorithm segments literal", () => {
    expect(inferPathTemplate("/api/v10/sha256/base64/oauth20").template).toBe("/api/v10/sha256/base64/oauth20");
    expect(inferPathTemplate("/users/usr_1001").template).toBe("/users/{userId}");
    expect(inferPathTemplate("/orders/ord_7c1f00a1/invoice").template).toBe("/orders/{orderId}/invoice");
    expect(inferPathTemplate("/customers/cus_NfA2bQc9").template).toBe("/customers/{customerId}");
    expect(inferPathTemplate("/docs/en-US/x-ray/api-v2/build-latest").template).toBe("/docs/en-US/x-ray/api-v2/build-latest");
  });
});

describe("Controls", () => {
  it("match SOAP and default-method GraphQL Interactions by method", () => {
    const g = graphWith("soap", ({ app, ifc }) => [
      { $schema: schemaUrl("core/control.json"), id: newId("control"), applicationRef: app, name: "c", description: "d", type: "waf", appliesTo: { interfaceRefs: [ifc], methods: ["POST"] }, provenance: prov },
      {
        $schema: schemaUrl("core/interaction.json"),
        id: newId("interaction"),
        interfaceRef: ifc,
        name: "op",
        description: "d",
        protocol: "soap",
        representation: { path: "/svc", soapVersion: "1.1", operation: "Get", namespace: "urn:x" },
        provenance: prov,
      },
    ]);
    expect(g.activeControls(g.interactions[0]!)).toHaveLength(1);
  });
});

describe("evidence retention", () => {
  const entry = (requestText: string, responseMime: string): HarEntry =>
    ({
      startedDateTime: "2026-01-01T00:00:00Z",
      time: 1,
      request: { method: "POST", url: "https://x.test/", httpVersion: "HTTP/1.1", headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: -1, postData: { mimeType: "text/plain", text: requestText } },
      response: { status: 200, statusText: "OK", httpVersion: "HTTP/1.1", headers: [], cookies: [], content: { size: 3, mimeType: responseMime, text: "PNG" }, redirectURL: "", headersSize: -1, bodySize: -1 },
      cache: {},
      timings: { send: 0, wait: 0, receive: 0 },
    }) as HarEntry;

  it("still truncates the request body when the response body is dropped", async () => {
    const r = await applyRetention(entry("x".repeat(50), "image/png"), { maxBodyBytes: 20, skipStaticBodies: true });
    expect(r.bodyOmitted).toBe(true);
    expect(r.entry.request.postData?.text).toHaveLength(20);
    expect(r.truncated).toEqual([expect.objectContaining({ part: "request-body", originalSize: 50 })]);
  });

  it("truncates by UTF-8 bytes without splitting characters", () => {
    const cut = truncateUtf8("ééééé", 5); // 2 bytes each
    expect(cut).toBe("éé");
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(5);
    expect(truncateUtf8("a😀b", 3)).toBe("a");
  });
});

describe("malformed computed arguments in draft models", () => {
  const locations = ["observation", "state", "computation", "binding"] as const;
  const malformed = ["$request.body", 42, null, [], { expression: 42 }, { expression: null }];
  it.each(locations.flatMap((location) => malformed.map((argument) => ({ location, argument }))))(
    "$location computation reports schema errors for $argument without stopping lint",
    ({ location, argument }) => {
      const g = graphWith("rest", ({ app, ifc }) => {
        const state = newId("state");
        const interaction = newId("interaction");
        const inWorkflow = location === "computation" || location === "binding";
        const computed = { fn: "sha256", args: { input: argument, other: { expression: inWorkflow ? "$steps.missing.outputs.value" : "$vars.missing" } } };
        return [
          { $schema: schemaUrl("core/state.json"), id: state, applicationRef: app, name: "s", provenance: prov,
            ...(location === "state" && { authSchemeRef: newId("authScheme"), request: { inputs: [{ location: "header", name: "X-Test", computed }] } }) },
          { $schema: schemaUrl("core/interaction.json"), id: interaction, interfaceRef: ifc, name: "x", description: "d", protocol: "rest", safety: "safe",
            representation: { method: "GET", path: "/x", parameters: [{ name: "q", in: "query", shape: { kind: "string" } }] },
            observations: [{ id: newId("observation"), stateRef: state, disposition: "allowed",
              inputs: location === "observation" ? [{ parameter: "q", computed }] : [] }] },
          ...(inWorkflow ? [{ $schema: schemaUrl("workflows/workflow.json"), id: newId("workflow"), applicationRef: app, name: "w", provenance: prov,
            steps: [{ stepId: "one", ...(location === "computation" ? { computed } : { interactionRef: interaction, bindings: [{ target: "q", computed }] }) }] }] : []),
        ];
      });
      const found = lintGraph(g);
      expect(found.some((f) => f.rule === "WASMS-L001" && f.path?.includes("computed/args/input"))).toBe(true);
      // A malformed argument must not hide independent diagnostics.
      expect(found.some((f) => f.rule === (location === "computation" || location === "binding" ? "WASMS-L016" : location === "state" ? "WASMS-L002" : "WASMS-L009"))).toBe(true);
    },
  );
});
