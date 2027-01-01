// Applies mapping decisions to a model and to every stored exchange (ADR 0031; notes/l3-design.md). A decision is first
// written into the model: where it has a place there, or else in the extension `x-wasms-import`. The importer then
// plans the stored exchanges again and reads it there, as it does when the next capture is imported.
import {
  Graph,
  IMPORT_EXTENSION,
  canonicalJson,
  capturedRequest,
  criteriaMatch,
  decidedOperation,
  decidedSegments,
  hashText,
  matchesPattern,
  newId,
  resultDecisions,
  schemaUrl,
  scopeFromExchange,
  type AuthScheme,
  type Criterion,
  type Disposition,
  type Exchange,
  type HttpParameter,
  type Interaction,
  type Interface,
  type Observation,
  type Protocol,
  type Provenance,
  type ScopeDecisions,
  type State,
  type TargetScope,
  type WasmsDocument,
} from "@wasms/core";
import { addressOf } from "@wasms/materialize";
import { ImportError } from "./har.js";
import { isSocket } from "./socket.js";
import { carriedValues, keysOf, planImport, sessionLabel, type ImportReport, type Reading } from "./plan.js";

/** `path` is a path template from the root of the host, or a URL. */
export type Decision = (
  | { kind: "operation"; method?: string; path: string; in: "body" | "query" | "header"; name: string }
  | { kind: "template"; path: string; except?: string[] }
  | { kind: "session"; carriedBy?: { in: "cookie" | "header" | "query"; name: string }; session?: string; state?: string }
  | { kind: "disposition"; /** Id of an Interaction or an Interface. */ on: string; when: Criterion[]; means: Disposition }
  | { kind: "skip"; method?: string; path: string; reason: string }
  | { kind: "no-fit"; method?: string; path: string; closest: Protocol; reason: string }
) & { /** Asks a person something about the decision. It goes on the facts that the decision is about. */ question?: string };

export interface MappingPlan {
  /** Documents created or changed, in full. */
  documents: WasmsDocument[];
  deleted: string[];
  /** What each decision did, in the order given. */
  effects: string[];
  report: ImportReport;
  /** Where each exchange went, by hash. Those set aside are left out. */
  placed: Map<string, Reading>;
}

/** The most operations that one part of a request may tell apart. More look like the values of a parameter. */
const MAX_OPERATIONS = 200;
const inferred = (evidence: string[] = []): Provenance => ({ origin: "inferred", verified: false, confidence: 0.5, source: "llm", ...(evidence.length && { evidence }) });
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Plans the decisions over the stored exchanges of captures. Without decisions it only plans these again. Throws ImportError with the decision that cannot be applied. */
export async function planDecisions(documents: WasmsDocument[], stored: Iterable<Exchange>, decisions: Decision[]): Promise<MappingPlan> {
  const exchanges = [...stored].filter((e) => /^wasms import (har|burp)$/.test(e.source ?? "") && URL.canParse(e.entry.request.url));
  const options = { stored: exchanges, format: exchanges.some((e) => /har$/.test(e.source!)) ? ("har" as const) : ("burp" as const) };
  const entries = exchanges.map((e) => e.entry);
  const { readings } = await planImport(documents, entries, { ...options, unchecked: true });

  const graph = new Graph(documents.map((d) => structuredClone(d)));
  const effects: string[] = [];
  const about: Array<(after: Graph) => Array<{ provenance?: Provenance }>> = [];
  for (const [n, decision] of decisions.entries()) {
    try {
      const done = await apply(graph, decision, exchanges, readings);
      effects.push(done.effect);
      about.push(done.facts);
    } catch (err) {
      if (err instanceof ImportError) throw new ImportError(`Decision ${n + 1} (${decision.kind}): ${err.message}`);
      throw err;
    }
  }
  const plan = await planImport(graph.all(), entries, { ...options, before: readings });
  const written = new Map(plan.documents.map((d) => [d.id, d]));
  const gone = new Set(plan.deleted);
  const after = new Graph([...graph.all().filter((d) => !written.has(d.id) && !gone.has(d.id)), ...plan.documents]);

  for (const [n, { question }] of decisions.entries()) {
    if (!question) continue;
    const facts = about[n]!(after);
    if (!facts.length) throw new ImportError(`Decision ${n + 1} (${decisions[n]!.kind}): nothing in the model holds it, so there is no place for its question.`);
    let kept = 0;
    for (const fact of facts) {
      // A person has looked at it. Their word is not replaced by a question.
      if (fact.provenance?.review?.state === "accepted") kept++;
      else fact.provenance = { ...(fact.provenance ?? inferred()), review: { state: "question", note: question } };
    }
    if (kept) effects[n] += `; the question is left off ${plural(kept, "fact")} that a person accepted`;
  }

  const old = new Map(documents.map((d) => [d.id, canonicalJson(d)]));
  const all = after.all();
  const left = new Set(all.map((d) => d.id));
  return { documents: all.filter((d) => old.get(d.id) !== canonicalJson(d)), deleted: documents.map((d) => d.id).filter((id) => !left.has(id)), effects, report: plan.report, placed: plan.placed };
}

