import type {
  Interaction,
  Observation,
  State,
  TargetScope,
} from "@wasms/rest-transformer";

export interface Reference {
  id: string;
  uri?: string;
  description?: string;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  entitlements?: string[];
}

export interface Principal {
  id: string;
  name: string;
  description: string;
  username?: string;
  roleRefs?: string[];
  credential?: {
    type?: string;
    secretRef?: string;
  };
}

export interface Shape {
  id: string;
  name?: string;
  description: string;
  kind: string;
  semantic?: string;
  tracking?: "essential" | "secret" | "ignore";
}

export interface WasmsInteraction extends Interaction {
  observations?: Observation[];
  preconditions?: Record<string, unknown>;
}

export interface WasmsInterface {
  id: string;
  name: string;
  description: string;
  targetScopeRef: string;
  formType: string;
  formConfig?: Record<string, unknown>;
  stateRefs?: Reference[];
  interactionRefs?: Reference[];
  interactions?: WasmsInteraction[];
}

export interface WasmsApplicationDocument {
  id: string;
  name: string;
  description: string;
  targetScopeRefs: Reference[];
  interfaceRefs: Reference[];
  dataModelRef?: Reference;
  shapeRefs?: Reference[];
  stateRefs?: Reference[];
  roleRefs?: Reference[];
  principalRefs?: Reference[];
  workflowRefs?: Reference[];
  findingRefs?: Reference[];
  technologies?: Reference[];
}

/** Resolved in-memory view used by the explorer UI. */
export interface WasmsApplication {
  id: string;
  name: string;
  description: string;
  targetScopes: TargetScope[];
  interfaces: WasmsInterface[];
  states: State[];
  roles: Role[];
  principals: Principal[];
  shapes: Shape[];
  dataModel?: {
    id: string;
    description: string;
    entities?: Array<{
      id: string;
      name: string;
      description: string;
      fields?: Array<{
        name: string;
        description?: string;
        shapeRef: string;
      }>;
    }>;
  };
}

export interface GraphNode {
  id: string;
  label: string;
  kind: "application" | "target" | "interface" | "interaction" | "state";
  subtitle: string;
  x: number;
  y: number;
  data: unknown;
}

export interface GraphEdge {
  from: string;
  to: string;
}

type JsonObject = Record<string, unknown> & { id?: string };

export class GraphResolveError extends Error {}

function asObject(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GraphResolveError(`${label} is not a JSON object.`);
  }
  return value as JsonObject;
}

function requireId(obj: JsonObject, label: string): string {
  if (typeof obj.id !== "string" || !obj.id) {
    throw new GraphResolveError(`${label} is missing an id.`);
  }
  return obj.id;
}

export function indexDocuments(documents: unknown[]): Map<string, JsonObject> {
  const byId = new Map<string, JsonObject>();
  for (const document of documents) {
    const obj = asObject(document, "Graph document");
    const id = requireId(obj, "Graph document");
    if (byId.has(id)) {
      throw new GraphResolveError(`Duplicate object id ${id}.`);
    }
    byId.set(id, obj);
  }
  return byId;
}

function resolveRef<T extends JsonObject>(
  byId: Map<string, JsonObject>,
  ref: Reference | undefined,
  label: string,
): T {
  if (!ref?.id) throw new GraphResolveError(`${label} is missing a Reference id.`);
  const obj = byId.get(ref.id);
  if (!obj) throw new GraphResolveError(`Unresolved reference ${ref.id} (${label}).`);
  return obj as T;
}

function resolveRefs<T extends JsonObject>(
  byId: Map<string, JsonObject>,
  refs: Reference[] | undefined,
  label: string,
): T[] {
  return (refs ?? []).map((ref, index) => resolveRef<T>(byId, ref, `${label}[${index}]`));
}

