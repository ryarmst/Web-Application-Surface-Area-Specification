import { WASMS_VERSION } from "@wasms/core";
import { LayoutPanelTop, Moon, Pencil, Plus, Radio, Redo2, Save, Search, Sun, Undo2 } from "lucide-react";
import { useMemo } from "react";
import { exportApp, openCapture, save, switchToEditMode } from "../actions/commands";
import { openCreate, openPrincipalState } from "../dialogs/lazy";
import { TYPE_META } from "../design/objectTypes";
import { CREATABLE } from "../model/edit";
import { openPalette } from "../actions/paletteStore";
import { Menu, type MenuItem } from "../components/Menu";
import { appHref, formatRoute, navigate, type AppView, type Route } from "../routing";
import { explorerStore, useExplorer } from "../store/explorer";
import { countQuestions } from "../views/review/model";
import { PRESETS, layoutStore, useLayout, viewLayout, type PresetName } from "../store/layout";

export const VIEW_TABS: Array<{ view: AppView; label: string; key: string }> = [
  { view: "surface", label: "Surface", key: "s" },
  { view: "graph", label: "Graph", key: "g" },
  { view: "workflows", label: "Workflows", key: "w" },
  { view: "matrix", label: "Matrix", key: "m" },
  { view: "composer", label: "Composer", key: "c" },
  { view: "validator", label: "Validator", key: "v" },
  { view: "review", label: "Review", key: "r" },
];

const SPLITTABLE: AppView[] = ["surface", "graph", "matrix", "validator"];

