import { analyzeGraph, shapesWithin, typeOfId, type AuthScheme, type Graph, type Interaction, type Principal, type Shape, type ShapeRefOrInline, type State, type Workflow, type WorkflowStep } from "@wasms/core";
import { TYPE_META } from "../../design/objectTypes";
import { operationOf } from "../../model/describe";
import { describeNode, type GraphViewModel, type VEdge, type VNode } from "./model";

/**
 * The graph's views of one object (plan 5.5): a Workflow's steps in order,
 * the auth chain of a State, and where a Shape's values come from and go.
 * Nodes that are not documents (a step, a `$session` value, a request input)
 * have ids of their own and name the object they belong to in `ref`.
 */

const synthetic = (type: VNode["type"], id: string, label: string, extra: Partial<VNode> = {}): VNode => ({ id, type, family: ["zone", "operation"].includes(TYPE_META[type].family) ? "data" : TYPE_META[type].family, label, ...extra });

const edge = (source: string, target: string, kind: VEdge["kind"], label?: string): VEdge => ({ id: `${source}>${target}${label ? `:${label}` : ""}`, source, target, kind, fields: label ? [label] : [], ...(label ? { label } : {}) });

/** Texts inside a value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** `name` of every `$<root>.name` in the texts, for roots such as `session` or `steps.login.outputs`. */
function mentions(texts: string[], root: string): string[] {
  const re = new RegExp(`\\$${root.replace(/\./g, "\\.")}\\.([A-Za-z0-9_-]+)`, "g");
  return [...new Set(texts.flatMap((t) => [...t.matchAll(re)].map((m) => m[1]!)))];
}

// ----- Workflow sequence -----

/** The steps of a Workflow in order, teardown last, with the outputs each step reads drawn between them. */
export function sequence(graph: Graph, workflowId: string): GraphViewModel {
  const wf = graph.get(workflowId) as Workflow | undefined;
  if (!wf || typeOfId(workflowId) !== "workflow") return { nodes: [], edges: [], omitted: 0 };
  const nodes: VNode[] = [{ ...describeNode(graph, wf.id)!, column: 0 }];
  const edges: VEdge[] = [];
  const steps: Array<{ step: WorkflowStep; teardown: boolean }> = [...wf.steps.map((step) => ({ step, teardown: false })), ...(wf.teardown ?? []).map((step) => ({ step, teardown: true }))];
  const idOf = new Map<string, string>();
  const order: Array<[string, string]> = [];
  steps.forEach(({ step, teardown }, index) => {
    const id = `step:${wf.id}:${teardown ? "teardown:" : ""}${step.stepId}`;
    if (!teardown || !idOf.has(step.stepId)) idOf.set(step.stepId, id);
    const interaction = step.interactionRef ? (graph.get(step.interactionRef) as Interaction | undefined) : undefined;
    const called = step.workflowRef ? graph.get(step.workflowRef) : undefined;
    const { verb, target } = interaction ? operationOf(interaction) : { verb: "", target: "" };
    const sub = interaction ? `${verb} ${target}` : called ? `runs ${called.name}` : step.computed ? `computes ${step.computed.fn}` : "no Interaction";
    nodes.push(
      synthetic(called ? "workflow" : "interaction", id, step.stepId, {
        sub,
        ref: step.observationRef ?? step.interactionRef ?? step.workflowRef,
        badge: teardown ? "teardown" : String(index + 1),
        column: index + 1,
        ...(interaction || called || step.computed ? {} : { status: "missing" as const, note: "The step names no Interaction or Workflow." }),
        ...(step.stateRef ? { note: `as ${graph.get(step.stateRef)?.name ?? step.stateRef}` } : {}),
      }),
    );
    order.push([index === 0 ? wf.id : nodes[index]!.id, id]);
  });
  // Bindings: a step that reads `$steps.<id>.outputs.<name>` of an earlier step. One edge per pair of
  // nodes names every value passed; it replaces the order edge between neighbours, which it would hide.
  const passed = new Map<string, { from: string; to: string; names: Set<string> }>();
  const pass = (from: string, to: string, name: string) => {
    if (from === to) return;
    const key = `${from}>${to}`;
    (passed.get(key) ?? passed.set(key, { from, to, names: new Set() }).get(key)!).names.add(name);
  };
  steps.forEach(({ step, teardown }) => {
    const to = `step:${wf.id}:${teardown ? "teardown:" : ""}${step.stepId}`;
    const texts = strings([step.bindings, step.computed, step.successCriteria, step.outputs, step.onSuccess, step.onFailure]);
    for (const [from, from_id] of idOf) for (const name of mentions(texts, `steps.${from}.outputs`)) pass(from_id, to, name);
  });
  const outputs = Object.keys(wf.outputs ?? {});
  if (outputs.length) {
    const out = `outputs:${wf.id}`;
    nodes.push(synthetic("workflow", out, "Outputs", { sub: outputs.join(", "), ref: wf.id, column: steps.length + 1 }));
    for (const [from, from_id] of idOf) for (const name of mentions(strings(wf.outputs), `steps.${from}.outputs`)) pass(from_id, out, name);
  }
  for (const [from, to] of order) if (!passed.has(`${from}>${to}`)) edges.push(edge(from, to, "order"));
  for (const { from, to, names } of passed.values()) edges.push(edge(from, to, "flow", [...names].join(", ")));
  return { nodes, edges, omitted: 0 };
}