export function resolveApplicationGraph(documents: unknown[]): WasmsApplication {
  const byId = indexDocuments(documents);
  const applications = [...byId.values()].filter((doc) =>
    Array.isArray(doc.targetScopeRefs) && Array.isArray(doc.interfaceRefs),
  );
  if (applications.length !== 1) {
    throw new GraphResolveError(
      `Expected exactly one Application document with targetScopeRefs and interfaceRefs; found ${applications.length}.`,
    );
  }
  const app = applications[0]! as unknown as WasmsApplicationDocument;

  const targetScopes = resolveRefs<TargetScope & JsonObject>(byId, app.targetScopeRefs, "targetScopeRefs");
  const states = resolveRefs<State & JsonObject>(byId, app.stateRefs, "stateRefs");
  const roles = resolveRefs<Role & JsonObject>(byId, app.roleRefs, "roleRefs");
  const principals = resolveRefs<Principal & JsonObject>(byId, app.principalRefs, "principalRefs");
  const shapes = resolveRefs<Shape & JsonObject>(byId, app.shapeRefs, "shapeRefs");

  let dataModel: WasmsApplication["dataModel"];
  if (app.dataModelRef) {
    const model = resolveRef<JsonObject>(byId, app.dataModelRef, "dataModelRef");
    const entityRefs = (model.entityRefs as Reference[] | undefined) ?? [];
    dataModel = {
      id: requireId(model, "Data Model"),
      description: String(model.description ?? ""),
      entities: resolveRefs(byId, entityRefs, "entityRefs").map((entity) => ({
        id: requireId(entity, "Entity"),
        name: String(entity.name ?? ""),
        description: String(entity.description ?? ""),
        fields: Array.isArray(entity.fields)
          ? (entity.fields as Array<{ name: string; description?: string; shapeRef: string }>)
          : [],
      })),
    };
  }

  const interfaces = resolveRefs<JsonObject>(byId, app.interfaceRefs, "interfaceRefs").map((iface) => {
    const interactions = resolveRefs<WasmsInteraction & JsonObject>(
      byId,
      iface.interactionRefs as Reference[] | undefined,
      `interactionRefs for ${iface.id}`,
    );
    return {
      id: requireId(iface, "Interface"),
      name: String(iface.name ?? ""),
      description: String(iface.description ?? ""),
      targetScopeRef: String(iface.targetScopeRef ?? ""),
      formType: String(iface.formType ?? ""),
      formConfig: (iface.formConfig as Record<string, unknown> | undefined),
      stateRefs: (iface.stateRefs as Reference[] | undefined) ?? [],
      interactionRefs: (iface.interactionRefs as Reference[] | undefined) ?? [],
      interactions,
    } satisfies WasmsInterface;
  });

  return {
    id: app.id,
    name: app.name,
    description: app.description,
    targetScopes,
    interfaces,
    states,
    roles,
    principals,
    shapes,
    dataModel,
  };
}

export function buildGraph(application: WasmsApplication): {
  nodes: GraphNode[];
  edges: GraphEdge[];
} {
  const nodes: GraphNode[] = [
    {
      id: application.id,
      label: application.name,
      kind: "application",
      subtitle: "Application",
      x: 40,
      y: 220,
      data: application,
    },
  ];
  const edges: GraphEdge[] = [];

  application.targetScopes.forEach((target, index) => {
    nodes.push({
      id: target.id,
      label: target.id.split(":").at(-1) ?? target.id,
      kind: "target",
      subtitle: target.baseUrl ?? "Scope only",
      x: 300,
      y: 45 + index * 105,
      data: target,
    });
    edges.push({ from: application.id, to: target.id });
  });

  application.interfaces.forEach((iface, index) => {
    nodes.push({
      id: iface.id,
      label: iface.name,
      kind: "interface",
      subtitle: iface.formType.toUpperCase(),
      x: 300,
      y: 220 + index * 120,
      data: iface,
    });
    edges.push({ from: application.id, to: iface.id });
    edges.push({ from: iface.id, to: iface.targetScopeRef });

    iface.interactions?.forEach((interaction, interactionIndex) => {
      nodes.push({
        id: interaction.id,
        label: interaction.name ?? interaction.id.split(":").at(-1) ?? interaction.id,
        kind: "interaction",
        subtitle: `${interaction.representation.method} ${interaction.representation.path}`,
        x: 620,
        y: 30 + interactionIndex * 96,
        data: interaction,
      });
      edges.push({ from: iface.id, to: interaction.id });
    });
  });

  application.states.forEach((state, index) => {
    nodes.push({
      id: state.id,
      label: state.name ?? state.id.split(":").at(-1) ?? state.id,
      kind: "state",
      subtitle: state.principalRef ? "Principal State" : "Abstract State",
      x: 940,
      y: 30 + index * 96,
      data: state,
    });
    edges.push({ from: application.id, to: state.id });
  });

  return { nodes, edges };
}

export function findInteraction(application: WasmsApplication, id: string) {
  return application.interfaces.flatMap(({ interactions = [] }) => interactions).find((item) => item.id === id);
}

export function findState(application: WasmsApplication, id: string) {
  return application.states.find((state) => state.id === id);
}

export function findTarget(application: WasmsApplication, id: string) {
  return application.targetScopes.find((target) => target.id === id);
}

export function findShape(application: WasmsApplication, id: string | undefined) {
  return id ? application.shapes.find((shape) => shape.id === id) : undefined;
}

export function findInterfaceForInteraction(application: WasmsApplication, interactionId: string) {
  return application.interfaces.find(({ interactions = [] }) =>
    interactions.some(({ id }) => id === interactionId),
  );
}
