import { isId, objectTypeInfo, typeOfId } from "./ids.js";
import { protocolInfo, transportOf } from "./protocols.js";
import type {
  Application,
  AuthScheme,
  Context,
  Control,
  Engagement,
  Entity,
  Finding,
  Interaction,
  Interface,
  ObjectType,
  Observation,
  Principal,
  Role,
  ShapeDocument,
  State,
  TargetScope,
  Technology,
  WasmsDocument,
  Workflow,
} from "./types.js";
import { isDataKey, pointer } from "./walk.js";

/**
 * One typed edge between two objects.
 *
 * - `containment`: a child names its parent (`interfaceRef`, `applicationRef`, …),
 *   or an Observation sits inside its Interaction.
 * - `reference`: any other id-valued field, found the way WASMS-L002 finds them.
 * - `derived`: not written in the documents but implied by them: a Control
 *   applies to an Interaction through `appliesTo` selectors, and an Interface
 *   without `applicableStateRefs` applies to every State.
 */
export interface Reference {
  /** The innermost object holding the reference (an Observation inside an Interaction). */
  from: string;
  /** The stored document the reference is written in. Equal to `from` except for Observations. */
  owner: string;
  to: string;
  /** The field holding the id, e.g. `stateRef` or `targetRefs`. */
  field: string;
  /** JSON Pointer to the value inside `owner`; empty for derived edges. */
  path: string;
  kind: "containment" | "reference" | "derived";
  /** False when `to` names nothing in this graph (a WASMS-L002 error). */
  resolved: boolean;
}

export interface Edges {
  outgoing: Reference[];
  incoming: Reference[];
}

export interface GraphProblem {
  code: string;
  message: string;
  id?: string;
  source?: string;
}

interface DocumentReferences {
  doc: WasmsDocument;
  refs: Array<Omit<Reference, "resolved">>;
  explicit: string[];
}

/** Where a document came from (a file path, an import, the store). */
export interface Sourced<T> {
  doc: T;
  source?: string;
}

/**
 * An in-memory index of one Application's documents. Containment is stored
 * child -> parent only; the graph derives the collections.
 */
export class Graph {
  readonly documents = new Map<string, Sourced<WasmsDocument>>();
  readonly observations = new Map<string, { observation: Observation; interaction: Interaction }>();
  readonly problems: GraphProblem[] = [];
  #index?: { all: Reference[]; outgoing: Map<string, Reference[]>; incoming: Map<string, Reference[]> };
  /** Each document's own references, before resolution, kept for a later graph to reuse. */
  readonly #perDocument = new Map<string, DocumentReferences>();
  /** References taken over from an earlier graph, used once when this graph's index is built. */
  #inherited?: Map<string, DocumentReferences>;
  #byType?: Map<ObjectType, WasmsDocument[]>;

  /**
   * `reuse` names an earlier graph whose documents are treated as immutable: a
   * document object it also holds keeps the references found there, so only
   * changed documents are walked again (the explorer rebuilds the graph on
   * every edit). Without it, every document is walked.
   */
  constructor(docs: Array<WasmsDocument | Sourced<WasmsDocument>> = [], options: { reuse?: Graph } = {}) {
    for (const d of docs) this.add(d);
    // Copy what still applies rather than keeping the earlier graph, so a chain of
    // edits never holds every past graph in memory. An earlier graph whose index was
    // never built passes on what it inherited.
    if (options.reuse) {
      const earlier = options.reuse;
      const inherited = new Map<string, DocumentReferences>();
      for (const [id, { doc }] of this.documents) {
        const found = earlier.#perDocument.get(id) ?? earlier.#inherited?.get(id);
        if (found && found.doc === doc) inherited.set(id, found);
      }
      this.#inherited = inherited;
    }
  }

  add(input: WasmsDocument | Sourced<WasmsDocument>): void {
    const entry: Sourced<WasmsDocument> =
      "doc" in input && !("$schema" in input) ? (input as Sourced<WasmsDocument>) : { doc: input as WasmsDocument };
    const id = (entry.doc as { id?: unknown }).id;
    if (typeof id !== "string") {
      this.problems.push({ code: "missing-id", message: "document has no id", source: entry.source });
      return;
    }
    if (this.documents.has(id)) {
      this.problems.push({ code: "duplicate-id", message: `duplicate id ${id}`, id, source: entry.source });
      return;
    }
    this.documents.set(id, entry);
    this.#index = undefined;
    this.#byType = undefined;
    if (typeOfId(id) === "interaction") {
      const interaction = entry.doc as Interaction;
      for (const observation of interaction.observations ?? []) {
        if (this.observations.has(observation.id) || this.documents.has(observation.id)) {
          this.problems.push({ code: "duplicate-id", message: `duplicate id ${observation.id}`, id: observation.id, source: entry.source });
          continue;
        }
        this.observations.set(observation.id, { observation, interaction });
      }
    }
  }

  get(id: string): WasmsDocument | undefined {
    return this.documents.get(id)?.doc;
  }

  sourceOf(id: string): string | undefined {
    return this.documents.get(id)?.source ?? (this.observations.has(id) ? this.documents.get(this.observations.get(id)!.interaction.id)?.source : undefined);
  }

