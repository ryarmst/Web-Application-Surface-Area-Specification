import { expectedSchemaFor, hasSelector, newId, typeOfId, type Graph, type LintFinding, type ObjectType, type Reference, type ScopeRule, type Technology, type WasmsDocument } from "@wasms/core";
import { nameOf } from "./describe";

/** A plain JSON object being edited. */
export type Doc = Record<string, unknown>;

/** Provenance for something a person asserts in the explorer. */
export const manualProvenance = (): Doc => ({ origin: "manual", verified: false, confidence: 1, source: "wasms-explorer" });

/** The stored document that holds an object: the object itself, or an Observation's Interaction. */
export function ownerOf(graph: Graph, id: string): string | undefined {
  if (graph.get(id)) return id;
  return graph.observation(id)?.interaction.id;
}

/** Splits a JSON Pointer into its unescaped segments. */
export function pointerSegments(pointer: string): string[] {
  return pointer ? pointer.slice(1).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~")) : [];
}

export function getPath(value: unknown, path: Array<string | number>): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[String(key)];
  }
  return current;
}

const isEmpty = (value: unknown) => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * Sets a field, creating objects on the way. An empty value (undefined, "" or [])
 * removes the field instead, so optional fields never hold values the schemas reject.
 */
export function setPath(target: Doc, path: Array<string | number>, value: unknown): void {
  if (!path.length) throw new Error("setPath needs a path");
  let current: Record<string, unknown> = target;
  for (const key of path.slice(0, -1)) {
    const next = current[String(key)];
    if (next === null || typeof next !== "object") {
      if (isEmpty(value)) return;
      current[String(key)] = {};
    }
    current = current[String(key)] as Record<string, unknown>;
  }
  const last = String(path.at(-1));
  if (Array.isArray(current) && /^\d+$/.test(last)) {
    if (value === undefined) current.splice(Number(last), 1);
    else current[Number(last)] = value;
  } else if (isEmpty(value)) delete current[last];
  else current[last] = value;
}

/**
 * Working copies of the documents one edit touches. Each stored document is
 * cloned once; Observations are edited inside their Interaction's copy.
 */
export class Changeset {
  readonly #docs = new Map<string, Doc>();
  readonly #removed = new Set<string>();
  constructor(readonly graph: Graph) {}