export function TopBar({ route }: { route: Route }) {
  const apps = useExplorer((s) => s.apps);
  const app = useExplorer((s) => s.app);
  const errors = useExplorer((s) => s.validation.counts.error);
  const theme = useLayout((s) => s.theme);
  const density = useLayout((s) => s.density);
  const views = useLayout((s) => s.views);
  const composerItems = useLayout((s) => s.composerItems);
  const slug = route.page === "app" ? route.slug : app?.summary.slug;
  const view = route.page === "app" ? route.view : undefined;
  const sel = route.page === "app" || route.page === "glossary" ? route.query.sel : undefined;

  const saved = app && app.summary.slug === slug ? composerItems.filter((i) => i.slug === slug && app.graph.has(i.id)).length : 0;

  const graph = app && app.summary.slug === slug ? app.graph : undefined;
  const questions = useMemo(() => (graph ? countQuestions(graph) : 0), [graph]);

  const layoutItems: Array<MenuItem | "separator"> = [
    ...(Object.keys(PRESETS) as PresetName[]).map((name) => ({
      label: PRESETS[name].label,
      title: PRESETS[name].description,
      disabled: !slug,
      onSelect: () => {
        const target = layoutStore.getState().applyPreset(name);
        if (slug) navigate(appHref(slug, target, [], { sel }));
      },
    })),
    "separator",
  ];
  if (view && view !== "object") {
    const split = viewLayout(views, view).split;
    layoutItems.push(
      ...SPLITTABLE.filter((v) => v !== view).map((v) => ({
        label: `Split with ${VIEW_TABS.find((t) => t.view === v)!.label}`,
        checked: split?.view === v,
        onSelect: () => layoutStore.getState().setSplit(view, split?.view === v ? null : { view: v, ratio: 0.5 }),
      })),
      { label: "No split", checked: !split, onSelect: () => layoutStore.getState().setSplit(view, null) },
      "separator",
      { label: "Reset this view's layout", onSelect: () => layoutStore.getState().reset(view) },
    );
  }
  layoutItems.push(
    { label: "Reset all layouts", onSelect: () => layoutStore.getState().reset() },
    "separator",
    { label: "Compact rows", checked: density === "compact", onSelect: () => layoutStore.getState().setDensity("compact") },
    { label: "Comfortable rows", checked: density === "comfortable", onSelect: () => layoutStore.getState().setDensity("comfortable") },
  );

  return (
    <header className="topbar">
      <a className="brand" href="#/apps" title={`WASMS Explorer · specification ${WASMS_VERSION}`}>
        <span className="brand-mark" aria-hidden="true">W</span>
        <span>WASMS</span>
      </a>
      <select
        className="app-picker"
        aria-label="Application"
        value={slug ?? ""}
        onChange={(event) => event.target.value && navigate(appHref(event.target.value, view && view !== "object" ? view : "surface"))}
      >
        {!slug && <option value="">Choose an application…</option>}
        {(["browser", "server", "store", "bundled"] as const).map((kind) => {
          const list = apps.filter((a) => a.backend === kind);
          if (!list.length) return null;
          return (
            <optgroup key={kind} label={kind === "bundled" ? "Templates" : kind === "browser" ? "In this browser" : kind === "store" ? "Store" : "Workspace folder"}>
              {list.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      {app?.backend.kind === "bundled" && slug === app.summary.slug && <span className="tag">Template</span>}
      <nav aria-label="Views" className="view-tabs">
        <a href="#/apps" className={route.page === "apps" ? "active" : ""} aria-current={route.page === "apps" ? "page" : undefined}>
          Apps
        </a>
        <span className="divider" aria-hidden="true" />
        {VIEW_TABS.map((t) => {
          const active = view === t.view;
          return slug ? (
            <a key={t.view} href={appHref(slug, t.view, [], { sel })} className={active ? "active" : ""} aria-current={active ? "page" : undefined} title={`g ${t.key}`}>
              {t.label}
              {t.view === "validator" && errors > 0 && <span className="tab-count v-error" title={`${errors} errors`}>{errors}</span>}
              {t.view === "composer" && saved > 0 && <span className="tab-count" title={`${saved} saved`}>{saved}</span>}
              {t.view === "review" && questions > 0 && <span className="tab-count" title={`${questions} with a question for a person`}>{questions}</span>}
            </a>
          ) : (
            <span key={t.view} className="disabled" aria-disabled="true">
              {t.label}
            </span>
          );
        })}
        {slug && app?.summary.slug === slug && app.backend.listChangesets && (
          // The review queue of a store-backed application (M5 S2).
          <a href={appHref(slug, "changes", [], { sel })} className={view === "changes" ? "active" : ""} aria-current={view === "changes" ? "page" : undefined}>
            Changes
            {!!app.summary.counts.pending && (
              <span className="tab-count" title={`${app.summary.counts.pending} waiting for review`}>
                {app.summary.counts.pending}
              </span>
            )}
          </a>
        )}
        <a
          href={formatRoute({ page: "glossary", query: sel ? { sel } : {} })}
          className={route.page === "glossary" ? "active" : ""}
          aria-current={route.page === "glossary" ? "page" : undefined}
          title="g l"
        >
          Glossary
        </a>
      </nav>
      <span className="spacer" />
      {app && slug === app.summary.slug && <AuthoringControls />}
      <button className="btn small palette-button" onClick={openPalette} title="Command palette (Ctrl+K or /)">
        <Search size={13} aria-hidden="true" />
        <span>Search</span>
        <kbd>/</kbd>
      </button>
      <Menu icon={<LayoutPanelTop size={15} />} title="Layout" align="right" items={layoutItems} />
      <button
        className="icon-btn"
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        onClick={() => layoutStore.getState().setTheme(theme === "dark" ? "light" : "dark")}
      >
        {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
      </button>
    </header>
  );
}

/** Capture, create, undo, redo and save (plan E2); Edit Mode for templates. */
function AuthoringControls() {
  const readOnly = useExplorer((s) => s.app?.backend.readOnly ?? true);
  const unsaved = useExplorer((s) => s.unsaved.size);
  const undo = useExplorer((s) => s.history.undo.at(-1)?.label);
  const redo = useExplorer((s) => s.history.redo.at(-1)?.label);
  const saveStatus = useExplorer((s) => s.saveStatus);
  const saveError = useExplorer((s) => s.saveError);
  const undoRedo = (
    <>
      <button className="icon-btn" aria-label="Undo" title={undo ? `Undo ${undo} (Ctrl+Z)` : "Nothing to undo"} disabled={!undo} onClick={() => explorerStore().getState().undo()}>
        <Undo2 size={15} />
      </button>
      <button className="icon-btn" aria-label="Redo" title={redo ? `Redo ${redo} (Ctrl+Shift+Z)` : "Nothing to redo"} disabled={!redo} onClick={() => explorerStore().getState().redo()}>
        <Redo2 size={15} />
      </button>
    </>
  );
  if (readOnly) {
    // Nowhere to copy to: no browser storage, or a server holding one application folder.
    if (!explorerStore().getState().workspace.writable) return null;
    return (
      <div className="authoring" role="group" aria-label="Editing">
        <button className="btn small" onClick={() => void switchToEditMode()} title={`Edit your own copy of this template, stored in ${explorerStore().getState().workspace.copyTarget}`}>
          <Pencil size={13} /> Switch to Edit Mode
        </button>
      </div>
    );
  }
  const newItems: Array<MenuItem | "separator"> = [
    { label: "Capture HTTP…", onSelect: openCapture },
    { label: "Principal and State…", onSelect: () => openPrincipalState() },
    "separator",
    ...CREATABLE.map((t): MenuItem => ({ label: `${TYPE_META[t].label}…`, onSelect: () => openCreate(t) })),
    "separator",
    { label: "Export as zip", onSelect: () => void exportApp() },
  ];
  return (
    <div className="authoring" role="group" aria-label="Editing">
      <button className="btn small capture-button" aria-label="Capture" onClick={openCapture} title="Capture a request from Burp, Caido or the browser (Shift+N)">
        <Radio size={13} /> <span>Capture</span>
      </button>
      <Menu icon={<Plus size={15} />} title="New" items={newItems} align="right" />
      {undoRedo}
      <button
        className={`btn small save${unsaved ? " primary" : ""}${saveStatus === "error" ? " danger" : ""}`}
        disabled={!unsaved || saveStatus === "saving"}
        onClick={() => void save()}
        title={saveStatus === "error" ? saveError : unsaved ? `Save ${unsaved} changed ${unsaved === 1 ? "document" : "documents"} (Ctrl+S)` : "Everything is saved"}
      >
        <Save size={13} /> {saveStatus === "saving" ? "Saving…" : unsaved ? `Save ${unsaved}` : "Saved"}
      </button>
    </div>
  );
}