  has(id: string): boolean {
    return this.documents.has(id) || this.observations.has(id);
  }

  /** Type of whatever an id names, if it exists in this graph. */
  typeOf(id: string): ObjectType | undefined {
    return this.has(id) ? typeOfId(id) : undefined;
  }

  all<T extends WasmsDocument = WasmsDocument>(type?: ObjectType): T[] {
    if (!type) return [...this.documents.values()].map((e) => e.doc as T);
    // Grouped once per graph: per-Interaction helpers ask for the Controls or States many times.
    if (!this.#byType) {
      this.#byType = new Map();
      for (const [id, { doc }] of this.documents) {
        const t = typeOfId(id);
        if (t) (this.#byType.get(t) ?? this.#byType.set(t, []).get(t)!).push(doc);
      }
    }
    return [...((this.#byType.get(type) as T[] | undefined) ?? [])];
  }

  get application(): Application | undefined {
    return this.all<Application>("application")[0];
  }
  get targetScopes(): TargetScope[] {
    return this.all("targetScope");
  }
  get interfaces(): Interface[] {
    return this.all("interface");
  }
  get interactions(): Interaction[] {
    return this.all("interaction");
  }
  get shapes(): ShapeDocument[] {
    return this.all("shape");
  }
  get entities(): Entity[] {
    return this.all("entity");
  }
  get states(): State[] {
    return this.all("state");
  }
  get contexts(): Context[] {
    return this.all("context");
  }
  get roles(): Role[] {
    return this.all("role");
  }
  get principals(): Principal[] {
    return this.all("principal");
  }
  get authSchemes(): AuthScheme[] {
    return this.all("authScheme");
  }
  get workflows(): Workflow[] {
    return this.all("workflow");
  }
  get controls(): Control[] {
    return this.all("control");
  }
  get technologies(): Technology[] {
    return this.all("technology");
  }
  get findings(): Finding[] {
    return this.all("finding");
  }
  get engagements(): Engagement[] {
    return this.all("engagement");
  }

  interactionsOf(interfaceId: string): Interaction[] {
    return this.interactions.filter((i) => i.interfaceRef === interfaceId);
  }

  interfacesOn(targetScopeId: string): Interface[] {
    return this.interfaces.filter((i) => i.targetScopeRef === targetScopeId);
  }

  interfaceOf(interaction: Interaction): Interface | undefined {
    return this.get(interaction.interfaceRef) as Interface | undefined;
  }

  targetScopeOf(iface: Interface): TargetScope | undefined {
    return this.get(iface.targetScopeRef) as TargetScope | undefined;
  }

  observation(id: string): { observation: Observation; interaction: Interaction } | undefined {
    return this.observations.get(id);
  }

  /** States expected as authorization-matrix columns for an Interface. */
  applicableStates(iface: Interface): State[] {
    if (iface.applicableStateRefs?.length) {
      return iface.applicableStateRefs.map((id) => this.get(id)).filter((s): s is State => !!s);
    }
    return this.states;
  }

  /** Controls that apply to an Interaction: selector matches minus explicit exemptions. Controls stack. */
  activeControls(interaction: Interaction): Control[] {
    const iface = this.interfaceOf(interaction);
    const rep = interaction.representation as { path?: string; method?: string };
    const method = effectiveMethod(interaction, iface);
    return this.controls.filter((c) => {
      if (c.exemptions?.some((e) => e.interactionRef === interaction.id)) return false;
      const a = c.appliesTo;
      const hasRefs = !!(a.targetScopeRefs?.length || a.interfaceRefs?.length || a.interactionRefs?.length);
      const refMatch =
        !hasRefs ||
        !!a.interactionRefs?.includes(interaction.id) ||
        (!!iface && !!a.interfaceRefs?.includes(iface.id)) ||
        (!!iface && !!a.targetScopeRefs?.includes(iface.targetScopeRef));
      if (!refMatch) return false;
      if (a.pathPattern) {
        if (!rep.path) return false;
        try {
          if (!new RegExp(a.pathPattern).test(rep.path)) return false;
        } catch {
          return false;
        }
      }
      if (a.methods?.length && (!method || !a.methods.includes(method))) return false;
      return true;
    });
  }

  /** Findings that target an object. */
  findingsFor(id: string): Finding[] {
    return this.findings.filter((f) => (f.targetRefs ?? []).includes(id));
  }

  /** Authorization matrix: for each Interaction, the dispositions observed per State. */
  authzMatrix(): Array<{ interaction: Interaction; cells: Map<string, Array<Observation["disposition"]>> }> {
    return this.interactions.map((interaction) => {
      const cells = new Map<string, Array<Observation["disposition"]>>();
      for (const o of interaction.observations ?? []) {
        const list = cells.get(o.stateRef) ?? [];
        list.push(o.disposition);
        cells.set(o.stateRef, list);
      }
      return { interaction, cells };
    });
  }

  /** Every typed edge in the graph. Computed once and cached until the next `add`. */
  references(): Reference[] {
    return this.#referenceIndex().all;
  }

  /** Edges leaving and entering one object. Observations count as their own objects. */
  edgesOf(id: string): Edges {
    const index = this.#referenceIndex();
    return { outgoing: index.outgoing.get(id) ?? [], incoming: index.incoming.get(id) ?? [] };
  }

  /** References one document makes, found by walking it; `resolved` is filled in per graph. */
  #walk(owner: string, doc: WasmsDocument): DocumentReferences {
    const previous = this.#inherited?.get(owner);
    if (previous && previous.doc === doc) return previous;
    const refs: Array<Omit<Reference, "resolved">> = [];
    const explicit: string[] = [];
    const type = typeOfId(owner);
    const parentRef = type ? objectTypeInfo(type).parentRef : undefined;
    const visit = (value: unknown, path: string[], from: string): void => {
      const key = path.at(-1);
      if (isDataKey(key)) return;
      if (typeof value === "string") {
        if (key === "id" || !isId(value)) return;
        const field = fieldOf(path);
        const kind = from === owner && path.length === 1 && key === parentRef ? "containment" : "reference";
        refs.push({ from, owner, to: value, field, path: pointer(path), kind });
        // Keyed by top-level field, so a Control naming an Interaction in `bypasses` still gets its derived `appliesTo` edge.
        explicit.push(`${from}|${value}|${path[0]}`);
      } else if (Array.isArray(value)) {
        value.forEach((v, i) => visit(v, [...path, String(i)], from));
      } else if (value && typeof value === "object") {
        const nestedId = (value as { id?: unknown }).id;
        const inner = path.length && isId(nestedId) ? nestedId : from;
        if (inner !== from) refs.push({ from: inner, owner, to: owner, field: fieldOf(path), path: pointer(path), kind: "containment" });
        for (const [k, v] of Object.entries(value)) visit(v, [...path, k], inner);
      }
    };
    visit(doc, [], owner);
    return { doc, refs, explicit };
  }

  #referenceIndex() {
    if (this.#index) return this.#index;
    const all: Reference[] = [];
    const explicit = new Set<string>();
    for (const [owner, { doc }] of this.documents) {
      const found = this.#walk(owner, doc);
      this.#perDocument.set(owner, found);
      for (const r of found.refs) all.push({ ...r, resolved: r.kind === "containment" && r.to === owner ? true : this.has(r.to) });
      for (const e of found.explicit) explicit.add(e);
    }
    this.#inherited = undefined;
    const derived = (from: string, to: string, field: string) => {
      if (!explicit.has(`${from}|${to}|${field}`)) all.push({ from, owner: from, to, field, path: "", kind: "derived", resolved: true });
    };
    if (this.controls.length) for (const interaction of this.interactions) for (const c of this.activeControls(interaction)) derived(c.id, interaction.id, "appliesTo");
    const states = this.states;
    for (const iface of this.interfaces) if (!iface.applicableStateRefs?.length) for (const s of states) derived(iface.id, s.id, "applicableStateRefs");
    const outgoing = new Map<string, Reference[]>();
    const incoming = new Map<string, Reference[]>();
    for (const r of all) {
      (outgoing.get(r.from) ?? outgoing.set(r.from, []).get(r.from)!).push(r);
      (incoming.get(r.to) ?? incoming.set(r.to, []).get(r.to)!).push(r);
    }
    return (this.#index = { all, outgoing, incoming });
  }

  /** Every place a standalone Shape is used, for data-flow views. */
  shapeUsages(shapeId: string): Array<{ id: string; where: string }> {
    const usages: Array<{ id: string; where: string }> = [];
    const visit = (value: unknown, owner: string, path: string) => {
      if (Array.isArray(value)) value.forEach((v, i) => visit(v, owner, `${path}/${i}`));
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          if (isDataKey(k)) continue;
          if ((k === "shapeRef" && v === shapeId) || (k === "shapeRefs" && Array.isArray(v) && v.includes(shapeId))) {
            usages.push({ id: owner, where: path || "/" });
          }
          visit(v, owner, `${path}/${k}`);
        }
      }
    };
    for (const [id, { doc }] of this.documents) if (id !== shapeId) visit(doc, id, "");
    return usages;
  }
}

/** The last non-index segment of a path: `targetRefs` for `/targetRefs/2`. */
function fieldOf(path: string[]): string {
  for (let i = path.length - 1; i >= 0; i--) if (!/^\d+$/.test(path[i]!)) return path[i]!;
  return "";
}

/**
 * The HTTP method an Interaction is sent with. SOAP is always POST; GraphQL over
 * HTTP defaults to POST; WebSocket messages have none.
 */
export function effectiveMethod(interaction: Pick<Interaction, "protocol" | "representation">, iface?: Pick<Interface, "transport">): string | undefined {
  const rep = interaction.representation as { method?: string };
  // Only a request over HTTP has a method (registry/protocols.json gives each protocol's transport).
  if (protocolInfo(interaction.protocol) && transportOf(interaction, iface) !== "http") return undefined;
  switch (interaction.protocol) {
    case "soap":
      return "POST";
    case "graphql":
      return rep.method ?? "POST";
    default:
      return rep.method;
  }
}
