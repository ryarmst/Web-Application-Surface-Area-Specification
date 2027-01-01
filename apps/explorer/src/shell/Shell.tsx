import { ListTree, PanelRightOpen } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { Inspector } from "../panes/inspector/Inspector";
import { ModelExplorer } from "../panes/explorer/ModelExplorer";
import { useExplorer } from "../store/explorer";
import { appHref, navigate, type AppView, type Route } from "../routing";
import { layoutStore, useLayout, useNarrow, viewLayout, type PaneId, type PaneLayout } from "../store/layout";
import { ViewHost } from "../views/ViewHost";
import { DetachedRail, Pane } from "./Pane";
import { closePopout, openPopout } from "./popout";

const PANES: Record<PaneId, { title: string; icon: ReactNode; body: () => ReactNode }> = {
  explorer: { title: "Model", icon: <ListTree size={14} />, body: () => <ModelExplorer /> },
  inspector: { title: "Inspector", icon: <PanelRightOpen size={14} />, body: () => <Inspector /> },
};

/** Typing in a field should never trigger a pane shortcut. */
export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** A modal (a dialog or the command palette) is open: the page behind it takes no shortcuts. */
export const modalOpen = () => !!document.querySelector('[role="dialog"][aria-modal="true"]');

/** Single-key shortcuts are off while typing and while a modal is open. */
export const shortcutsBlocked = (target: EventTarget | null) => isTyping(target) || modalOpen();

/**
 * The three-pane workbench (plan 4.1): Model Explorer, the active view (with an
 * optional split), and the Inspector. Each view keeps its own pane layout.
 */
export function Shell({ route }: { route: Extract<Route, { page: "app" }> }) {
  const view = route.view;
  const views = useLayout((s) => s.views);
  const detached = useLayout((s) => s.detached);
  useNarrow();
  const graph = useExplorer((s) => s.app?.graph);
  const layout = viewLayout(views, view);
  const update = (id: PaneId, change: Partial<PaneLayout>) => layoutStore.getState().updatePane(view, id, change);

  // [ and ] cycle the side panes between open and collapsed; f focuses the selection in the graph
  // and e opens its expanded view, from any view (plan Section 6, item 5).
  const sel = route.query.sel;
  const depth = route.view === "graph" ? route.query.depth : undefined;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || shortcutsBlocked(event.target)) return;
      if ((event.key === "f" || event.key === "e") && sel) {
        event.preventDefault();
        if (event.key === "f") navigate(appHref(route.slug, "graph", [], { sel, focus: sel, depth }));
        else navigate(appHref(route.slug, "object", [sel], { sel }));
        return;
      }
      const id: PaneId | undefined = event.key === "[" ? "explorer" : event.key === "]" ? "inspector" : undefined;
      if (!id) return;
      const current = viewLayout(layoutStore.getState().views, view).panes[id];
      layoutStore.getState().updatePane(view, id, { mode: current.mode === "open" ? "rail" : "open" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, sel, depth, route.slug]);

  const renderPane = (id: PaneId) => {
    const p = layout.panes[id];
    const meta = PANES[id];
    if (p.mode === "hidden") return null;
    if (detached.includes(id))
      return (
        <DetachedRail
          key={id}
          title={meta.title}
          dock={p.dock}
          onReattach={() => {
            closePopout(id);
            layoutStore.getState().setDetached(id, false);
          }}
        />
      );
    return (
      <Pane
        key={id}
        id={id}
        title={meta.title}
        icon={meta.icon}
        layout={p}
        onChange={(change) => update(id, change)}
        onDetach={() => {
          if (openPopout(id)) layoutStore.getState().setDetached(id, true);
        }}
      >
        <ErrorBoundary what={`The ${meta.title} pane`} retry={[graph, route]}>
          {meta.body()}
        </ErrorBoundary>
      </Pane>
    );
  };

  const ids: PaneId[] = ["explorer", "inspector"];
  const on = (dock: string) => ids.filter((id) => layout.panes[id].dock === dock);
  const hidden = ids.filter((id) => layout.panes[id].mode === "hidden");

  return (
    <div className="workbench">
      {on("left").map(renderPane)}
      <div className="center">
        {hidden.length > 0 && (
          <div className="hidden-panes" role="toolbar" aria-label="Hidden panes">
            {hidden.map((id) => (
              <button key={id} className="btn small" onClick={() => update(id, { mode: "open" })}>
                Show {PANES[id].title}
              </button>
            ))}
          </div>
        )}
        <SplitViews route={route} split={layout.split} />
        {on("bottom").map(renderPane)}
      </div>
      {on("right").map(renderPane)}
    </div>
  );
}

function SplitViews({ route, split }: { route: Extract<Route, { page: "app" }>; split: { view: AppView; ratio: number } | null }) {
  const ref = useRef<HTMLDivElement>(null);
  if (!split) {
    return (
      <main className="view-area" aria-label="Active view">
        <ViewHost route={route} />
      </main>
    );
  }
  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = ref.current!.getBoundingClientRect();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    let ratio = split.ratio;
    const move = (e: PointerEvent) => {
      ratio = Math.min(0.85, Math.max(0.15, (e.clientY - box.top) / box.height));
      ref.current!.style.setProperty("--split", String(ratio));
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      layoutStore.getState().setSplit(route.view, { ...split, ratio });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  return (
    <div className="split" ref={ref} style={{ "--split": String(split.ratio) } as React.CSSProperties}>
      <main className="view-area" aria-label="Active view">
        <ViewHost route={route} />
      </main>
      <div className="split-handle" role="separator" aria-orientation="horizontal" aria-label="Resize split" onPointerDown={startDrag} />
      <section className="view-area secondary" aria-label="Second view">
        <ViewHost route={{ ...route, view: split.view, args: [] }} />
      </section>
    </div>
  );
}
