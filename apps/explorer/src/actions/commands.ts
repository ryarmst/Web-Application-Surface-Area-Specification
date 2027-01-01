import { Graph, typeOfId } from "@wasms/core";
import { openCapture, openCreate, openDelete, openPrincipalState, openSaveConflicts } from "../dialogs/lazy";
import { appHref, navigate, parseHash } from "../routing";
import { layoutStore } from "../store/layout";
import { remoteCommand } from "../shell/popout";
import { shortcutsBlocked } from "../shell/Shell";
import type { AppSummary } from "../backends/types";
import { flushEdits } from "../editors/flush";
import { explorerStore } from "../store/explorer";
import { notify } from "./notice";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  run(): void | Promise<void>;
}

export { openCapture };

/** Saves, reporting a refusal (schema errors, read-only) in the status bar. */
export async function save(): Promise<void> {
  flushEdits();
  const state = explorerStore().getState();
  if (!state.unsaved.size) return notify("Everything is saved");
  if (await state.save()) return;
  notify(explorerStore().getState().saveError ?? "Could not save");
  if (explorerStore().getState().conflicts.size) openSaveConflicts();
}

export async function exportApp(): Promise<void> {
  const { app } = explorerStore().getState();
  if (app) notify(await exportApps([app.summary], app.summary.slug));
}

/**
 * Downloads applications as one zip, a folder for each, and describes the
 * result. The open application is exported as shown, with its unsaved changes.
 */
export async function exportApps(summaries: AppSummary[], filename: string): Promise<string> {
  flushEdits();
  const { app, unsaved, workspace } = explorerStore().getState();
  let unsavedChanges = 0;
  let unreadable = 0;
  const sources = [];
  for (const { slug, backend: kind } of summaries) {
    if (app?.summary.slug === slug && app.summary.backend === kind) {
      unsavedChanges = unsaved.size;
      unreadable += app.fileProblems.length;
      sources.push({ slug, backend: app.backend, graph: app.graph, evidence: app.evidence });
      continue;
    }
    const backend = workspace.backend(kind)!;
    const loaded = await backend.loadApp(slug);
    unreadable += loaded.problems?.length ?? 0;
    sources.push({ slug, backend, graph: new Graph(loaded.documents), evidence: loaded.evidence });
  }
  const { download, exportZip } = await import("../export/zip");
  const { blob, files } = await exportZip(sources);
  download(blob, `${filename}.zip`);
  const from = summaries.length > 1 ? ` from ${summaries.length} applications` : "";
  const extra = unsavedChanges ? `, including ${unsavedChanges} unsaved ${unsavedChanges === 1 ? "change" : "changes"}` : "";
  return `Exported ${files.length} files${from}${extra}${unreadable ? `. Left out ${unreadable} unreadable ${unreadable === 1 ? "file" : "files"}` : ""}`;
}

const editCopyKey = (slug: string) => `wasms-explorer-edit-copy:${slug}`;

/**
 * Opens the editable copy of a template in the same view. The first switch makes
 * the copy; later ones return to it while it exists, so edits are not scattered
 * over several copies.
 */
export async function switchToEditMode(): Promise<void> {
  const state = explorerStore().getState();
  const app = state.app;
  if (!app) return;
  const key = editCopyKey(app.summary.slug);
  const earlier = localStorage.getItem(key);
  let summary = state.apps.find((a) => a.slug === earlier && !a.readOnly);
  try {
    if (!summary) {
      summary = await state.copyApp(app.summary.slug);
      // The copy keeps the template's ids, so its Composer list and Engagement carry over.
      const { composerItems, saveComposerItem, engagements, chooseEngagement } = layoutStore.getState();
      chooseEngagement(summary.slug, engagements[app.summary.slug]);
      for (const i of composerItems) if (i.slug === app.summary.slug) saveComposerItem(summary.slug, i.id, i.stateRef);
    }
    localStorage.setItem(key, summary.slug);
  } catch (err) {
    notify(`Could not copy ${app.summary.name}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const route = parseHash(window.location.hash);
  navigate(route.page === "app" ? appHref(summary.slug, route.view, route.args, route.query) : appHref(summary.slug, "surface"));
  notify(`Editing ${summary.name}, stored in ${state.workspace.copyTarget}`);
}

/** Commands for the open application, for the palette (plan 6, item 5). */
export function appCommands(): Command[] {
  const { app, unsaved, history } = explorerStore().getState();
  if (!app) return [];
  const out: Command[] = [];
  if (app.backend.readOnly && explorerStore().getState().workspace.writable) out.push({ id: "copy", label: "Switch to Edit Mode", run: switchToEditMode });
  else {
    out.push(
      { id: "capture", label: "Capture HTTP…", hint: "Shift+N", run: openCapture },
      { id: "new", label: "New object…", hint: "n", run: () => openCreate() },
      { id: "principal-state", label: "New Principal and State…", run: () => openPrincipalState() },
    );
    if (unsaved.size) out.push({ id: "save", label: `Save ${unsaved.size} unsaved ${unsaved.size === 1 ? "change" : "changes"}`, hint: "Ctrl+S", run: save });
    const undo = history.undo.at(-1);
    const redo = history.redo.at(-1);
    if (undo) out.push({ id: "undo", label: `Undo: ${undo.label}`, hint: "Ctrl+Z", run: () => explorerStore().getState().undo() });
    if (redo) out.push({ id: "redo", label: `Redo: ${redo.label}`, hint: "Ctrl+Shift+Z", run: () => explorerStore().getState().redo() });
    if (unsaved.size) out.push({ id: "discard", label: "Discard unsaved changes", run: () => explorerStore().getState().discard() });
  }
  out.push({ id: "export", label: "Export as zip", run: exportApp });
  return out;
}

/**
 * Authoring shortcuts (plan 6, item 5). Ctrl+S always saves; undo and redo
 * leave text fields to the browser. Shift+N opens Quick capture: browsers
 * reserve Ctrl+Shift+N for a private window, so the plan's ⌘⇧N cannot be used.
 */
export function onAuthoringKey(event: KeyboardEvent): void {
  const state = explorerStore().getState();
  if (!state.app) return;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  // A pane window sends these to the main window, which holds the edit history.
  const remote = remoteCommand();
  if (mod && key === "s") {
    event.preventDefault();
    if (event.repeat) return;
    if (remote) {
      flushEdits();
      remote("save");
    } else void save();
    return;
  }
  // Dialogs and the palette handle their own keys.
  if (shortcutsBlocked(event.target)) return;
  if (mod && !event.altKey && (key === "z" || key === "y")) {
    event.preventDefault();
    const command = key === "y" || event.shiftKey ? "redo" : "undo";
    if (remote) remote(command);
    else state[command]();
    return;
  }
  if (mod || event.altKey || state.app.backend.readOnly) return;
  const route = parseHash(window.location.hash);
  const sel = route.page === "app" ? route.query.sel : undefined;
  if (event.key === "N") {
    event.preventDefault();
    openCapture();
  } else if (event.key === "n") {
    event.preventDefault();
    openCreate();
  } else if ((event.key === "Delete" || event.key === "Backspace") && sel && state.app.graph.has(sel) && typeOfId(sel) !== "application") {
    event.preventDefault();
    openDelete([sel]);
  }
}
