import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ANALYSIS_RULES, analyzeGraph, applySuppressions, parseSuppressions, type AnalysisResult } from "./analysis.js";
import { toExchange } from "./evidence.js";
import { Graph } from "./graph.js";
import { loadEvidence, loadFolder } from "./node.js";
import type { AuthScheme, Exchange, HarEntry, WasmsDocument } from "./types.js";

const dir = fileURLToPath(new URL("../../../examples/simple-spa/", import.meta.url));
const { graph: base } = await loadFolder(dir);
const evidence = await loadEvidence(dir);

const LOGIN = "int_01M8QEDC0S000000000000000S";
const PROFILE = "int_01M8QEDC0T000000000000000T";
const UPDATE_PROFILE = "int_01M8QEDC0V000000000000000V";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";
const CREATE_ORDER = "int_01M8QEDC0X000000000000000X";
const DELETE_USER = "int_01M8QEDC0Y000000000000000Y";
const ADMIN = "st_01M8QEDC0E000000000000000E";
const CUSTOMER_ROLE = "rol_01M8QEDC060000000000000006";
const ADMIN_ROLE = "rol_01M8QEDC070000000000000007";
const BEARER = "auth_01M8QEDC050000000000000005";
const IDOR_FINDING = "fnd_01M8QEDC1P000000000000001P";
const PROFILE_SHAPE = "shp_01M8QEDC0R000000000000000R";
const TOKEN_SHAPE = "shp_01M8QEDC0M000000000000000M";
const ORDER_SHAPE = "shp_01M8QEDC0Q000000000000000Q";
const WAF = "ctl_01M8QEDC130000000000000013";
const PRINCIPAL_A = "prn_01M8QEDC080000000000000008";
const NOW = Date.parse("2026-12-19T00:00:00Z");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

/** A copy of the example with some documents changed; the example itself is never touched. */
function variant(change: (docs: Map<string, Doc>) => void): Graph {
  const docs = new Map<string, Doc>([...base.documents].map(([id, e]) => [id, structuredClone(e.doc)]));
  change(docs);
  return new Graph([...docs.values()] as WasmsDocument[]);
}
const obs = (docs: Map<string, Doc>, interaction: string, index: number) => docs.get(interaction).observations[index];
const run = (graph: Graph, rule: string, options = {}) => analyzeGraph(graph, { rules: [rule], now: NOW, ...options });
const ids = (results: AnalysisResult[]) => results.map((r) => r.id);
/** Another valid id of the same type: the last three characters of a real one replaced. */
const twin = (id: string) => `${id.slice(0, -3)}ZZZ`;

describe("analyzeGraph on the unchanged example", () => {
  it("reports only the two state-changing Interactions that lack a negative test", () => {
    const results = analyzeGraph(base, { exchanges: evidence, now: NOW });
    expect(results.map((r) => `${r.rule} ${r.id}`).sort()).toEqual([`WASMS-A006 ${CREATE_ORDER}`, `WASMS-A006 ${UPDATE_PROFILE}`].sort());
  });

  it("gives every result a stable key and a known rule", () => {
    const first = analyzeGraph(base, { now: NOW });
    expect(analyzeGraph(base, { now: NOW }).map((r) => r.key)).toEqual(first.map((r) => r.key));
    for (const r of first) expect(r.key.startsWith(`${r.rule}:${r.id}`)).toBe(true);
  });
});

