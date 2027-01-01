// Analysis rules (docs/analysis-rules.md): heuristic checks for likely problems in the
// model or in the target. Unlike lint rules they can be wrong, so each result has a
// confidence and a stable key that a suppression can name.
import { accessMismatches } from "./access.js";
import { effectiveMethod, type Graph } from "./graph.js";
import { idTime } from "./ids.js";
import { declaredParameters, isOutbound } from "./protocols.js";
import { canonicalJson } from "./signature.js";
import { judgeEvidence } from "./verify.js";
import type {
  AuthScheme,
  Disposition,
  Exchange,
  GraphqlRepresentation,
  Input,
  Interaction,
  Interface,
  Observation,
  Shape,
  ShapeRefOrInline,
  State,
  Workflow,
} from "./types.js";

export type AnalysisConfidence = "high" | "medium" | "low";

/** A change that resolves a result, for tools that can make it (the explorer's quick fixes). */
export type AnalysisFix =
  | { action: "raise-finding"; label: string; kind: "vulnerability" | "behavior"; code?: string; targetRefs: string[] }
  | { action: "add-observation"; label: string; interactionRef: string; disposition?: Disposition };

export interface AnalysisResult {
  rule: string;
  confidence: AnalysisConfidence;
  message: string;
  /** The document or Observation the result is about. */
  id: string;
  /** JSON Pointer inside that document. */
  path?: string;
  /** Other objects involved (the second Observation of a conflict, the overlapping Interaction…). */
  related?: string[];
  suggestion?: string;
  fixes?: AnalysisFix[];
  /** Stable across runs while the model does not change: what a suppression names. */
  key: string;
}

export interface AnalysisOptions {
  /** Stored exchanges by hash. A001 runs only on exchanges given here; A013 reads their times. */
  exchanges?: ReadonlyMap<string, Exchange>;
  /** Evidence older than this many days is stale (A013). Default 90. */
  staleAfterDays?: number;
  /** The current time in milliseconds, for tests. */
  now?: number;
  /** Only these rules (ids such as "WASMS-A001"). */
  rules?: Iterable<string>;
}

export const ANALYSIS_RULES: Record<string, { title: string; confidence: AnalysisConfidence; evidence?: boolean }> = {
  "WASMS-A001": { title: "Evidence contradicts the recorded disposition", confidence: "high", evidence: true },
  "WASMS-A002": { title: "Observations of the same request disagree", confidence: "medium" },
  "WASMS-A003": { title: "Privilege inversion", confidence: "medium" },
  "WASMS-A004": { title: "Access to another user's data with no Finding", confidence: "medium" },
  "WASMS-A005": { title: "Privileged-looking endpoint open to low privilege", confidence: "low" },
  "WASMS-A006": { title: "State-changing Interaction without a negative test", confidence: "medium" },
  "WASMS-A007": { title: "Secret in a response to a low-privilege State", confidence: "medium" },
  "WASMS-A008": { title: "Unused Observation output or Variable", confidence: "low" },
  "WASMS-A009": { title: "Unsafe fuzzing", confidence: "high" },
  "WASMS-A011": { title: "Session gap", confidence: "medium" },
  "WASMS-A012": { title: "Overlapping path or duplicate Shape", confidence: "low" },
  "WASMS-A013": { title: "Stale evidence", confidence: "low", evidence: true },
  "WASMS-A014": { title: "Orphan data flow", confidence: "low" },
  "WASMS-A015": { title: "Dead Control or Auth Scheme", confidence: "medium" },
  "WASMS-A016": { title: "Possible CSRF gap", confidence: "low" },
  "WASMS-A017": { title: "Access that the model says is not intended", confidence: "high" },
  "WASMS-A018": { title: "Intended access was denied", confidence: "low" },
};

/** Standard flows whose Interactions are open or special by design (login, sign-up, logout…). */
const AUTH_FLOWS = new Set(["authentication", "registration", "password-reset", "mfa-enrollment", "mfa-challenge", "logout", "token-refresh", "oauth2-authorization-code", "oauth2-client-credentials"]);
/** Dispositions that depend on timing or load rather than on who asks. */
const TRANSIENT = new Set<Disposition>(["rate-limited", "error", "blocked", "other"]);
const PRIVILEGED_WORD = /(^|[^a-z])(admin|administrator|administration|internal|manage|management|staff|superuser|super-user|root|sysadmin|backoffice|back-office|ops|operator|moderator|support)([^a-z]|$)/i;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const DAY = 24 * 60 * 60 * 1000;