  /** The working copy of a stored document. */
  doc(id: string): Doc {
    const existing = this.#docs.get(id);
    if (existing) return existing;
    const stored = this.graph.get(id);
    if (!stored || this.#removed.has(id)) throw new Error(`${id} is not in this application`);
    const copy = structuredClone(stored) as unknown as Doc;
    this.#docs.set(id, copy);
    return copy;
  }

  /** The working copy of any object, including an Observation inside its Interaction's copy. */
  object(id: string): Doc {
    if (this.#docs.has(id) || this.graph.get(id)) return this.doc(id);
    const owner = ownerOf(this.graph, id);
    if (!owner) throw new Error(`${id} is not in this application`);
    const found = ((this.doc(owner).observations as Doc[] | undefined) ?? []).find((o) => o.id === id);
    if (!found) throw new Error(`${id} is not in this application`);
    return found;
  }

  update(id: string, change: (obj: Doc) => void): this {
    change(this.object(id));
    return this;
  }

  set(id: string, path: Array<string | number>, value: unknown): this {
    setPath(this.object(id), path, value);
    return this;
  }

  add(doc: Doc): this {
    this.#removed.delete(String(doc.id));
    this.#docs.set(String(doc.id), doc);
    return this;
  }

  /** Adds an Observation to an Interaction. */
  addObservation(interactionId: string, observation: Doc): this {
    const interaction = this.doc(interactionId);
    interaction.observations = [...((interaction.observations as Doc[] | undefined) ?? []), observation];
    return this;
  }

  remove(id: string): this {
    const owner = ownerOf(this.graph, id);
    if (owner && owner !== id) {
      if (this.#removed.has(owner)) return this;
      const interaction = this.doc(owner);
      const kept = ((interaction.observations as Doc[] | undefined) ?? []).filter((o) => o.id !== id);
      setPath(interaction, ["observations"], kept);
      return this;
    }
    this.#docs.delete(id);
    if (this.graph.get(id)) this.#removed.add(id);
    return this;
  }

  isRemoved(id: string): boolean {
    const owner = ownerOf(this.graph, id);
    return !!owner && this.#removed.has(owner);
  }

  get upsert(): WasmsDocument[] {
    return [...this.#docs.values()] as unknown as WasmsDocument[];
  }

  get removed(): string[] {
    return [...this.#removed];
  }

  get empty(): boolean {
    return !this.#docs.size && !this.#removed.size;
  }
}

// ----- creating -----

/** Types the explorer can create directly. Observations are added to an Interaction instead. */
export const CREATABLE: ObjectType[] = ["targetScope", "interface", "interaction", "state", "principal", "role", "authScheme", "context", "shape", "entity", "workflow", "control", "technology", "finding", "engagement"];

/** A new stored document with its envelope ($schema, id, owner reference) and manual provenance. */
export function newDocument(graph: Graph, type: ObjectType, fields: Doc): Doc {
  const id = newId(type);
  const head: Doc = { $schema: expectedSchemaFor(id), id };
  if (type !== "application" && type !== "interaction") head.applicationRef = graph.application?.id;
  const doc: Doc = { ...head, ...fields };
  if (!doc.provenance) doc.provenance = manualProvenance();
  return doc;
}

export function newObservation(fields: Doc): Doc {
  return { id: newId("observation"), ...fields };
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The URL a string names, or undefined when it is not an absolute URL (`new URL` throws). */
export function parseUrl(text: string | undefined): URL | undefined {
  if (!text) return undefined;
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

/** A Target Scope's urlRegex for a base URL: the origin and path prefix, anchored. Throws on an invalid URL. */
export function urlRegexFor(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/$/, "");
  return `^${escapeRegex(`${url.protocol}//${url.host}${path}`)}(/|$)`;
}

/** Statuses a Finding of each kind may have (finding.json). */
export const FINDING_STATUS = {
  behavior: ["observed", "confirmed", "refuted", "outdated"],
  vulnerability: ["open", "confirmed", "fixed", "retest-passed", "accepted-risk", "false-positive"],
} as const;

/**
 * Switches a Finding between kinds, keeping it schema-valid: behaviours need a
 * `state` and no severity; vulnerabilities need a severity and no `state`.
 */
export function setFindingKind(finding: Doc, kind: "behavior" | "vulnerability"): void {
  finding.kind = kind;
  const statuses = FINDING_STATUS[kind] as readonly string[];
  if (!statuses.includes(String(finding.status))) finding.status = statuses[0];
  if (kind === "behavior") {
    finding.state ??= String(finding.description ?? finding.name ?? "Describe the observed behaviour.");
    for (const k of ["severity", "classifications", "remediation"]) delete finding[k];
  } else {
    finding.severity ??= "medium";
    delete finding.state;
  }
}

// ----- deleting -----

export interface DeletePlan {
  /** The objects asked for. */
  ids: string[];
  /** Objects that live inside them: an Interface's Interactions, a Target Scope's Interfaces, and so on. */
  contained: string[];
  /** Observations made as a State being deleted; their stateRef is required. */
  dependents: string[];
  /** References from objects that stay, which can be removed (list members and optional fields). */
  cleanable: Reference[];
  /** References from objects that stay, which would be left pointing at nothing (WASMS-L002). */
  broken: Reference[];
}

/** Optional single-valued references that can simply be removed. */
const OPTIONAL_REFS = new Set(["principalRef", "authSchemeRef", "controlRef", "entityRef", "observationRef", "loginWorkflowRef", "refreshWorkflowRef", "baseObservationRef", "technologyRef", "seenAtRef"]);

function childrenOf(graph: Graph, id: string): string[] {
  if (typeOfId(id) === "application") return [];
  return graph
    .edgesOf(id)
    .incoming.filter((r) => r.kind === "containment" || (r.field === "targetScopeRef" && r.path === "/targetScopeRef"))
    .map((r) => r.from);
}

function cleanable(r: Reference): boolean {
  const segments = pointerSegments(r.path);
  const last = segments.at(-1) ?? "";
  if (/^\d+$/.test(last)) return true;
  // A Workflow step's stateRef is optional; an Observation's is not.
  if (r.field === "stateRef") return segments[0] === "steps" || segments[0] === "teardown";
  // A Technology's parameter goes with its Interaction (applyDelete removes the entry).
  if (typeOfId(r.owner) === "technology" && segments[1] === "parameters") return true;
  return OPTIONAL_REFS.has(r.field);
}

/**
 * Whether a delete would take the last thing an Engagement lists as in scope. An
 * Engagement with no such rule covers everything, so its references are left
 * pointing at nothing, for the user to change.
 */
function emptiesScope(graph: Graph, id: string, gone: Set<string>): boolean {
  const rules = graph.engagements.find((e) => e.id === id)?.inScope ?? [];
  const left = (refs?: string[]) => refs?.filter((r) => !gone.has(r));
  return !rules.some((r) => hasSelector({ ...r, targetScopeRefs: left(r.targetScopeRefs), interfaceRefs: left(r.interfaceRefs), interactionRefs: left(r.interactionRefs) } as ScopeRule));
}

/**
 * Whether a delete would take the last target of a Finding. A Finding needs one,
 * so the reference is left pointing at nothing, for the user to change or to
 * delete the Finding.
 */
function emptiesTargets(graph: Graph, id: string, gone: Set<string>): boolean {
  const finding = graph.findings.find((f) => f.id === id);
  return !!finding && !(finding.targetRefs ?? []).some((t) => !gone.has(t));
}

export function planDelete(graph: Graph, ids: string[], options: { cascade?: boolean; dependents?: boolean } = {}): DeletePlan {
  const cascade = options.cascade ?? true;
  const gone = new Set(ids);
  const contained: string[] = [];
  const queue = [...ids];
  while (queue.length) {
    for (const child of childrenOf(graph, queue.shift()!)) {
      if (gone.has(child)) continue;
      contained.push(child);
      if (cascade) {
        gone.add(child);
        queue.push(child);
      }
    }
  }
  const dependents: string[] = [];
  for (const id of [...gone]) {
    if (typeOfId(id) !== "state") continue;
    for (const r of graph.edgesOf(id).incoming) {
      if (r.field === "stateRef" && typeOfId(r.from) === "observation" && !gone.has(r.from) && !gone.has(r.owner)) dependents.push(r.from);
    }
  }
  if (options.dependents ?? true) for (const d of dependents) gone.add(d);
  const isGone = (r: Reference) => gone.has(r.from) || gone.has(r.owner);
  const refs: Reference[] = [];
  for (const id of gone) for (const r of graph.edgesOf(id).incoming) if (r.kind !== "derived" && !isGone(r) && !(r.kind === "containment" && r.from !== r.owner)) refs.push(r);
  const canClean = (r: Reference) => {
    if (!cleanable(r)) return false;
    const top = pointerSegments(r.path)[0];
    if (top === "inScope") return !emptiesScope(graph, r.owner, gone);
    if (top === "targetRefs") return !emptiesTargets(graph, r.owner, gone);
    return true;
  };
  return { ids, contained, dependents, cleanable: refs.filter(canClean), broken: refs.filter((r) => !canClean(r)) };
}

/** The changes a delete makes: removes the objects (and, by the plan, their contents) and cleans references. */
export function applyDelete(graph: Graph, plan: DeletePlan, options: { cascade: boolean; dependents: boolean; clean: boolean }): Changeset {
  const set = new Changeset(graph);
  const ids = [...plan.ids, ...(options.cascade ? plan.contained : []), ...(options.dependents ? plan.dependents : [])];
  // References are cleaned first: their paths index the stored arrays, and removing an
  // Observation would shift its siblings' indices.
  if (options.clean) {
    // Remove list members from the end, so earlier indices stay valid.
    const sorted = [...plan.cleanable].sort((a, b) => b.path.localeCompare(a.path, undefined, { numeric: true }));
    for (const r of sorted) {
      if (set.isRemoved(r.owner)) continue;
      const owner = set.doc(r.owner);
      const segments = pointerSegments(r.path);
      const parent = getPath(owner, segments.slice(0, -1));
      const last = segments.at(-1)!;
      if (Array.isArray(parent) && /^\d+$/.test(last)) {
        if (parent[Number(last)] !== r.to) continue;
        parent.splice(Number(last), 1);
        // An emptied list is removed, like any other empty optional field.
        if (!parent.length) setPath(owner, segments.slice(0, -1), undefined);
      } else setPath(owner, segments, undefined);
    }
  }
  // A scope rule left with nothing to select is removed with it.
  if (options.clean) {
    for (const engagement of graph.engagements) {
      if (set.isRemoved(engagement.id) || !plan.cleanable.some((r) => r.owner === engagement.id)) continue;
      const doc = set.doc(engagement.id);
      for (const key of ["inScope", "outOfScope"]) setPath(doc, [key], ((doc[key] as ScopeRule[] | undefined) ?? []).filter(hasSelector));
    }
  }
  // The same for a Technology: no parameter without its Interaction, and no empty appliesTo.
  if (options.clean) {
    for (const technology of graph.technologies) {
      if (set.isRemoved(technology.id) || !plan.cleanable.some((r) => r.owner === technology.id)) continue;
      const applies = set.doc(technology.id).appliesTo as Technology["appliesTo"] & Doc | undefined;
      if (!applies) continue;
      setPath(applies, ["parameters"], (applies.parameters ?? []).filter((p) => p.interactionRef));
      if (!Object.keys(applies).length) delete set.doc(technology.id).appliesTo;
    }
  }
  // Observations before documents, so their Interaction's copy is taken before the Interaction itself may go.
  for (const id of [...ids].sort((a, b) => Number(typeOfId(b) === "observation") - Number(typeOfId(a) === "observation"))) set.remove(id);
  return set;
}

// ----- shortcuts -----

/**
 * Moves an inline Shape into its own Shape document and refers to it instead
 * (plan 6, item 4). `holder` is the path of the object that has the `shape`.
 */
export function promoteShape(graph: Graph, ownerId: string, holder: Array<string | number>, name: string): { changes: Changeset; shapeId: string } {
  const changes = new Changeset(graph);
  const host = getPath(changes.doc(ownerId), holder) as Doc | undefined;
  const inline = host?.shape as Doc | undefined;
  if (!host || !inline) throw new Error("There is no inline Shape at that path.");
  const owner = graph.get(ownerId) as unknown as Doc;
  const shape = newDocument(graph, "shape", { name, ...structuredClone(inline), provenance: structuredClone(owner.provenance ?? manualProvenance()) });
  changes.add(shape);
  delete host.shape;
  host.shapeRef = shape.id;
  return { changes, shapeId: String(shape.id) };
}

/** Refers to an existing standalone Shape in place of an inline one. */
export function linkShape(graph: Graph, ownerId: string, holder: Array<string | number>, shapeId: string): Changeset {
  const changes = new Changeset(graph);
  const host = getPath(changes.doc(ownerId), holder) as Doc | undefined;
  if (!host) throw new Error("There is nothing at that path.");
  delete host.shape;
  host.shapeRef = shapeId;
  return changes;
}

/** Evidence references an object carries, as plain hashes. */
function evidenceOf(obj: Doc | undefined): string[] {
  const indicators = ((obj?.indicators as Doc[] | undefined) ?? []).flatMap((i) => (i.evidence as unknown[] | undefined) ?? []);
  const refs = [...(((obj?.evidence as unknown[]) ?? []) as unknown[]), ...indicators, ...((((obj?.provenance as Doc | undefined)?.evidence as unknown[]) ?? []) as unknown[])];
  return [...new Set(refs.map((r) => (typeof r === "string" ? r : String((r as Doc).ref ?? ""))).filter((h) => h.startsWith("sha256:")))];
}

/**
 * A new Finding prefilled from what it is raised on (plan 6, item 4): an
 * Observation (its Interaction and evidence), any other object, or a
 * validation result (its rule as the code and its message as the behaviour).
 */
export function findingFrom(graph: Graph, source: { id: string; result?: Pick<LintFinding, "rule" | "message"> }): Doc {
  const { id, result } = source;
  const obs = graph.observation(id);
  const fields: Doc = { kind: "behavior", status: "observed", targetRefs: [id] };
  if (obs) {
    const o = obs.observation;
    const state = nameOf(graph, o.stateRef);
    const what = [o.disposition, o.response?.status].filter(Boolean).join(", ");
    fields.name = `${obs.interaction.name}: ${what || "observed"} as ${state}`;
    fields.state = `As ${state}, ${obs.interaction.name} gave ${what || "the recorded response"}.`;
    // The Interaction, so the Finding counts there in tables, and the Observation itself.
    fields.targetRefs = [obs.interaction.id, id];
    const evidence = evidenceOf(o as unknown as Doc);
    if (evidence.length) fields.evidence = evidence;
  } else if (result) {
    fields.name = result.message.length > 80 ? `${result.message.slice(0, 77)}…` : result.message;
    fields.state = result.message;
    fields.code = result.rule;
  } else {
    fields.name = `Finding on ${nameOf(graph, id)}`;
    fields.state = "Describe the observed behaviour.";
    const evidence = evidenceOf(graph.get(id) as unknown as Doc);
    if (evidence.length) fields.evidence = evidence;
  }
  const evidence = fields.evidence as string[] | undefined;
  return newDocument(graph, "finding", { ...fields, provenance: { ...manualProvenance(), ...(evidence ? { origin: "observed", evidence } : {}) } });
}

export interface TechnologyInput {
  product: string;
  version?: string;
  category?: string;
  /** What gave it away, and the object that showed it (its evidence is linked). */
  indicator?: string;
  seenAt?: string;
  appliesTo?: Technology["appliesTo"];
  /** A Control that the Technology acts as. */
  control?: string;
}

/** The Technology a new sighting belongs to: the same product, unless both give a version and they differ. */
export function knownTechnology(graph: Graph, product: string, version?: string): Technology | undefined {
  const same = graph.technologies.filter((t) => t.product === product);
  return same.find((t) => t.version === version) ?? same.find((t) => !version || !t.version);
}

/** Records a Technology, or adds the sighting to the one already recorded. */
export function recordTechnology(graph: Graph, input: TechnologyInput): { changes: Changeset; id: string } {
  const changes = new Changeset(graph);
  const evidence = input.seenAt ? evidenceOf(objectAt(graph, input.seenAt)) : [];
  const known = knownTechnology(graph, input.product, input.version);
  const doc = known
    ? changes.doc(known.id)
    : newDocument(graph, "technology", { name: input.product, product: input.product, provenance: { ...manualProvenance(), ...(evidence.length ? { origin: "observed" } : {}) } });
  if (!known) changes.add(doc);
  if (input.version) doc.version ??= input.version;
  if (input.category) doc.category ??= input.category;
  if (input.indicator) {
    const indicator: Doc = { description: input.indicator, ...(input.seenAt ? { seenAtRef: input.seenAt } : {}), ...(evidence.length ? { evidence } : {}) };
    doc.indicators = [...((doc.indicators as Doc[] | undefined) ?? []), indicator];
  }
  for (const [key, refs] of Object.entries(input.appliesTo ?? {})) {
    if (!refs?.length) continue;
    const earlier = ((doc.appliesTo as Doc | undefined)?.[key] as unknown[] | undefined) ?? [];
    setPath(doc, ["appliesTo", key], [...earlier, ...refs.filter((r) => !earlier.some((e) => JSON.stringify(e) === JSON.stringify(r)))]);
  }
  if (input.control) changes.set(input.control, ["technologyRef"], doc.id);
  return { changes, id: String(doc.id) };
}

const objectAt = (graph: Graph, id: string) => (graph.get(id) ?? graph.observation(id)?.observation) as unknown as Doc | undefined;

export interface PrincipalStateInput {
  principalId?: string;
  principalName: string;
  username?: string;
  stateName: string;
  roleRefs: string[];
  authSchemeRef?: string;
  workflowRef?: string;
  /** Interfaces with an explicit applicableStateRefs list that should include the new State. */
  interfaces: string[];
}

/**
 * A Principal and its State in one step (plan 6, item 4), wiring roleRefs,
 * principalRef, authSchemeRef and establishedBy. With `principalId`, only the State is created.
 */
export function principalAndState(graph: Graph, input: PrincipalStateInput): { changes: Changeset; stateId: string; principalId: string } {
  const changes = new Changeset(graph);
  let principalId = input.principalId;
  if (!principalId) {
    const principal = newDocument(graph, "principal", { name: input.principalName, ...(input.username ? { username: input.username } : {}), ...(input.roleRefs.length ? { roleRefs: input.roleRefs } : {}) });
    changes.add(principal);
    principalId = String(principal.id);
  }
  const state = newDocument(graph, "state", {
    name: input.stateName,
    principalRef: principalId,
    ...(input.roleRefs.length ? { roleRefs: input.roleRefs } : {}),
    ...(input.authSchemeRef ? { authSchemeRef: input.authSchemeRef } : {}),
    ...(input.workflowRef ? { establishedBy: { workflowRef: input.workflowRef } } : {}),
  });
  changes.add(state);
  for (const ifc of input.interfaces) changes.update(ifc, (d) => (d.applicableStateRefs = [...((d.applicableStateRefs as string[] | undefined) ?? []), state.id]));
  return { changes, stateId: String(state.id), principalId };
}

/** Where an object lives: its stored document and the path to it inside (empty unless it is an Observation). */
export function locate(graph: Graph, id: string): { ownerId: string; prefix: Array<string | number> } {
  if (graph.get(id)) return { ownerId: id, prefix: [] };
  const obs = graph.observation(id);
  if (!obs) throw new Error(`${id} is not in this application`);
  return { ownerId: obs.interaction.id, prefix: ["observations", obs.interaction.observations!.indexOf(obs.observation)] };
}
