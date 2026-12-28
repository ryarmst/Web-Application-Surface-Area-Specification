import { exportPathFor, scopeOf, typeOfId, type Finding, type Graph, type Interaction } from "@wasms/core";
import { openAddObservation, openAddParameter, openCreate, openDelete, openEvidenceDiff, openPrincipalState, openRaiseFinding, openRecordTechnology } from "../dialogs/lazy";
import { setField } from "../editors/fields";
import { FINDING_STATUS, type Doc } from "../model/edit";
import { evidenceRefs } from "../model/vocab";
import { objectOf } from "../model/describe";
import { explorerStore } from "../store/explorer";
import { chosenEngagement } from "../store/engagement";
import { layoutStore } from "../store/layout";
import { appHref, formatRoute, navigate } from "../routing";
import { COMPOSABLE, composeRequest } from "../views/composer/compose";
import { sendToComposer } from "../views/composer/saved";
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
  return composeRequest(graph, { interaction, observationId })?.curl;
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
    out.push({ id: "compose", label: "Send to Composer", run: () => sendToComposer(slug, id), primary: true });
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
  // The graph's views of one object, and its lenses (plan E5).
  if (type === "state") {
    out.push({ id: "auth-chain", label: "Trace auth chain", run: () => go("graph", [], { chain: id }) });
    out.push({ id: "authz-lens", label: "Show authorization lens", run: () => go("graph", [], { lens: "authorization", as: id }) });
  }
  if (type === "authScheme") {
    const state = graph.all("state").find((s) => (s as { authSchemeRef?: string }).authSchemeRef === id);
    if (state) out.push({ id: "auth-chain", label: "Trace auth chain", run: () => go("graph", [], { chain: state.id }) });
  }
  if (type === "workflow") {
    out.push({ id: "edit-workflow", label: "Open in Workflows", run: () => go("workflows", [id]), primary: true });
    out.push({ id: "sequence", label: "Show as sequence", run: () => go("graph", [], { seq: id }) });
    out.push({ id: "workflow-lens", label: "Show its Interactions in the graph", run: () => go("graph", [], { lens: "workflow", wf: id }) });
  }
  if (type === "shape") out.push({ id: "data-flow", label: "Show data flow", run: () => go("graph", [], { flow: id }) });
  if (obs) out.push({ id: "interaction", label: "Show its Interaction", run: () => select(obs.interaction.id) });
  if (type === "interface" || type === "targetScope") {
    out.push({ id: "surface", label: "Show its Interactions in the table", run: () => go("surface", [], { [type === "interface" ? "interface" : "scope"]: id }) });
  }
  if (type === "technology") {
    out.push({ id: "surface", label: "Show its Interactions in the table", run: () => go("surface", [], { technology: id }), primary: true });
  }
  if (type === "engagement") {
    const chosen = layoutStore.getState().engagements[slug] === id;
    out.push({ id: "use-engagement", label: chosen ? "Stop using this scope" : "Use this scope", run: () => layoutStore.getState().chooseEngagement(slug, chosen ? undefined : id), primary: true });
  }
  if (type === "finding") {
    const first = (objectOf(graph, id)?.targetRefs as string[] | undefined)?.[0];
    if (first) out.push({ id: "target", label: "Show first target", run: () => select(first) });
  }
  const writable = ctx.writable ?? !(explorerStore().getState().app?.backend.readOnly ?? true);
  if (writable) out.push(...writingActions(graph, id, slug));
  out.push(
    { id: "expand", label: "Open expanded view", run: () => go("object", [id]), hint: "e" },
    { id: "validator", label: "Show in validator", run: () => go("validator") },
    { id: "glossary", label: "Look up its type in the Glossary", run: () => navigate(formatRoute({ page: "glossary", term: `type.${type}`, query: { sel: id } })) },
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
function writingActions(graph: Graph, id: string, slug: string): Action[] {
  const type = typeOfId(id);
  const out: Action[] = [];
  const obs = graph.observation(id);
  if (type === "interaction") {
    const interaction = graph.get(id) as Interaction;
    out.push({ id: "add-observation", label: "Add Observation…", run: () => openAddObservation(id) });
    if (interaction.protocol === "rest" || interaction.protocol === "document") out.push({ id: "add-parameter", label: "Add parameter…", run: () => openAddParameter(id) });
    if ((interaction.observations ?? []).filter((o) => evidenceRefs(o as unknown as Doc).length).length >= 2) out.push({ id: "compare", label: "Compare evidence…", run: () => openEvidenceDiff(id) });
    out.push({ id: "raise-finding", label: "Raise Finding…", run: () => openRaiseFinding(id) });
    out.push({ id: "record-technology", label: "Record Technology…", run: () => openRecordTechnology({ seenAt: id }) });
    const engagement = chosenEngagement(graph, slug);
    if (engagement && scopeOf(graph, engagement, interaction).inScope) {
      const rules = [...(engagement.outOfScope ?? []), { interactionRefs: [id] }];
      out.push({ id: "out-of-scope", label: `Put out of scope for ${engagement.name}`, run: () => void setField(engagement.id, ["outOfScope"], rules, "Put out of scope") });
    }
  }
  if (obs) {
    out.push({ id: "compare", label: "Compare evidence with…", run: () => openEvidenceDiff(obs.interaction.id, id) });
    out.push({ id: "raise-finding", label: "Raise Finding…", run: () => openRaiseFinding(id) });
    out.push({ id: "record-technology", label: "Record Technology…", run: () => openRecordTechnology({ seenAt: id }) });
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