const pathOf = (interaction: Interaction) => (interaction.representation as { path?: string }).path;

/** True when the Interaction changes server state: by its safety level, or by method or operation when none is given. */
export function isStateChanging(interaction: Interaction): boolean {
  if (interaction.safety) return interaction.safety !== "safe";
  if (interaction.protocol === "graphql") return (interaction.representation as GraphqlRepresentation).operationType === "mutation";
  const method = effectiveMethod(interaction);
  return !!method && !SAFE_METHODS.has(method.toUpperCase());
}

/** The declared parameters of an Interaction, whatever its protocol. */
const parametersOf = (interaction: Interaction) => declaredParameters<{ name: string; hints?: { doNotFuzz?: boolean } } & ShapeRefOrInline>(interaction);

/** Where an Interaction's declared parameter goes, for Inputs that name it and inherit its location. */
function locationOf(interaction: Interaction, parameter: string | undefined): string | undefined {
  if (!parameter) return undefined;
  const param = parametersOf(interaction).find((p) => p.name === parameter) as { in?: string } | undefined;
  if (param?.in) return param.in;
  if (interaction.protocol === "graphql") return "body";
  if (interaction.protocol === "soap") return "soap-body";
  return undefined;
}

const LOCATIONS: Record<string, string[]> = { body: ["body", "soap-body", "soap-header", "message"], header: ["header"], query: ["query"] };

/**
 * Whether an input sends a session value. A body location covers SOAP headers and bodies,
 * and the input's name may be a path whose last step is the value's name.
 */
function sendsAs(input: { location?: string | undefined; name: string }, location: string, name: string): boolean {
  const have = input.name.toLowerCase();
  const want = name.toLowerCase();
  return (LOCATIONS[location] ?? [location]).includes(input.location ?? "") && (have === want || (have.endsWith(want) && /[/.#]$/.test(have.slice(0, -want.length))));
}

/** Every Shape reachable from a reference or inline Shape, standalone ones followed by id. */
export function shapesWithin(graph: Graph, start: ShapeRefOrInline | Shape | undefined, seen = new Set<string>()): Shape[] {
  if (!start) return [];
  const out: Shape[] = [];
  const visit = (node: ShapeRefOrInline | Shape | undefined) => {
    if (!node) return;
    const ref = (node as ShapeRefOrInline).shapeRef;
    let shape: Shape | undefined;
    if (ref) {
      if (seen.has(ref)) return;
      seen.add(ref);
      shape = graph.get(ref) as Shape | undefined;
    } else shape = "kind" in node ? (node as Shape) : (node as ShapeRefOrInline).shape;
    if (!shape) return;
    out.push(shape);
    for (const child of [...(shape.properties ?? []), ...(shape.fields ?? []), ...(shape.parts ?? []), ...(shape.attributes ?? []), ...(shape.children ?? []), ...(shape.claims ?? [])]) visit(child);
    visit(shape.items);
    visit(shape.textContent);
  };
  visit(start);
  return out;
}

/** Interactions that Workflows with an authentication-type standard flow use. */
function authFlowInteractions(graph: Graph): Set<string> {
  const out = new Set<string>();
  for (const w of graph.workflows) {
    if (!w.standardFlow || !AUTH_FLOWS.has(w.standardFlow)) continue;
    for (const step of [...w.steps, ...(w.teardown ?? [])]) if (step.interactionRef) out.add(step.interactionRef);
  }
  return out;
}

/** Workflows that use an Interaction in a step or teardown. */
function workflowsUsing(graph: Graph, interactionId: string): Workflow[] {
  return graph.workflows.filter((w) => [...w.steps, ...(w.teardown ?? [])].some((s) => s.interactionRef === interactionId));
}

/** A State with no Roles, or none whose name or entitlements look privileged. An unresolved State is not judged. */
function lowPrivilege(graph: Graph, state: State | undefined): boolean {
  if (!state) return false;
  return (state.roleRefs ?? []).every((ref) => {
    const role = graph.get(ref) as { name?: string; slug?: string; entitlements?: string[] } | undefined;
    return !role || ![role.name, role.slug, ...(role.entitlements ?? [])].some((text) => !!text && PRIVILEGED_WORD.test(text));
  });
}

const sortedKey = (values: string[] | undefined) => [...(values ?? [])].sort().join(",");

/** Inputs compared for equivalence: their value sources and targets, without descriptions. */
function inputsKey(inputs: Input[] | undefined): string {
  const stripped = (inputs ?? []).map(({ description: _d, ...rest }) => rest);
  return canonicalJson(stripped.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))));
}