// ----- auth chain -----

/**
 * A State's session from start to end: Principal → login Workflow → `$session`
 * values → request inputs → State → Auth Scheme, session check, refresh and
 * companion tokens. Links that are missing or do not resolve are marked.
 */
export function authChain(graph: Graph, stateId: string): GraphViewModel {
  const state = graph.get(stateId) as State | undefined;
  if (!state || typeOfId(stateId) !== "state") return { nodes: [], edges: [], omitted: 0 };
  const nodes: VNode[] = [];
  const edges: VEdge[] = [];
  const add = (n: VNode) => (nodes.push(n), n.id);
  const stateNode = add({ ...describeNode(graph, state.id)!, column: 4 });
  const scheme = state.authSchemeRef ? (graph.get(state.authSchemeRef) as AuthScheme | undefined) : undefined;
  // A011's results for this State say which session values it never sends and whether its session can be renewed.
  const gaps = analyzeGraph(graph, { rules: ["WASMS-A011"] }).filter((r) => r.id === state.id);
  const gap = (detail: string) => gaps.find((r) => r.key === `WASMS-A011:${state.id}:${detail}`);

  // Principal and its secret handle.
  const principal = state.principalRef ? (graph.get(state.principalRef) as Principal | undefined) : undefined;
  const handle = principal?.credential?.secretRef;
  let principalId: string | undefined;
  if (principal) principalId = add({ ...describeNode(graph, principal.id)!, sub: handle ? `secret ${handle}` : "no secret handle", column: 0 });
  else if (state.principalRef) principalId = add(synthetic("principal", `missing:${state.principalRef}`, state.principalRef, { status: "missing", note: "Principal not found", column: 0 }));

  // Login Workflow and its outputs, which the State reads as $session.<name>.
  const login = state.establishedBy ? (graph.get(state.establishedBy.workflowRef) as Workflow | undefined) : undefined;
  const inputs = state.request?.inputs ?? [];
  const usesSession = mentions(strings(inputs), "session");
  let loginId: string | undefined;
  if (login) {
    loginId = add({ ...describeNode(graph, login.id)!, column: 1 });
    const bindings = state.establishedBy!.bindings ?? [];
    const label = bindings.map((b) => b.target).join(", ") || undefined;
    const usesHandle = !handle || strings(bindings).some((t) => t.includes(`$secrets.${handle}`));
    if (principal) edges.push(edge(principal.id, loginId, "flow", label));
    if (principal && !usesHandle) Object.assign(nodes.find((n) => n.id === loginId)!, { status: "warn", note: `Its bindings do not use $secrets.${handle}` });
  } else if (state.establishedBy) {
    loginId = add(synthetic("workflow", `missing:${state.establishedBy.workflowRef}`, "Login Workflow", { status: "missing", note: `${state.establishedBy.workflowRef} not found`, column: 1 }));
  } else if (usesSession.length) {
    loginId = add(synthetic("workflow", `missing:login:${state.id}`, "No login Workflow", { status: "missing", note: "The State reads $session values, but has no establishedBy Workflow.", column: 1 }));
  }
  // A missing link is drawn where the chain breaks: joined to its neighbours.
  if (principalId && loginId && !edges.some((e) => e.source === principalId && e.target === loginId)) edges.push(edge(principalId, loginId, "flow"));
  const outputs = new Set(Object.keys(login?.outputs ?? {}));
  const sessionNode = (name: string) => `session:${state.id}:${name}`;
  for (const name of new Set([...outputs, ...usesSession])) {
    const produced = outputs.has(name);
    add(synthetic("workflow", sessionNode(name), `$session.${name}`, { ref: login?.id, column: 2, sub: produced ? login!.outputs![name] : undefined, ...(produced ? {} : { status: "missing", note: `The login Workflow has no output ${name}` }) }));
    // A name the login does not output still hangs off the login (or what stands in for it).
    if (loginId && (produced || !login)) edges.push(edge(loginId, sessionNode(name), "flow"));
  }

  // The request inputs the State adds to every request.
  inputs.forEach((input, index) => {
    const id = add(
      synthetic("state", `input:${state.id}:${index}`, `${input.location ?? "?"} ${input.parameter ?? input.name ?? ""}`, {
        ref: state.id,
        sub: input.expression ?? (input.literal !== undefined ? String(input.literal) : input.computed ? `computed ${input.computed.fn}` : undefined),
        column: 3,
      }),
    );
    for (const name of mentions(strings(input), "session")) edges.push(edge(sessionNode(name), id, "flow"));
    // Without a login, a static credential comes straight from the Principal's secret.
    if (principal && handle && strings(input).some((t) => t.includes(`$secrets.${handle}`))) edges.push(edge(principal.id, id, "flow", "secret"));
    edges.push(edge(id, stateNode, "flow"));
  });
  if (principalId && !edges.some((e) => e.source === principalId)) edges.push(edge(principalId, stateNode, "reference"));
  // Without a request input, a login still leads to the State.
  if (loginId && !edges.some((e) => e.target === stateNode)) edges.push(edge(loginId, stateNode, "flow"));
  for (const sid of scheme?.sessionIdentifiers ?? []) {
    const missing = gap(`sid:${sid.name}`);
    if (missing) edges.push(edge(add(synthetic("state", `missing:sid:${state.id}:${sid.name}`, `${sid.location} ${sid.name}`, { ref: state.id, status: "missing", note: "Session identifier never sent", column: 3 })), stateNode, "flow"));
  }

  // The Auth Scheme and what keeps the session alive.
  if (scheme) {
    const schemeId = add({ ...describeNode(graph, scheme.id)!, column: 5 });
    edges.push(edge(stateNode, schemeId, "reference"));
    if (scheme.sessionCheck) {
      const check = graph.get(scheme.sessionCheck.interactionRef) as Interaction | undefined;
      const { verb, target } = check ? operationOf(check) : { verb: "", target: "" };
      add(synthetic("interaction", `check:${scheme.id}`, "Session check", { ref: check?.id, sub: check ? `${verb} ${target}` : scheme.sessionCheck.interactionRef, column: 6, ...(check ? {} : { status: "missing", note: "Interaction not found" }) }));
      edges.push(edge(schemeId, `check:${scheme.id}`, "reference"));
    }
    for (const token of scheme.companionTokens ?? []) {
      const missing = gap(`token:${token.name}`);
      const id = add(
        synthetic("authScheme", `token:${scheme.id}:${token.name}`, token.name, {
          ref: scheme.id,
          sub: `${token.purpose ?? "token"} · sent as ${token.sendAs.location} ${token.sendAs.name}`,
          column: 6,
          ...(missing ? { status: "warn" as const, note: "Neither the State nor its Observations send it" } : {}),
        }),
      );
      edges.push(edge(schemeId, id, "reference"));
    }
  } else if (state.authSchemeRef) {
    edges.push(edge(stateNode, add(synthetic("authScheme", `missing:${state.authSchemeRef}`, state.authSchemeRef, { status: "missing", note: "Auth Scheme not found", column: 5 })), "reference"));
  } else {
    nodes[0]!.note = "No Auth Scheme: requests carry no session";
  }
  const refreshRef = state.session?.refreshWorkflowRef;
  const refresh = refreshRef ? graph.get(refreshRef) : undefined;
  if (refresh) {
    // The login Workflow may also be the refresh one; it is drawn twice, with an id of its own here.
    const id = nodes.some((n) => n.id === refresh.id) ? `refresh:${state.id}:${refresh.id}` : refresh.id;
    add({ ...describeNode(graph, refresh.id)!, id, ...(id === refresh.id ? {} : { ref: refresh.id }), column: 6, note: "refresh" });
    edges.push(edge(stateNode, id, "reference"));
  } else if (refreshRef) {
    edges.push(edge(stateNode, add(synthetic("workflow", `missing:refresh:${state.id}`, "Refresh Workflow", { status: "missing", note: `${refreshRef} not found`, column: 6 })), "reference"));
  } else if (gap("expiry")) {
    edges.push(edge(stateNode, add(synthetic("workflow", `missing:refresh:${state.id}`, "No refresh", { ref: state.id, status: "warn", note: `The session expires after ${state.session!.expiresAfterSeconds} s and nothing renews it`, column: 6 })), "reference"));
  }
  return { nodes, edges, omitted: 0 };
}