interface Applied {
  effect: string;
  /** The facts that the decision is about, in the model as it is afterwards. */
  facts: (after: Graph) => Array<{ provenance?: Provenance }>;
}

async function apply(graph: Graph, d: Decision, exchanges: Exchange[], readings: ReadonlyMap<string, Reading>): Promise<Applied> {
  switch (d.kind) {
    case "skip":
    case "no-fit": {
      const { scope, path, matching } = locate(graph, d, exchanges, (at) => (e) => matchesPattern({ ...d, path: at }, e.entry.request.method, pathOf(graph, e)));
      const pattern = { ...(d.method && { method: d.method.toUpperCase() }), path };
      const same = (x: { method?: string; path: string }) => x.method === pattern.method && x.path === path;
      // The newest word on the same requests counts.
      edit(scope, ({ skip = [], noFit = [], ...rest }) => ({
        ...rest,
        skip: [...skip.filter((x) => !same(x)), ...(d.kind === "skip" ? [{ ...pattern, reason: d.reason }] : [])],
        noFit: [...noFit.filter((x) => !same(x)), ...(d.kind === "no-fit" ? [{ ...pattern, closest: d.closest, reason: d.reason }] : [])],
      }));
      return { effect: `${d.kind} ${pattern.method ?? "any method"} ${d.path}: ${plural(matching.length, "exchange")}`, facts: (after) => [after.get(scope.id) as TargetScope] };
    }
    case "operation": {
      const nameOrPath = d.in === "body" ? d.name : d.name.replace(/^\//, "");
      const rule = (path: string) => ({ ...(d.method && { method: d.method.toUpperCase() }), path, in: d.in, nameOrPath });
      const { scope, path, matching } = locate(graph, d, exchanges, (at) => (e) => matchesPattern({ ...d, path: at }, e.entry.request.method, pathOf(graph, e)));
      const values = new Set(matching.map((e) => decidedOperation([rule(path)], capturedRequest(e.entry), pathOf(graph, e))?.value));
      const without = matching.filter((e) => !decidedOperation([rule(path)], capturedRequest(e.entry), pathOf(graph, e))).length;
      values.delete(undefined);
      if (!values.size) throw new ImportError(`none of the ${plural(matching.length, "exchange")} there has a value at ${d.in} ${d.name}.${d.in === "body" ? " For JSON give a pointer such as /action." : ""}`);
      if (values.size > MAX_OPERATIONS) throw new ImportError(`${d.in} ${d.name} has ${values.size} values, so it looks like a parameter and not like the name of an operation.`);
      const own = rule(path);
      edit(scope, ({ operations = [], ...rest }) => ({ ...rest, operations: [...operations.filter((x) => x.method !== own.method || x.path !== path), own] }));
      const interfaces = (after: Graph) =>
        new Set(after.interactions.filter((i) => { const x = (i.representation as { discriminator?: { in: string; nameOrPath: string } }).discriminator; return x?.in === own.in && x.nameOrPath === nameOrPath; }).map((i) => i.interfaceRef));
      return {
        effect: `operation at ${d.in} ${d.name} on ${d.path}: ${plural(values.size, "operation")} in ${plural(matching.length, "exchange")}${without ? `, of which ${without} name none` : ""}`,
        facts: (after) => [...interfaces(after)].map((id) => after.get(id) as Interface).filter((i) => i.targetScopeRef === scope.id),
      };
    }
    case "template": {
      if (!/\/\{[^{}/]+\}(\/|$)/.test(d.path)) throw new ImportError("a template needs a parameter that is a whole segment, such as /b/{slug}.");
      const { scope, path, matching } = locate(graph, d, exchanges, (at) => (e) => decidedSegments([{ path: at, ...(d.except && { except: d.except }) }], pathOf(graph, e)).size > 0);
      const names = [...path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!);
      if (new Set(names).size < names.length) throw new ImportError("two parameters have the same name.");
      edit(scope, ({ templates = [], ...rest }) => ({ ...rest, templates: [...templates.filter((x) => x.path !== path), { path, ...(d.except?.length && { except: d.except }) }] }));
      return {
        effect: `template ${d.path}: ${plural(matching.length, "exchange")} at it or below it`,
        facts: (after) => {
          const here = after.interfacesOn(scope.id).flatMap((i) => after.interactionsOf(i.id)).map((i) => ({ i, at: (i.representation as { path?: string }).path ?? "" }));
          const shape = (p: string) => p.replace(/\{[^{}]+\}/g, "{}");
          const exact = here.filter(({ at }) => shape(at) === shape(path));
          return (exact.length ? exact : here.filter(({ at }) => shape(at).startsWith(`${shape(path)}/`))).map(({ i }) => i);
        },
      };
    }
    case "session":
      return decideSession(graph, d, exchanges);
    case "disposition": {
      const target = graph.get(d.on) as Interaction | Interface | undefined;
      if (!d.when.length) throw new ImportError("say when, with at least one criterion.");
      const onInterface = target?.id.startsWith("ifc_");
      if (!target || (!onInterface && !target.id.startsWith("int_"))) throw new ImportError("on is an Interaction or an Interface.");
      const there = exchanges.flatMap((e) => keysOf(e).map((k) => ({ ...k, hash: e.hash }))).filter(({ key }) => {
        const at = readings.get(key)?.interaction;
        return at === target.id || (onInterface && (graph.get(at ?? "") as Interaction | undefined)?.interfaceRef === target.id);
      });
      const matching = there.filter((e) => e.entry.response && criteriaMatch(d.when, scopeFromExchange(e.entry)) === true);
      if (!matching.length) throw new ImportError(`the criteria hold for none of the ${plural(there.length, "exchange")} there.`);
      if (onInterface) {
        const iface = target as Interface;
        const have = iface.defaultSignatures?.[d.means];
        if (have && canonicalJson(have) !== canonicalJson(d.when)) throw new ImportError(`${iface.name} already has a signature for ${d.means}, and it takes one. Decide it for the Interactions it is about, or change that signature with propose_changes.`);
        iface.defaultSignatures = { ...iface.defaultSignatures, [d.means]: d.when };
      } else {
        const others = resultDecisions(target as Interaction).filter((r) => canonicalJson(r.when) !== canonicalJson(d.when));
        extend(target, (x) => ({ ...x, results: [{ when: d.when, means: d.means }, ...others] }));
      }
      const hashes = new Set(matching.map((e) => e.hash));
      return {
        effect: `disposition ${d.means} on ${target.name}: ${plural(matching.length, "exchange")} of ${there.length}`,
        facts: (after) => {
          if (onInterface) return [after.get(target.id) as Interface];
          return after.interactions.flatMap((i) => {
            const mine = (i.observations ?? []).filter((o) => o.disposition === d.means && o.evidence?.some((e) => hashes.has(e.ref)));
            // A question is about this result alone, so it needs provenance of its own.
            const { evidence: _e, corroboratedBy: _c, notes: _n, ...inherited } = i.provenance ?? inferred();
            for (const o of mine) o.provenance ??= inherited;
            return mine;
          });
        },
      };
    }
  }
}

const pathOf = (graph: Graph, e: Exchange) => addressOf(graph, e.entry.request.url)?.path ?? "";

/** Finds the one Target Scope whose stored exchanges a path is about, and the path below its base URL. Templates and operations are for HTTP requests only. */
function locate(graph: Graph, d: { kind: string; path: string; method?: string }, exchanges: Exchange[], fits: (path: string) => (e: Exchange) => boolean): { scope: TargetScope; path: string; matching: Exchange[] } {
  const url = /^(https?:\/\/[^/]+)(\/.*)?$/i.exec(d.path);
  const full = (url ? (url[2] ?? "/") : d.path).split("?")[0]!;
  if (!full.startsWith("/")) throw new ImportError("path starts with / or is a URL.");
  const found: Array<{ scope: TargetScope; path: string; matching: Exchange[] }> = [];
  for (const scope of graph.targetScopes) {
    if (!scope.baseUrl || !URL.canParse(scope.baseUrl)) continue;
    const base = new URL(scope.baseUrl);
    const prefix = base.pathname.replace(/\/$/, "");
    if ((url && new URL(url[1]!).origin !== base.origin) || (prefix && full !== prefix && !full.startsWith(`${prefix}/`))) continue;
    const path = full.slice(prefix.length) || "/";
    const matching = exchanges.filter((e) => (d.kind === "skip" || d.kind === "no-fit" || !isSocket(e.entry)) && addressOf(graph, e.entry.request.url)?.scope === scope).filter(fits(path));
    if (matching.length) found.push({ scope, path, matching });
  }
  if (!found.length) throw new ImportError(`no stored exchange is a request for ${d.method ? `${d.method.toUpperCase()} ` : ""}${d.path}. Give the whole path, as in the request.`);
  if (found.length > 1) throw new ImportError(`${d.path} is on ${found.map((f) => f.scope.baseUrl).join(" and on ")}. Give a URL.`);
  return found[0]!;
}

/** Changes what importers keep on a document. Empty lists are left out. */
function extend(doc: { extensions?: Record<string, unknown> }, change: (x: Record<string, unknown>) => Record<string, unknown>): void {
  const next = Object.fromEntries(Object.entries(change((doc.extensions?.[IMPORT_EXTENSION] ?? {}) as Record<string, unknown>)).filter(([, v]) => !Array.isArray(v) || v.length));
  const { [IMPORT_EXTENSION]: _old, ...others } = doc.extensions ?? {};
  const extensions = { ...others, ...(Object.keys(next).length && { [IMPORT_EXTENSION]: next }) };
  if (Object.keys(extensions).length) doc.extensions = extensions;
  else delete doc.extensions;
}
const edit = (scope: TargetScope, change: (x: ScopeDecisions) => ScopeDecisions) => extend(scope, (x) => ({ ...change(x as ScopeDecisions) }));

async function decideSession(graph: Graph, d: Extract<Decision, { kind: "session" }>, exchanges: Exchange[]): Promise<Applied> {
  if (!d.carriedBy && !d.session) throw new ImportError("give carriedBy, or session and state.");
  if (!d.session !== !d.state) throw new ImportError("session and state go together: whose session is it?");
  const effects: string[] = [];
  let about: string | undefined;
  if (d.carriedBy) {
    const { in: location, name } = d.carriedBy;
    const id = { location, name };
    const carrying = exchanges.filter((e) => carriedValues(e.entry, new URL(e.entry.request.url), id).length);
    if (!carrying.length) throw new ImportError(`no stored request carries the ${location} ${name}.`);
    const equal = (a: string, b: string) => (location === "header" ? a.toLowerCase() === b.toLowerCase() : a === b);
    let scheme = graph.authSchemes.find((s) => s.sessionIdentifiers?.some((x) => x.location === location && equal(x.name, name)));
    if (!scheme) {
      const bearer = location === "header" ? /^bearer\s+/i.exec(carriedValues(carrying[0]!.entry, new URL(carrying[0]!.entry.request.url), id)[0]!)?.[0] : undefined;
      const identifier = { ...id, ...(bearer && { valuePrefix: bearer }) };
      const type = location === "cookie" ? "session-cookie" : bearer ? "bearer-token" : "api-key";
      scheme = location === "cookie" ? graph.authSchemes.find((s) => s.type === type) : undefined;
      if (scheme) scheme.sessionIdentifiers = [...(scheme.sessionIdentifiers ?? []), identifier];
      else {
        scheme = { $schema: schemaUrl("core/auth-scheme.json"), id: newId("authScheme"), applicationRef: graph.application!.id, name: `${location === "cookie" ? "Session cookie" : location === "header" ? "Header" : "Query parameter"} ${name}`, type, sessionIdentifiers: [identifier], provenance: inferred([carrying[0]!.hash]) } as AuthScheme;
        graph.add(scheme);
      }
      // It was a parameter until now, with somebody's session as its value.
      if (location !== "cookie") for (const i of graph.interactions) dropParameter(i, location, (n) => equal(n, name));
    }
    about = scheme.id;
    effects.push(`${location} ${name} carries the session: ${plural(carrying.length, "exchange")}`);
  }
  if (d.session && d.state) {
    const label = d.session.trim().toLowerCase().replace(/^sha256:/, "");
    if (!/^[0-9a-f]{6,64}$/.test(label)) throw new ImportError("session is the name that the open points give it, such as 5afb80c1.");
    // The scheme that this decision names comes first.
    const schemes = graph.authSchemes.filter((s) => s.sessionIdentifiers?.length).sort((a, b) => Number(b.id === about) - Number(a.id === about));
    const carriers = new Map<string, string[]>();
    const schemeOf = new Map<string, AuthScheme>();
    for (const e of exchanges) {
      const values = new Map<string, AuthScheme>();
      for (const s of schemes) for (const id of s.sessionIdentifiers!) for (const v of carriedValues(e.entry, new URL(e.entry.request.url), id)) if (!values.has(v)) values.set(v, s);
      for (const [v, scheme] of values) {
        const hash = await hashText(v);
        if (!schemeOf.has(hash)) schemeOf.set(hash, scheme);
        if (hash.slice(7).startsWith(label)) carriers.set(hash, [...(carriers.get(hash) ?? []), e.hash]);
      }
    }
    if (carriers.size !== 1) throw new ImportError(carriers.size ? `${carriers.size} sessions start with ${d.session}; give more of it.` : `no stored request carries a session ${d.session}.`);
    const [[hash, sent]] = [...carriers] as [[string, string[]]];
    const wanted = d.state.trim();
    let state = graph.get(wanted) as State | undefined;
    if (state && !state.id.startsWith("st_")) throw new ImportError(`${wanted} is not a State.`);
    if (!state) {
      const named = graph.states.filter((s) => s.name?.toLowerCase() === wanted.toLowerCase());
      if (named.length > 1) throw new ImportError(`${named.length} States are named ${wanted}; give an id.`);
      state = named[0];
    }
    if (!state) {
      state = { $schema: schemaUrl("core/state.json"), id: newId("state"), applicationRef: graph.application!.id, name: wanted, description: `Requests that carry the session ${sessionLabel(hash)}.`, authSchemeRef: schemeOf.get(hash)!.id, provenance: inferred([sent[0]!]) } as State;
      graph.add(state);
    }
    const mine = state;
    for (const s of graph.states) {
      const had = ((s.extensions?.[IMPORT_EXTENSION] as { sessionHashes?: string[] } | undefined)?.sessionHashes ?? []) as string[];
      if (s === mine ? had.includes(hash) : !had.includes(hash)) continue;
      extend(s, (x) => ({ ...x, sessionHashes: s === mine ? [...had, hash].sort() : had.filter((h) => h !== hash) }));
    }
    about = mine.id;
    effects.push(`session ${sessionLabel(hash)} is ${mine.name}: ${plural(sent.length, "exchange")}`);
  }
  return { effect: effects.join("; "), facts: (after) => [after.get(about!) as State | AuthScheme].filter(Boolean) };
}

function dropParameter(i: Interaction, location: "header" | "query", named: (name: string) => boolean): void {
  const rep = i.representation as { parameters?: HttpParameter[]; headers?: HttpParameter[] };
  const gone = new Set<string>();
  for (const key of ["parameters", "headers"] as const) {
    const where = (p: HttpParameter) => (p.in as string) === location || (location === "header" && (key === "headers" || (p.in as string) === "http-header"));
    const list = rep[key]?.filter((p) => !(where(p) && named(p.name) && gone.add(p.name)));
    if (!list || list.length === rep[key]!.length) continue;
    if (list.length) rep[key] = list;
    else delete rep[key];
  }
  if (!gone.size) return;
  for (const o of (i.observations ?? []) as Observation[]) {
    const inputs = o.inputs?.filter((x) => !gone.has(x.parameter ?? ""));
    if (!inputs || inputs.length === o.inputs!.length) continue;
    if (inputs.length) o.inputs = inputs;
    else delete o.inputs;
  }
}