/** Texts inside a value, for finding `$vars.x` and `$steps.y.outputs.z` mentions. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** Matches the paths a template such as /orders/{id} stands for. */
function templateRegex(template: string): RegExp {
  const parts = template.split(/(\{[^}]+\})/).map((p) => (p.startsWith("{") ? "[^/]+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp(`^${parts.join("")}$`);
}

/** Why a session cookie leaves an Interaction open to forged requests, as far as the model says. */
function csrfGap(scheme: AuthScheme, interactionId: string): string | undefined {
  const { defenses, exemptInteractionRefs } = scheme.csrf ?? {};
  if (defenses?.includes("none")) return "a cookie session with no defence against forged requests.";
  if (exemptInteractionRefs?.includes(interactionId)) return "which accepts it without the defence against forged requests.";
  const tokens = (scheme.companionTokens ?? []).filter((t) => !t.purpose || t.purpose === "csrf");
  // An attacker can send a token of their own when it is bound to nothing. In a header, another site cannot send any.
  const open = tokens.length > 0 && tokens.every((t) => t.boundTo === "none" && [t.sendAs, ...(t.alsoAcceptedAs ?? [])].some((p) => p.location !== "header"));
  const byToken = ["synchronizer-token", "double-submit-cookie"];
  if (defenses?.some((d) => d !== "same-site-cookie" && !(open && byToken.includes(d))) || (tokens.length && !open)) return undefined;
  if (open) return "a cookie session whose anti-CSRF token is accepted when it was issued to someone else.";
  if (defenses) return "a cookie session that only the SameSite attribute protects against forged requests.";
  return "a cookie session with no anti-CSRF companion token.";
}

export function analyzeGraph(graph: Graph, options: AnalysisOptions = {}): AnalysisResult[] {
  const only = options.rules ? new Set(options.rules) : undefined;
  const on = (rule: string) => !only || only.has(rule);
  const out: AnalysisResult[] = [];
  const report = (rule: string, id: string, message: string, extra: Partial<Omit<AnalysisResult, "rule" | "id" | "message" | "key">> & { detail?: string } = {}) => {
    const { detail, ...rest } = extra;
    out.push({ rule, confidence: ANALYSIS_RULES[rule]!.confidence, message, id, ...rest, key: `${rule}:${id}${detail ? `:${detail}` : ""}` });
  };
  const nameOf = (id: string) => (graph.get(id) as { name?: string } | undefined)?.name ?? graph.observation(id)?.observation.name ?? id;
  const authFlows = authFlowInteractions(graph);
  const findingTargets = new Set(graph.findings.flatMap((f) => f.targetRefs ?? []));
  const findingsAbout = (ids: string[], codes: string[]) => graph.findings.some((f) => (f.targetRefs ?? []).some((t) => ids.includes(t)) && (!codes.length || (!!f.code && codes.includes(f.code))));

  for (const interaction of graph.interactions) {
    const iface = graph.interfaceOf(interaction);
    const observations = interaction.observations ?? [];
    // Rules about what a tool sends do not apply to a request that the Application sends.
    const changing = !isOutbound(interaction) && isStateChanging(interaction);
    const inAuthFlow = authFlows.has(interaction.id);

    // A001: the linked exchange contradicts the recorded disposition.
    if (on("WASMS-A001") && options.exchanges) {
      for (const o of observations) {
        if (!o.disposition) continue;
        for (const link of o.evidence ?? []) {
          const exchange = options.exchanges.get(link.ref);
          if (!exchange?.entry.response) continue;
          const { reasons } = judgeEvidence(graph, interaction, o, exchange);
          if (reasons.length) {
            report("WASMS-A001", o.id, `${nameOf(o.id)} is recorded as ${o.disposition}, but exchange ${link.ref.slice(7, 19)}… says otherwise: ${reasons.join("; ")}.`, {
              detail: link.ref,
              suggestion: "Check the exchange, then correct the disposition or the signature.",
            });
          }
        }
      }
    }

    // A002: the same request under the same State and Contexts gave different answers.
    if (on("WASMS-A002")) {
      const groups = new Map<string, Observation[]>();
      for (const o of observations) {
        if (!o.disposition || TRANSIENT.has(o.disposition)) continue;
        const key = `${o.stateRef}|${sortedKey(o.contextRefs)}|${inputsKey(o.inputs)}`;
        (groups.get(key) ?? groups.set(key, []).get(key)!).push(o);
      }
      for (const group of groups.values()) {
        const dispositions = [...new Set(group.map((o) => o.disposition))];
        if (dispositions.length < 2) continue;
        const ids = group.map((o) => o.id).sort();
        report("WASMS-A002", ids[0]!, `${group.length} Observations of ${interaction.name} as ${nameOf(group[0]!.stateRef)} with the same inputs record ${dispositions.join(" and ")}.`, {
          related: ids.slice(1),
          detail: ids.join(","),
          suggestion: "Inputs or Contexts probably differ in a way the model does not record; add them, or correct one disposition.",
        });
      }
    }

    // A003: a State with fewer Roles gets in where one with more is denied.
    if (on("WASMS-A003") && !inAuthFlow) {
      for (const small of observations) {
        if (small.disposition !== "allowed") continue;
        const smallRoles = (graph.get(small.stateRef) as State | undefined)?.roleRefs ?? [];
        if (!smallRoles.length) continue;
        for (const large of observations) {
          if (large.disposition !== "denied" || sortedKey(large.contextRefs) !== sortedKey(small.contextRefs)) continue;
          const largeRoles = (graph.get(large.stateRef) as State | undefined)?.roleRefs ?? [];
          if (largeRoles.length <= smallRoles.length || !smallRoles.every((r) => largeRoles.includes(r))) continue;
          report("WASMS-A003", small.id, `${nameOf(small.stateRef)} is allowed ${interaction.name}, but ${nameOf(large.stateRef)}, which has all its Roles and more, is denied.`, {
            related: [large.id],
            detail: large.id,
            suggestion: "Either the lower-privileged access is a vulnerability, or the denial is wrong (for example a missing input or Context).",
            fixes: [{ action: "raise-finding", label: "Raise Finding", kind: "vulnerability", code: "bfla", targetRefs: [interaction.id, small.id] }],
          });
        }
      }
    }

    // A004: an allowed request for another user's object, with no Finding saying whether that is right.
    if (on("WASMS-A004")) {
      for (const o of observations) {
        if (o.disposition !== "allowed" || !(o.inputs ?? []).some((i) => i.roleRelative?.ownership === "other")) continue;
        if (findingTargets.has(o.id) || findingsAbout([interaction.id], ["idor", "bopla"])) continue;
        const targets = [interaction.id, o.id];
        report("WASMS-A004", o.id, `${nameOf(o.stateRef)} reached another user's data through ${interaction.name}, and no Finding records whether that is expected.`, {
          suggestion: "Raise an IDOR Finding, or record the access as expected behaviour.",
          fixes: [
            { action: "raise-finding", label: "Raise IDOR Finding", kind: "vulnerability", code: "idor", targetRefs: targets },
            { action: "raise-finding", label: "Record expected access", kind: "behavior", code: "idor", targetRefs: targets },
          ],
        });
      }
    }

    // A017 and A018: what was observed against what the Interaction says is intended.
    if (on("WASMS-A017") || on("WASMS-A018")) {
      for (const m of accessMismatches(graph, interaction)) {
        const o = m.observation;
        const index = observations.indexOf(o);
        const who = nameOf(m.stateRef);
        const basis = m.intended.basis === "stated" ? "is stated" : "is assumed";
        if (m.kind === "not-granted") {
          if (on("WASMS-A018")) {
            report("WASMS-A018", o.id, `${who} was denied ${interaction.name}, which ${basis} to be allowed for it.`, {
              path: `/observations/${index}`,
              suggestion: "Check the inputs and the session of the Observation, or correct intendedAccess.",
            });
          }
          continue;
        }
        if (!on("WASMS-A017") || findingTargets.has(o.id)) continue;
        const own = m.kind === "not-own";
        report("WASMS-A017", o.id, own ? `${who} was allowed ${interaction.name} on another user's object, and access ${basis} to be for its own objects only.` : `${who} was allowed ${interaction.name}, and ${basis} to be denied it.`, {
          path: `/observations/${index}`,
          detail: m.kind,
          suggestion: "Raise a Finding, or correct intendedAccess if the access is meant.",
          fixes: [{ action: "raise-finding", label: own ? "Raise IDOR Finding" : "Raise Finding", kind: "vulnerability", code: own ? "idor" : "bfla", targetRefs: [interaction.id, o.id] }],
        });
      }
    }

    // A005: the path, name or group says administration, and a low-privilege State is let in.
    if (on("WASMS-A005") && !inAuthFlow) {
      const texts = [pathOf(interaction), interaction.name, interaction.group].filter((t): t is string => !!t);
      if (texts.some((t) => PRIVILEGED_WORD.test(t))) {
        const open = observations.filter((o) => o.disposition === "allowed" && lowPrivilege(graph, graph.get(o.stateRef) as State | undefined));
        const states = [...new Set(open.map((o) => o.stateRef))];
        if (states.length) {
          report("WASMS-A005", interaction.id, `${interaction.name} looks administrative but is allowed for ${states.map(nameOf).join(", ")}.`, {
            related: open.map((o) => o.id),
            suggestion: "Confirm that this endpoint is meant for every user.",
            fixes: [{ action: "raise-finding", label: "Raise Finding", kind: "vulnerability", code: "bfla", targetRefs: [interaction.id, ...open.map((o) => o.id)] }],
          });
        }
      }
    }

    // A006: a state-changing Interaction never tried without the right access.
    const signsInOrOut = observations.some((o) => o.outcomes?.some((x) => x.effect === "authenticate" || x.effect === "deauthenticate"));
    if (on("WASMS-A006") && changing && !inAuthFlow && !signsInOrOut && observations.length && !observations.some((o) => o.disposition === "denied" || o.disposition === "unauthenticated")) {
      report("WASMS-A006", interaction.id, `${interaction.name} changes state, but no Observation shows it denied or refused without a session.`, {
        suggestion: "Record an Observation as a State that should not be allowed, or without a session.",
        fixes: [{ action: "add-observation", label: "Add Observation", interactionRef: interaction.id, disposition: "denied" }],
      });
    }

    // A007: a secret comes back to a low-privilege State.
    if (on("WASMS-A007") && !inAuthFlow) {
      for (const o of observations) {
        if (o.disposition !== "allowed" || o.outcomes?.some((x) => x.effect === "authenticate" || x.effect === "authorize")) continue;
        const state = graph.get(o.stateRef) as State | undefined;
        if (!state || !lowPrivilege(graph, state)) continue;
        const shapes = [o.response?.body, ...(o.response?.headers ?? [])].flatMap((s) => shapesWithin(graph, s));
        const secret = shapes.find((s) => s.tracking === "secret");
        if (secret) {
          report("WASMS-A007", o.id, `The response to ${nameOf(o.stateRef)} from ${interaction.name} contains ${secret.name ?? "a Shape"} marked secret.`, {
            suggestion: "Check whether this State should receive it.",
            fixes: [{ action: "raise-finding", label: "Raise Finding", kind: "vulnerability", code: "information-disclosure", targetRefs: [interaction.id, o.id] }],
          });
        }
      }
    }

    // A008: Variables never used, and outputs of Workflow-step Observations no step reads.
    if (on("WASMS-A008")) {
      for (const [index, o] of observations.entries()) {
        const texts = strings([o.inputs, o.response, o.outputs]).join("\n");
        for (const v of o.variables ?? []) {
          const used = (o.inputs ?? []).some((i) => i.variable === v.name) || new RegExp(`\\$vars\\.${v.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(texts);
          if (!used) report("WASMS-A008", interaction.id, `Variable ${v.name} of ${nameOf(o.id)} is never used.`, { path: `/observations/${index}/variables`, detail: `${o.id}:var:${v.name}` });
        }
        const steps = graph.workflows.flatMap((w) => [...w.steps, ...(w.teardown ?? [])].filter((s) => s.observationRef === o.id).map((s) => ({ w, s })));
        if (!steps.length) continue;
        for (const output of o.outputs ?? []) {
          const used = steps.some(({ w, s }) => {
            const text = strings([w.steps, w.teardown, w.outputs]).join("\n");
            return text.includes(`$steps.${s.stepId}.outputs.${output.name}`) || graph.states.some((st) => st.establishedBy?.workflowRef === w.id && strings(st).join("\n").includes(`$session.${output.name}`));
          });
          if (!used) report("WASMS-A008", interaction.id, `Output ${output.name} of ${nameOf(o.id)} is never read by the Workflow steps that use it.`, { path: `/observations/${index}/outputs`, detail: `${o.id}:out:${output.name}` });
        }
      }
    }

    // A009: fuzzing where it may do harm.
    if (on("WASMS-A009")) {
      const params = parametersOf(interaction);
      for (const [index, o] of observations.entries()) {
        for (const input of o.inputs ?? []) {
          if (!input.fuzz) continue;
          const param = params.find((p) => p.name === input.parameter || p.name === input.name);
          if (interaction.doNotFuzz || param?.hints?.doNotFuzz) {
            report("WASMS-A009", o.id, `${nameOf(o.id)} fuzzes ${input.parameter ?? input.name ?? "an input"}, which is marked doNotFuzz.`, { path: `/observations/${index}/inputs`, detail: input.parameter ?? input.name });
          }
        }
      }
      if (changing && observations.some((o) => (o.inputs ?? []).some((i) => i.fuzz)) && !workflowsUsing(graph, interaction.id).some((w) => w.teardown?.length)) {
        report("WASMS-A009", interaction.id, `${interaction.name} changes state and has fuzz inputs, but no Workflow that uses it has a teardown to undo the changes.`, {
          detail: "teardown",
          suggestion: "Add a Workflow with teardown steps, or remove the fuzz inputs.",
        });
      }
    }

    // A016: a state-changing request on a cookie session that nothing seems to protect against forged requests.
    if (on("WASMS-A016") && changing && !inAuthFlow && !signsInOrOut && iface) {
      const schemes = new Set<string>(iface.authSchemeRefs ?? []);
      for (const o of observations) {
        const ref = (graph.get(o.stateRef) as State | undefined)?.authSchemeRef;
        if (ref) schemes.add(ref);
      }
      for (const id of schemes) {
        const scheme = graph.get(id) as AuthScheme | undefined;
        if (scheme?.type !== "session-cookie") continue;
        const gap = csrfGap(scheme, interaction.id);
        if (!gap) continue;
        if (findingsAbout([interaction.id, ...observations.map((o) => o.id)], ["csrf-protection"])) break;
        report("WASMS-A016", interaction.id, `${interaction.name} changes state on ${scheme.name}, ${gap}`, {
          related: [scheme.id],
          suggestion: "Record the defence in the Auth Scheme's companionTokens or csrf, or test for CSRF and raise a Finding.",
          fixes: [{ action: "raise-finding", label: "Raise CSRF Finding", kind: "vulnerability", code: "csrf-protection", targetRefs: [interaction.id] }],
        });
        break;
      }
    }
  }

  // A011: session values a State never sends, and expiring sessions with no refresh.
  if (on("WASMS-A011")) {
    for (const state of graph.states) {
      if (!state.authSchemeRef || !(state.principalRef || state.establishedBy)) continue;
      const scheme = graph.get(state.authSchemeRef) as AuthScheme | undefined;
      if (!scheme) continue;
      // Cookies are kept by the client's cookie jar; anything else has to be sent by the State.
      const sent = (state.request?.inputs ?? []).map((i) => ({ location: i.location, name: i.parameter ?? i.name ?? "" }));
      const sends = (location: string, name: string) => sent.some((i) => sendsAs(i, location, name));
      for (const sid of scheme.sessionIdentifiers ?? []) {
        if (sid.location === "cookie" || sends(sid.location, sid.name)) continue;
        report("WASMS-A011", state.id, `${state.name} never sends ${scheme.name}'s session identifier ${sid.name} (${sid.location}).`, {
          related: [scheme.id],
          detail: `sid:${sid.name}`,
          suggestion: `Add a ${sid.location} input named ${sid.name} to the State's request inputs.`,
        });
      }
      const observed = graph.interactions.filter((i) => i.observations?.some((o) => o.stateRef === state.id));
      for (const token of scheme.companionTokens ?? []) {
        // Missing safety or observations cannot establish that a token is inapplicable.
        const applicable = token.appliesTo === "all" ? observed : observed.filter((i) => i.safety !== "safe");
        if (observed.length && !applicable.length) continue;
        const places = [token.sendAs, ...(token.alsoAcceptedAs ?? [])];
        if (places.some((p) => p.location === "cookie" || sends(p.location, p.name))) continue;
        const inObservations = applicable.some((i) => (i.observations ?? []).some((o) => o.stateRef === state.id && (o.inputs ?? []).some((x) => places.some((p) => sendsAs({ location: x.location ?? locationOf(i, x.parameter), name: x.parameter ?? x.name ?? "" }, p.location, p.name)))));
        if (inObservations) continue;
        report("WASMS-A011", state.id, `${state.name} never sends ${scheme.name}'s companion token ${token.sendAs.name} (${token.sendAs.location}).`, {
          related: [scheme.id],
          detail: `token:${token.name}`,
          suggestion: "Add it to the State's request inputs, or to the Observations that need it.",
        });
      }
      // Running the login Workflow again also renews a session (docs/state.md), so only a session with neither is a gap.
      if (state.session?.expiresAfterSeconds && !state.session.refreshWorkflowRef && !state.establishedBy) {
        report("WASMS-A011", state.id, `${state.name}'s session expires after ${state.session.expiresAfterSeconds} seconds, but there is no refresh or login Workflow to renew it.`, { detail: "expiry" });
      }
    }
  }

  // A012: a literal path that a parameterised path on the same Interface also matches, and Shapes with identical structure.
  if (on("WASMS-A012")) {
    for (const iface of graph.interfaces) {
      const list = graph.interactionsOf(iface.id).filter((i) => !!pathOf(i));
      // What a discriminator tells apart, such as an edit and a delete that are both sent with POST, does not overlap.
      const kindOf = (i: Interaction) => `${effectiveMethod(i) ?? ""} ${canonicalJson((i.representation as { discriminator?: unknown }).discriminator ?? null)}`;
      // Each template's pattern is compiled once, grouped by method and discriminator.
      const templates = new Map<string, Array<{ template: Interaction; t: string; re: RegExp }>>();
      for (const template of list) {
        const t = pathOf(template)!;
        if (!t.includes("{")) continue;
        const kind = kindOf(template);
        (templates.get(kind) ?? templates.set(kind, []).get(kind)!).push({ template, t, re: templateRegex(t) });
      }
      for (const literal of list) {
        const path = pathOf(literal)!;
        if (path.includes("{")) continue;
        for (const { template, t, re } of templates.get(kindOf(literal)) ?? []) {
          if (re.test(path)) {
            report("WASMS-A012", literal.id, `${literal.name} (${path}) is also matched by ${template.name} (${t}).`, {
              related: [template.id],
              detail: template.id,
              suggestion: "If the literal path is a value of the parameter, record it as an Observation of the parameterised Interaction.",
            });
          }
        }
      }
    }
    const IGNORED = new Set(["$schema", "id", "applicationRef", "name", "slug", "description", "provenance", "tags", "extensions", "examples", "group"]);
    const structure = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(structure);
      if (!value || typeof value !== "object") return value;
      return Object.fromEntries(Object.entries(value).filter(([k]) => !IGNORED.has(k)).map(([k, v]) => [k, structure(v)]));
    };
    const groups = new Map<string, string[]>();
    for (const shape of graph.shapes) {
      const hasMembers = !!(shape.properties?.length || shape.fields?.length || shape.parts?.length || shape.children?.length || shape.attributes?.length || shape.items || shape.claims?.length);
      if (!hasMembers && !shape.semantic) continue;
      const key = canonicalJson(structure(shape));
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(shape.id);
    }
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      ids.sort();
      report("WASMS-A012", ids[0]!, `${ids.length} standalone Shapes have the same structure: ${ids.map(nameOf).join(", ")}.`, {
        related: ids.slice(1),
        detail: ids.join(","),
        suggestion: "Keep one and point the references of the others at it.",
      });
    }
  }

  // A013: evidence older than the limit, by the exchange's time or else the Observation's creation time.
  if (on("WASMS-A013") && options.exchanges) {
    const now = options.now ?? Date.now();
    const limit = (options.staleAfterDays ?? 90) * DAY;
    for (const interaction of graph.interactions) {
      for (const o of interaction.observations ?? []) {
        if (!o.evidence?.length) continue;
        const times = o.evidence.map((link) => {
          const started = options.exchanges!.get(link.ref)?.entry.startedDateTime;
          const t = started ? Date.parse(started) : NaN;
          return Number.isNaN(t) ? idTime(o.id) : t;
        });
        const newest = Math.max(...times.filter((t): t is number => t !== undefined));
        if (Number.isFinite(newest) && now - newest > limit) {
          const days = Math.floor((now - newest) / DAY);
          report("WASMS-A013", o.id, `The newest evidence for ${nameOf(o.id)} is ${days} days old.`, {
            suggestion: "Repeat the request and link the new exchange.",
          });
        }
      }
    }
  }

  // A014: identifier Shapes only ever sent, never received; owned Entities no Interaction touches.
  if (on("WASMS-A014")) {
    const sent = new Set<string>();
    const received = new Set<string>();
    const refsIn = (node: ShapeRefOrInline | Shape | undefined, into: Set<string>) => {
      for (const s of shapesWithin(graph, node)) if (s.id) into.add(s.id);
    };
    const entityUse = new Set<string>();
    for (const interaction of graph.interactions) {
      for (const p of parametersOf(interaction)) refsIn(p, sent);
      for (const p of parametersOf(interaction) as Array<{ entityRef?: string }>) if (p.entityRef) entityUse.add(p.entityRef);
      for (const o of interaction.observations ?? []) {
        for (const i of o.inputs ?? []) {
          refsIn(i, sent);
          for (const e of [i.entityRef, i.roleRelative?.entityRef]) if (e) entityUse.add(e);
        }
        refsIn(o.response?.body, received);
        for (const h of o.response?.headers ?? []) refsIn(h, received);
        for (const out of o.outputs ?? []) {
          refsIn(out, received);
          if (out.entityRef) entityUse.add(out.entityRef);
        }
        for (const x of o.outcomes ?? []) {
          for (const ref of x.shapeRefs ?? []) received.add(ref);
          if (x.entityRef) entityUse.add(x.entityRef);
        }
      }
    }
    for (const shape of graph.shapes) {
      if (shape.semantic !== "identifier" || !sent.has(shape.id) || received.has(shape.id)) continue;
      report("WASMS-A014", shape.id, `${shape.name} is sent as an identifier but no recorded response returns it, so nothing in the model shows where its values come from.`, {
        suggestion: "Record the Interaction that lists or creates these objects, or link its output to this Shape.",
      });
    }
    const owned = new Set(graph.principals.flatMap((p) => (p.owns ?? []).map((o) => o.entityRef)));
    for (const id of owned) {
      if (entityUse.has(id) || !graph.has(id)) continue;
      report("WASMS-A014", id, `Principals own ${nameOf(id)} objects, but no Interaction reads or changes them.`, {
        suggestion: "Record the Interactions that use this Entity, or link their parameters to it with entityRef.",
      });
    }
  }

  // A015: Controls that match nothing, and Auth Schemes no State uses.
  if (on("WASMS-A015")) {
    const active = new Set(graph.interactions.flatMap((i) => graph.activeControls(i).map((c) => c.id)));
    for (const control of graph.controls) {
      if (active.has(control.id)) continue;
      const selector = Object.entries(control.appliesTo).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(", ") : String(v)}`);
      report("WASMS-A015", control.id, `${control.name} applies to no Interaction${selector.length ? ` (appliesTo: ${selector.join("; ")})` : ""}.`, {
        suggestion: "Check its appliesTo selector.",
      });
    }
    const used = new Set(graph.states.map((s) => s.authSchemeRef).filter((r): r is string => !!r));
    for (const scheme of graph.authSchemes) {
      if (!used.has(scheme.id)) report("WASMS-A015", scheme.id, `No State uses ${scheme.name}.`, { suggestion: "Point the States that use it at it with authSchemeRef, or remove it." });
    }
  }

  return out;
}

/** Why a result is accepted rather than fixed (`.wasms/suppressions.json`, plan D6). */
export interface Suppression {
  /** The result's key. */
  key: string;
  rule: string;
  /** The object the result is about, so a reader of the file can find it. */
  id?: string;
  reason?: string;
  createdAt?: string;
}

export interface SuppressionFile {
  suppressions: Suppression[];
}

/** Splits results into those still active and those a suppression accepts. */
export function applySuppressions(results: AnalysisResult[], suppressions: Iterable<Suppression>): { active: AnalysisResult[]; suppressed: Array<AnalysisResult & { suppression: Suppression }> } {
  const byKey = new Map([...suppressions].map((s) => [s.key, s]));
  const active: AnalysisResult[] = [];
  const suppressed: Array<AnalysisResult & { suppression: Suppression }> = [];
  for (const r of results) {
    const s = byKey.get(r.key);
    if (s) suppressed.push({ ...r, suppression: s });
    else active.push(r);
  }
  return { active, suppressed };
}

/** Reads a suppressions file's content, tolerating a missing or empty list. */
export function parseSuppressions(value: unknown): Suppression[] {
  const list = (value as Partial<SuppressionFile> | null)?.suppressions;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is Suppression => !!s && typeof s === "object" && typeof (s as Suppression).key === "string" && typeof (s as Suppression).rule === "string");
}
