import { exportPathFor, typeOfId, type Finding, type Graph, type Interaction, type State } from "@wasms/core";
import { transformHttpRequest } from "@wasms/rest-transformer";
import { openAddObservation, openAddParameter, openCreate, openDelete, openEvidenceDiff, openPrincipalState, openRaiseFinding } from "../dialogs/lazy";
import { setField } from "../editors/fields";
import { FINDING_STATUS, type Doc } from "../model/edit";
import { evidenceRefs } from "../model/vocab";
import { objectOf } from "../model/describe";
import { explorerStore } from "../store/explorer";
import { appHref, navigate } from "../routing";
import { toCurl } from "./curl";
import { notify } from "./notice";

/**
 * One list of actions per object (plan 5.4), shown in context menus, the
 * graph's hover toolbar, the command palette, table rows and the Model
 * Explorer. Actions that write are hidden while the backend is read-only.
 */
export interface Action {
  id: string;
  label: string;
  run(): void | Promise<void>;
  /** Shown first in hover toolbars. */
  primary?: boolean;
  hint?: string;
}

export interface ActionContext {
  graph: Graph;
  slug: string;
  /** Changes the selection without leaving the current view. */
  select(id: string): void;
  copy?(text: string): Promise<void> | void;
  /** Overrides whether writing actions are offered; by default, when the open application's backend is writable. */
  writable?: boolean;
}

const COMPOSABLE = new Set(["rest", "document"]);

const defaultCopy = (text: string) => navigator.clipboard?.writeText(text);

/** Copies, then confirms in the status bar. */
const copyWith = (copy: (text: string) => Promise<void> | void, what: string) => async (text: string) => {
  try {
    await copy(text);
    notify(`Copied ${what}`);
  } catch {
    notify(`Could not copy ${what}`);
  }
};

/** A cURL command for an Interaction, from an Observation's Inputs when given. Unresolved values stay as placeholders. */
export function curlFor(graph: Graph, interaction: Interaction, observationId?: string): string | undefined {
  if (!COMPOSABLE.has(interaction.protocol)) return undefined;
  const iface = graph.interfaceOf(interaction);
  const targetScope = iface && graph.targetScopeOf(iface);
  if (!targetScope) return undefined;
  const observation = interaction.observations?.find((o) => o.id === observationId);
  const state = observation ? (graph.get(observation.stateRef) as State | undefined) : undefined;
  return toCurl(transformHttpRequest({ targetScope, interaction, observation, state, principals: graph.principals }).request);
}

export function actionsFor(id: string, ctx: ActionContext): Action[] {
  const { graph, slug, select } = ctx;
  const copy = ctx.copy ?? defaultCopy;
  if (!graph.has(id)) return [];
  const type = typeOfId(id);
  const go = (view: Parameters<typeof appHref>[1], args: string[] = [], query: Record<string, string> = {}) => navigate(appHref(slug, view, args, { sel: id, ...query }));
  const out: Action[] = [{ id: "inspect", label: "Inspect", run: () => select(id), primary: true }];

  const obs = graph.observation(id);
  const interaction = type === "interaction" ? (graph.get(id) as Interaction) : obs?.interaction;

  if (interaction && COMPOSABLE.has(interaction.protocol)) {
    out.push({ id: "compose", label: "Compose request", run: () => go("composer", obs ? [interaction.id, id] : [interaction.id]), primary: true });
    // Offered only when the request can be built (its Interface and Target Scope resolve).
    const iface = graph.interfaceOf(interaction);
    if (iface && graph.targetScopeOf(iface)) {
      out.push({
        id: "curl",
        label: "Copy as cURL",
        run: () => {
          const command = curlFor(graph, interaction, obs?.observation.id);
          if (command) return copyWith(copy, "cURL command")(command);
          notify("This request cannot be built");
        },
      });
    }
  }
  out.push({ id: "focus", label: "Focus in graph", run: () => go("graph", [], { focus: obs ? interaction!.id : id }), primary: true, hint: "f" });
  if (type === "interaction" || type === "state") out.push({ id: "matrix", label: "Show in matrix", run: () => go("matrix") });
  if (obs) out.push({ id: "interaction", label: "Show its Interaction", run: () => select(obs.interaction.id) });
  if (type === "interface" || type === "targetScope") {
    out.push({ id: "surface", label: "Show its Interactions in the table", run: () => go("surface", [], { [type === "interface" ? "interface" : "scope"]: id }) });
  }
  if (type === "finding") {
    const first = (objectOf(graph, id)?.targetRefs as string[] | undefined)?.[0];
    if (first) out.push({ id: "target", label: "Show first target", run: () => select(first) });
  }
  const writable = ctx.writable ?? !(explorerStore().getState().app?.backend.readOnly ?? true);
  if (writable) out.push(...writingActions(graph, id));
  out.push(
    { id: "expand", label: "Open expanded view", run: () => go("object", [id]), hint: "e" },
    { id: "validator", label: "Show in validator", run: () => go("validator") },
    { id: "copy-id", label: "Copy id", run: () => copyWith(copy, "id")(id) },
    { id: "copy-json", label: "Copy JSON", run: () => copyWith(copy, "JSON")(JSON.stringify(objectOf(graph, id), null, 2)) },
  );
  const backend = explorerStore().getState().app?.backend;
  if (backend?.openInEditor) {
    // An Observation is stored in its Interaction's file.
    const docId = obs ? obs.interaction.id : id;
    out.push({ id: "open-editor", label: "Open file in editor", run: () => openInEditor(slug, docId) });
  }
  if (writable && type !== "application") out.push({ id: "delete", label: "Delete…", run: () => openDelete([id]), hint: "Del" });
  return out;
}