describe("analysis rules", () => {
  it("A001: evidence that contradicts the disposition, judged by the Observation's own signature first", async () => {
    // The example's denied order is a 404 by its own signature: not a contradiction.
    expect(run(base, "WASMS-A001", { exchanges: evidence })).toEqual([]);
    const entry: HarEntry = {
      startedDateTime: "2026-12-01T00:00:00Z",
      request: { method: "GET", url: "https://api.acme-store.test/me", headers: [] },
      response: { status: 403, headers: [], content: { text: "forbidden" } },
    };
    const exchange = (await toExchange(entry)) as Exchange;
    const graph = variant((docs) => obs(docs, PROFILE, 0).evidence = [{ ref: exchange.hash }]);
    const results = run(graph, "WASMS-A001", { exchanges: new Map([[exchange.hash, exchange]]) });
    expect(results).toHaveLength(1);
    expect(results[0]!.message).toMatch(/matches the Interface's denied signature/);
    // Without exchanges the rule cannot run.
    expect(run(graph, "WASMS-A001")).toEqual([]);
  });

  it("A001: an Anonymous Observation is judged by the Interface's Auth Scheme", async () => {
    const entry: HarEntry = {
      startedDateTime: "2026-12-01T00:00:00Z",
      request: { method: "GET", url: "https://api.acme-store.test/me", headers: [] },
      response: { status: 401, headers: [], content: { text: "" } },
    };
    const exchange = (await toExchange(entry)) as Exchange;
    const graph = variant((docs) => {
      const anonymous = obs(docs, PROFILE, 1);
      anonymous.disposition = "denied";
      delete anonymous.response.signature;
      anonymous.evidence = [{ ref: exchange.hash }];
    });
    const results = run(graph, "WASMS-A001", { exchanges: new Map([[exchange.hash, exchange]]) });
    expect(results.map((r) => r.message)).toEqual([expect.stringMatching(/unauthenticated signature/)]);
  });

  it("A002: the same request and State recorded with different dispositions, but not a transient one", () => {
    const conflict = variant((docs) => docs.get(GET_ORDER).observations.push({ ...structuredClone(obs(docs, GET_ORDER, 0)), id: twin("obs_01M8QEDC1B000000000000001B"), disposition: "denied" }));
    expect(run(conflict, "WASMS-A002")).toEqual([expect.objectContaining({ related: [expect.any(String)] })]);
    const limited = variant((docs) => docs.get(GET_ORDER).observations.push({ ...structuredClone(obs(docs, GET_ORDER, 0)), id: twin("obs_01M8QEDC1B000000000000001B"), disposition: "rate-limited" }));
    expect(run(limited, "WASMS-A002")).toEqual([]);
  });

  it("A003: allowed with fewer Roles where a State with more is denied; a State with no Roles is left out", () => {
    const inverted = variant((docs) => {
      docs.get(ADMIN).roleRefs = [CUSTOMER_ROLE, ADMIN_ROLE];
      obs(docs, DELETE_USER, 0).disposition = "allowed"; // Customer A
      obs(docs, DELETE_USER, 1).disposition = "denied"; // Admin
    });
    const results = run(inverted, "WASMS-A003");
    expect(results).toHaveLength(1);
    expect(results[0]!.fixes?.[0]).toMatchObject({ action: "raise-finding", kind: "vulnerability" });
    expect(run(variant((docs) => (docs.get(ADMIN).roleRefs = [CUSTOMER_ROLE, ADMIN_ROLE])), "WASMS-A003")).toEqual([]);
  });

  it("A004: another user's data allowed with no Finding, resolved by an IDOR Finding", () => {
    expect(run(base, "WASMS-A004")).toEqual([]);
    // Customer A asking for Customer B's order, allowed.
    const leak = (docs: Map<string, Doc>) => (obs(docs, GET_ORDER, 1).disposition = "allowed");
    expect(run(variant(leak), "WASMS-A004")).toEqual([]); // the example's IDOR Finding covers the Interaction
    const results = run(
      variant((docs) => {
        leak(docs);
        docs.delete(IDOR_FINDING);
      }),
      "WASMS-A004",
    );
    expect(ids(results)).toEqual([obs(new Map([[GET_ORDER, base.get(GET_ORDER)]]), GET_ORDER, 1).id]);
    expect(results[0]!.fixes?.map((f) => f.label)).toEqual(["Raise IDOR Finding", "Record expected access"]);
  });

  it("A005: an administrative path allowed for a State without a privileged Role", () => {
    expect(run(base, "WASMS-A005")).toEqual([]);
    const open = variant((docs) => (obs(docs, DELETE_USER, 0).disposition = "allowed"));
    expect(ids(run(open, "WASMS-A005"))).toEqual([DELETE_USER]);
    // A State that does not resolve is not judged, and does not stop the other rules.
    const dangling = variant((docs) => Object.assign(obs(docs, DELETE_USER, 0), { disposition: "allowed", stateRef: twin(ADMIN) }));
    expect(run(dangling, "WASMS-A005")).toEqual([]);
    expect(() => analyzeGraph(dangling, { now: NOW })).not.toThrow();
  });

  it("A006: skips sign-in and sign-out, and is satisfied by a denied Observation", () => {
    expect(ids(run(base, "WASMS-A006")).sort()).toEqual([CREATE_ORDER, UPDATE_PROFILE].sort());
    const tested = variant((docs) => docs.get(CREATE_ORDER).observations.push({ ...structuredClone(obs(docs, CREATE_ORDER, 0)), id: twin("obs_01M8QEDC1G000000000000001G"), disposition: "unauthenticated" }));
    expect(ids(run(tested, "WASMS-A006"))).toEqual([UPDATE_PROFILE]);
  });

  it("A007: a secret Shape in a low-privilege response, but not in the login response", () => {
    expect(run(base, "WASMS-A007")).toEqual([]);
    const leaky = variant((docs) => docs.get(PROFILE_SHAPE).properties.push({ key: "token", shapeRef: TOKEN_SHAPE }));
    // Both profile Interactions return the Profile, so both leak it.
    expect(ids(run(leaky, "WASMS-A007")).map((id) => base.observation(id)?.interaction.id)).toEqual([PROFILE, UPDATE_PROFILE]);
  });

  it("A008: a Variable no input uses", () => {
    const unused = variant((docs) => (obs(docs, PROFILE, 0).variables = [{ name: "spare", literal: 1 }]));
    expect(run(unused, "WASMS-A008")).toEqual([expect.objectContaining({ id: PROFILE, path: "/observations/0/variables" })]);
    const used = variant((docs) => {
      obs(docs, PROFILE, 0).variables = [{ name: "spare", literal: 1 }];
      obs(docs, PROFILE, 0).inputs = [{ location: "header", name: "X-Spare", expression: "$vars.spare" }];
    });
    expect(run(used, "WASMS-A008")).toEqual([]);
  });

  it("A009: fuzzing a doNotFuzz Interaction, and fuzzing a state-changing one with no teardown", () => {
    const fuzzed = variant((docs) => {
      docs.get(UPDATE_PROFILE).doNotFuzz = true;
      obs(docs, UPDATE_PROFILE, 0).inputs.push({ location: "body", name: "displayName", fuzz: { payloadSet: "xss" } });
    });
    expect(run(fuzzed, "WASMS-A009").map((r) => r.message)).toEqual([expect.stringMatching(/marked doNotFuzz/), expect.stringMatching(/no Workflow that uses it has a teardown/)]);
  });

  it("A011: a session identifier a State never sends; cookies are left to the cookie jar", () => {
    expect(run(base, "WASMS-A011")).toEqual([]);
    const missing = variant((docs) => (docs.get(BEARER).sessionIdentifiers = [{ location: "header", name: "X-Session" }]));
    expect(run(missing, "WASMS-A011")).toHaveLength(3);
    const cookie = variant((docs) => (docs.get(BEARER).sessionIdentifiers = [{ location: "cookie", name: "sid" }]));
    expect(run(cookie, "WASMS-A011")).toEqual([]);
  });

  it("A011: a companion token an Observation sends through a declared parameter", () => {
    const token = { name: "csrf", purpose: "csrf", issuedIn: { location: "body", name: "csrf" }, sendAs: { location: "header", name: "X-XSRF-TOKEN" } };
    const unsent = variant((docs) => (docs.get(BEARER).companionTokens = [token]));
    expect(run(unsent, "WASMS-A011")).toHaveLength(2); // Customer B has only safe observations.
    const sent = variant((docs) => {
      docs.get(BEARER).companionTokens = [token];
      const update = docs.get(UPDATE_PROFILE);
      update.representation.parameters = [...(update.representation.parameters ?? []), { name: "X-XSRF-TOKEN", in: "header" }];
      // The Input names the parameter and inherits its header location.
      obs(docs, UPDATE_PROFILE, 0).inputs = [...(obs(docs, UPDATE_PROFILE, 0).inputs ?? []), { parameter: "X-XSRF-TOKEN", expression: "$session.csrf" }];
    });
    expect(run(sent, "WASMS-A011")).toHaveLength(1);
  });

  it.each([undefined, "state-changing", "all"])("A011: companion-token applicability %s follows recorded safety", (appliesTo) => {
    const token = { name: "csrf", purpose: "csrf", issuedIn: { location: "body", name: "csrf" }, sendAs: { location: "header", name: "X-CSRF" }, ...(appliesTo && { appliesTo }) };
    const fixture = (safety: string | undefined, observed = true, sentOnRead = false) => variant((docs) => {
      docs.get(BEARER).companionTokens = [token];
      for (const doc of docs.values()) {
        if (!doc.id.startsWith("int_")) continue;
        doc.observations = [];
      }
      const read = docs.get(PROFILE);
      read.observations = [{ id: "read", stateRef: ADMIN, disposition: "allowed", inputs: sentOnRead ? [{ location: "header", name: "X-CSRF", expression: "$session.csrf" }] : [] }];
      if (observed) {
        const operation = docs.get(UPDATE_PROFILE);
        // Even a GET must follow its recorded safety, rather than a method heuristic.
        operation.representation.method = "GET";
        operation.safety = safety;
        operation.observations = [{ id: "operation", stateRef: ADMIN, disposition: "allowed" }];
      } else read.observations = [];
    });
    const adminGap = (graph: Graph) => run(graph, "WASMS-A011").filter((r) => r.id === ADMIN);
    expect(adminGap(fixture("safe"))).toHaveLength(appliesTo === "all" ? 1 : 0);
    for (const safety of ["state-changing", "destructive", undefined]) expect(adminGap(fixture(safety))).toHaveLength(1);
    expect(adminGap(fixture("safe", false))).toHaveLength(1); // No observations prove nothing.
    expect(adminGap(fixture("state-changing", true, true))).toHaveLength(appliesTo === "all" ? 0 : 1);
  });

  it("A012: a literal path a parameterised one matches, and Shapes with the same structure", () => {
    const overlap = variant((docs) => {
      const latest = structuredClone(docs.get(GET_ORDER));
      latest.id = twin(GET_ORDER);
      latest.name = "Latest order";
      latest.representation = { method: "GET", path: "/orders/latest" };
      latest.observations = [];
      docs.set(latest.id, latest);
      docs.set(twin(ORDER_SHAPE), { ...structuredClone(docs.get(ORDER_SHAPE)), id: twin(ORDER_SHAPE), name: "Order copy" });
    });
    const results = run(overlap, "WASMS-A012");
    expect(results.map((r) => r.related)).toEqual([[GET_ORDER], [twin(ORDER_SHAPE)]]);

    // A discriminator tells two Interactions apart whose paths overlap.
    const told = (literal: string | undefined, template: string | undefined) =>
      run(
        variant((docs) => {
          const by = (value?: string) => (value ? { discriminator: { in: "query", nameOrPath: "action", value } } : {});
          const latest = { ...structuredClone(docs.get(GET_ORDER)), id: twin(GET_ORDER), name: "Latest order", observations: [] };
          latest.representation = { method: "GET", path: "/orders/latest", ...by(literal) };
          docs.set(latest.id, latest);
          Object.assign(docs.get(GET_ORDER).representation, by(template));
        }),
        "WASMS-A012",
      ).length;
    expect([told("a", "a"), told("a", "b"), told(undefined, "a"), told("a", undefined)]).toEqual([1, 0, 0, 0]);
  });

  it("A013: evidence older than the limit, by exchange time", () => {
    expect(run(base, "WASMS-A013", { exchanges: evidence, now: Date.parse("2030-01-01") }).length).toBeGreaterThan(0);
    expect(run(base, "WASMS-A013", { exchanges: evidence, now: Date.parse("2030-01-01"), staleAfterDays: 100_000 })).toEqual([]);
    // Without exchanges the rule cannot run.
    expect(run(base, "WASMS-A013", { now: Date.parse("2030-01-01") })).toEqual([]);
  });

  it("A014: an identifier only ever sent, and an owned Entity no Interaction uses", () => {
    const orphan = variant((docs) => {
      docs.set(twin("shp_01M8QEDC0N000000000000000N"), { ...structuredClone(docs.get("shp_01M8QEDC0N000000000000000N")), id: twin("shp_01M8QEDC0N000000000000000N"), name: "Coupon id" });
      docs.get(CREATE_ORDER).representation.parameters = [...(docs.get(CREATE_ORDER).representation.parameters ?? []), { name: "coupon", in: "query", shapeRef: twin("shp_01M8QEDC0N000000000000000N") }];
      docs.set(twin("ent_01M8QEDC0H000000000000000H"), { ...structuredClone(docs.get("ent_01M8QEDC0H000000000000000H")), id: twin("ent_01M8QEDC0H000000000000000H"), name: "Coupon" });
      docs.get(PRINCIPAL_A).owns.push({ entityRef: twin("ent_01M8QEDC0H000000000000000H") });
    });
    expect(ids(run(orphan, "WASMS-A014"))).toEqual([twin("shp_01M8QEDC0N000000000000000N"), twin("ent_01M8QEDC0H000000000000000H")]);
  });

  it("A015: a Control whose selector matches nothing, and an Auth Scheme no State uses", () => {
    const dead = variant((docs) => {
      docs.get(WAF).appliesTo = { pathPattern: "^/nothing-here" };
      docs.set(twin(BEARER), { ...structuredClone(docs.get(BEARER)), id: twin(BEARER), name: "Spare scheme" });
    });
    expect(ids(run(dead, "WASMS-A015"))).toEqual([WAF, twin(BEARER)]);
  });

  it("A016: state-changing requests on a cookie session without an anti-CSRF token", () => {
    const cookie = variant((docs) => (docs.get(BEARER).type = "session-cookie"));
    expect(ids(run(cookie, "WASMS-A016")).sort()).toEqual([CREATE_ORDER, DELETE_USER, UPDATE_PROFILE].sort());
    const protectedSession = variant((docs) => {
      docs.get(BEARER).type = "session-cookie";
      docs.get(BEARER).companionTokens = [{ name: "csrf", purpose: "csrf", issuedIn: { location: "cookie", name: "XSRF-TOKEN" }, sendAs: { location: "header", name: "X-XSRF-TOKEN" } }];
    });
    expect(run(protectedSession, "WASMS-A016")).toEqual([]);
    // A nonce is not an anti-CSRF token.
    const nonceOnly = variant((docs) => {
      docs.get(BEARER).type = "session-cookie";
      docs.get(BEARER).companionTokens = [{ name: "nonce", purpose: "nonce", issuedIn: { location: "body", name: "nonce" }, sendAs: { location: "body", name: "nonce" } }];
    });
    expect(run(nonceOnly, "WASMS-A016")).toHaveLength(3);
  });

  it("A016: takes the recorded CSRF defences into account", () => {
    const withCsrf = (csrf: AuthScheme["csrf"], tokens?: AuthScheme["companionTokens"]) =>
      run(variant((docs) => Object.assign(docs.get(BEARER), { type: "session-cookie", csrf, ...(tokens ? { companionTokens: tokens } : {}) })), "WASMS-A016");
    const token: AuthScheme["companionTokens"] = [{ name: "t", purpose: "csrf", issuedIn: { location: "body", regex: "x" }, sendAs: { location: "body", name: "t" }, alsoAcceptedAs: [{ location: "header", name: "X-T" }], boundTo: "session" }];
    expect(withCsrf({ defenses: ["origin-check"] })).toEqual([]);
    expect(withCsrf({ defenses: ["same-site-cookie"] })).toHaveLength(3);
    expect(withCsrf({ defenses: ["none"] }, token)[0]!.message).toContain("no defence");
    // A token that anyone can bring along prevents nothing, unless only a header takes it.
    const loose = [{ ...token[0]!, boundTo: "none" as const }];
    expect(withCsrf(undefined, loose)).toHaveLength(3);
    expect(withCsrf({ defenses: ["synchronizer-token"] }, loose)[0]!.message).toContain("issued to someone else");
    expect(withCsrf({ defenses: ["synchronizer-token", "origin-check"] }, loose)).toEqual([]);
    expect(withCsrf(undefined, [{ ...loose[0]!, sendAs: { location: "header", name: "X-T" } }])).toEqual([]);
    expect(withCsrf(undefined, [...loose, ...token])).toEqual([]);
    const exempt = withCsrf({ defenses: ["synchronizer-token"], rejection: { signature: [{ condition: "$statusCode == 422" }], endsSession: true }, exemptInteractionRefs: [CREATE_ORDER] }, token);
    expect(ids(exempt)).toEqual([CREATE_ORDER]);
    expect(exempt[0]!.message).toContain("accepts it without");
  });
});

describe("suppressions", () => {
  it("accept results by key and keep the rest active", () => {
    const results = analyzeGraph(base, { now: NOW });
    const { active, suppressed } = applySuppressions(results, [{ key: results[0]!.key, rule: results[0]!.rule, reason: "Tested by hand" }]);
    expect(suppressed).toEqual([expect.objectContaining({ key: results[0]!.key, suppression: expect.objectContaining({ reason: "Tested by hand" }) })]);
    expect(active).toHaveLength(results.length - 1);
  });

  it("reads a suppressions file, skipping malformed entries", () => {
    expect(parseSuppressions({ suppressions: [{ key: "k", rule: "WASMS-A006" }, { rule: "x" }, null] })).toEqual([{ key: "k", rule: "WASMS-A006" }]);
    expect(parseSuppressions(undefined)).toEqual([]);
  });
});

describe("docs/analysis-rules.md", () => {
  it("documents exactly the implemented rules, with their confidence", async () => {
    const doc = await readFile(fileURLToPath(new URL("../../../docs/analysis-rules.md", import.meta.url)), "utf8");
    const rows = [...doc.matchAll(/^\| (WASMS-A\d{3}) \| ([^|]+) \| (high|medium|low) \|/gm)].map((m) => [m[1], m[2]!.trim(), m[3]]);
    expect(rows).toEqual(Object.entries(ANALYSIS_RULES).map(([id, r]) => [id, r.title, r.confidence]));
  });
});
