import { typeOfId } from "./ids.js";
import type {
  Application,
  AuthScheme,
  Context,
  Control,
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
  WasmsDocument,
  Workflow,
} from "./types.js";

export interface GraphProblem {
  code: string;
  message: string;
  id?: string;
  source?: string;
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

  constructor(docs: Array<WasmsDocument | Sourced<WasmsDocument>> = []) {
    for (const d of docs) this.add(d);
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
    const out: T[] = [];
    for (const [id, { doc }] of this.documents) if (!type || typeOfId(id) === type) out.push(doc as T);
    return out;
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
  get findings(): Finding[] {
    return this.all("finding");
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
    const method = effectiveMethod(interaction);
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
    return this.findings.filter((f) => f.targetRefs.includes(id));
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

  /** Every place a standalone Shape is used, for data-flow views. */
  shapeUsages(shapeId: string): Array<{ id: string; where: string }> {
    const usages: Array<{ id: string; where: string }> = [];
    const visit = (value: unknown, owner: string, path: string) => {
      if (Array.isArray(value)) value.forEach((v, i) => visit(v, owner, `${path}/${i}`));
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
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

/**
 * The HTTP method an Interaction is sent with. SOAP is always POST; GraphQL over
 * HTTP defaults to POST; WebSocket messages have none.
 */
export function effectiveMethod(interaction: Pick<Interaction, "protocol" | "representation">): string | undefined {
  const rep = interaction.representation as { method?: string; transport?: string };
  switch (interaction.protocol) {
    case "soap":
      return "POST";
    case "graphql":
      return rep.transport === "websocket" ? undefined : (rep.method ?? "POST");
    case "websocket":
      return undefined;
    default:
      return rep.method;
  }
}
