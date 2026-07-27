import type {
  Interaction,
  Observation,
  State,
  TargetScope,
} from "@wasms/rest-transformer";

export interface Reference {
  id: string;
  uri?: string;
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

export interface WasmsInteraction extends Interaction {
  observations?: Observation[];
  preconditions?: Record<string, unknown>;
}

export interface WasmsInterface {
  id: string;
  name: string;
  description: string;
  targetScopeRef: string;
  form?: {
    id: string;
    formType: string;
    description: string;
  };
  stateRefs?: Reference[];
  interactions?: WasmsInteraction[];
}

export interface WasmsApplication {
  id: string;
  name: string;
  description: string;
  targetScopes: TargetScope[];
  interfaces: WasmsInterface[];
  states?: State[];
  roles?: Role[];
  principals?: Principal[];
  dataModel?: {
    id: string;
    description: string;
    entities?: Array<{
      id: string;
      name: string;
      description: string;
      fields?: Array<{
        id: string;
        name: string;
        description: string;
        dataType: string;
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
      subtitle: iface.form?.formType.toUpperCase() ?? "Referenced Form",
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

  application.states?.forEach((state, index) => {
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
  return application.states?.find((state) => state.id === id);
}

export function findTarget(application: WasmsApplication, id: string) {
  return application.targetScopes.find((target) => target.id === id);
}

export function findInterfaceForInteraction(application: WasmsApplication, interactionId: string) {
  return application.interfaces.find(({ interactions = [] }) =>
    interactions.some(({ id }) => id === interactionId),
  );
}