/** Opens a document's file in the editor `wasms serve` is configured with (plan F4). */
async function openInEditor(slug: string, docId: string): Promise<void> {
  const { app, unsaved } = explorerStore().getState();
  if (!app?.backend.openInEditor) return;
  const file = app.graph.documents.get(docId)?.source ?? exportPathFor(docId);
  try {
    await app.backend.openInEditor(slug, file);
    notify(unsaved.has(docId) ? `Opened ${file}; it does not have your unsaved changes yet` : `Opened ${file}`);
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err));
  }
}

/** Actions that change the model (plan 5.4), per type. */
function writingActions(graph: Graph, id: string): Action[] {
  const type = typeOfId(id);
  const out: Action[] = [];
  const obs = graph.observation(id);
  if (type === "interaction") {
    const interaction = graph.get(id) as Interaction;
    out.push({ id: "add-observation", label: "Add Observation…", run: () => openAddObservation(id) });
    if (interaction.protocol === "rest" || interaction.protocol === "document") out.push({ id: "add-parameter", label: "Add parameter…", run: () => openAddParameter(id) });
    if (interaction.reviewStatus !== "reviewed") out.push({ id: "mark-reviewed", label: "Mark reviewed", run: () => void setField(id, ["reviewStatus"], "reviewed", "Mark reviewed") });
    if ((interaction.observations ?? []).filter((o) => evidenceRefs(o as unknown as Doc).length).length >= 2) out.push({ id: "compare", label: "Compare evidence…", run: () => openEvidenceDiff(id) });
    out.push({ id: "raise-finding", label: "Raise Finding…", run: () => openRaiseFinding(id) });
  }
  if (obs) {
    out.push({ id: "compare", label: "Compare evidence with…", run: () => openEvidenceDiff(obs.interaction.id, id) });
    out.push({ id: "raise-finding", label: "Raise Finding…", run: () => openRaiseFinding(id) });
  }
  if (type === "interface") out.push({ id: "add-interaction", label: "Add Interaction…", run: () => openCreate("interaction", { interfaceRef: id }) });
  if (type === "targetScope") out.push({ id: "add-interface", label: "Add Interface…", run: () => openCreate("interface", { targetScopeRef: id }) });
  if (type === "principal") out.push({ id: "add-state", label: "Create State for this Principal…", run: () => openPrincipalState(id) });
  if (type === "finding") {
    const f = graph.get(id) as Finding;
    const statuses = FINDING_STATUS[f.kind === "vulnerability" ? "vulnerability" : "behavior"] as readonly string[];
    for (const s of statuses) if (s !== f.status) out.push({ id: `status-${s}`, label: `Set status: ${s}`, run: () => void setField(id, ["status"], s, `Set status to ${s}`) });
  }
  return out;
}