// ----- data flow -----

/**
 * Where a Shape's values come from and where they go: Interactions whose
 * responses or outputs carry it on the left, those that send it on the right.
 * Standalone Shapes are the join key between endpoints (docs/data-model.md).
 */
export function dataFlow(graph: Graph, shapeId: string): GraphViewModel {
  const shape = graph.get(shapeId) as Shape | undefined;
  if (!shape || typeOfId(shapeId) !== "shape") return { nodes: [], edges: [], omitted: 0 };
  const has = (node: ShapeRefOrInline | Shape | undefined) => shapesWithin(graph, node).some((s) => s.id === shapeId);
  const produced = new Map<string, Set<string>>();
  const consumed = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, id: string, what: string) => (map.get(id) ?? map.set(id, new Set()).get(id)!).add(what);
  for (const interaction of graph.interactions) {
    const rep = interaction.representation as { parameters?: Array<{ name: string } & ShapeRefOrInline>; variables?: Array<{ name: string } & ShapeRefOrInline>; arguments?: Array<{ name: string } & ShapeRefOrInline> };
    for (const p of [...(rep.parameters ?? []), ...(rep.variables ?? []), ...(rep.arguments ?? [])]) if (has(p)) note(consumed, interaction.id, p.name);
    for (const o of interaction.observations ?? []) {
      for (const input of o.inputs ?? []) if (has(input)) note(consumed, interaction.id, input.parameter ?? input.name ?? "input");
      if (has(o.response?.body)) note(produced, interaction.id, "response");
      for (const h of o.response?.headers ?? []) if (has(h)) note(produced, interaction.id, "header");
      for (const out of o.outputs ?? []) if (has(out)) note(produced, interaction.id, `output ${out.name}`);
      for (const x of o.outcomes ?? []) if (x.shapeRefs?.includes(shapeId)) note(produced, interaction.id, x.effect);
    }
  }
  const nodes: VNode[] = [{ ...describeNode(graph, shapeId)!, column: 1, hops: 0 }];
  const edges: VEdge[] = [];
  for (const [id, what] of produced) {
    nodes.push({ ...describeNode(graph, id)!, column: 0 });
    edges.push(edge(id, shapeId, "flow", [...what].join(", ")));
  }
  for (const [id, what] of consumed) {
    // An Interaction that both returns and sends the Shape is drawn on both sides, so every edge runs left to right.
    const node = produced.has(id) ? `consume:${id}` : id;
    nodes.push({ ...describeNode(graph, id)!, id: node, ...(node === id ? {} : { ref: id }), column: 2 });
    edges.push(edge(shapeId, node, "flow", [...what].join(", ")));
  }
  return { nodes, edges, omitted: 0 };
}
