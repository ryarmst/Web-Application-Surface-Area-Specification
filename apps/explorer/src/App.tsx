import { useEffect } from "react";
import { CommandPalette } from "./actions/CommandPalette";
import { onAuthoringKey, save } from "./actions/commands";
import { DialogHost } from "./components/Dialog";
import { ContextMenuHost } from "./actions/ContextMenu";
import { EmptyState } from "./components/objects";
import { ModelExplorer } from "./panes/explorer/ModelExplorer";
import { Inspector } from "./panes/inspector/Inspector";
import { launchingExternal } from "./backends/server";
import { appHref, formatRoute, navigate, useRoute, type Route } from "./routing";
import { shortcutsBlocked, Shell } from "./shell/Shell";
import { StatusBar } from "./shell/StatusBar";
import { syncChanges, syncRoutes } from "./shell/popout";
import { TopBar, VIEW_TABS } from "./shell/TopBar";
import { explorerStore, useExplorer } from "./store/explorer";
import { layoutStore, useLayout, type PaneId } from "./store/layout";
import { AppsView } from "./views/apps/AppsView";
import { sendToComposer } from "./views/composer/saved";
import { GlossaryHover } from "./components/GlossaryHover";
import { GlossaryView } from "./views/glossary/GlossaryView";

const LAST_APP = "wasms-explorer-last-app";

/** Applies the theme and density to the document. */
function useAppearance() {
  const theme = useLayout((s) => s.theme);
  const density = useLayout((s) => s.density);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = density;
  }, [theme, density]);
}

/** Opens the application named in the route; remembers it for the next visit. */
function useRouteApp(route: Route) {
  const openApp = useExplorer((s) => s.openApp);
  const slug = route.page === "app" ? route.slug : undefined;
  useEffect(() => {
    if (!slug) return;
    localStorage.setItem(LAST_APP, slug);
    void openApp(slug);
  }, [slug, openApp]);
}

/** g then a letter switches view (plan 6, item 5). */
function useViewKeys(route: Route) {
  useEffect(() => {
    let pending = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || shortcutsBlocked(event.target)) return;
      if (event.key === "g") {
        pending = event.timeStamp;
        return;
      }
      if (!pending || event.timeStamp - pending > 1000) return;
      pending = 0;
      const sel = route.page === "app" || route.page === "glossary" ? route.query.sel : undefined;
      const slug = route.page === "app" ? route.slug : localStorage.getItem(LAST_APP);
      if (event.key === "a") navigate("#/apps");
      else if (event.key === "l") navigate(formatRoute({ page: "glossary", query: sel ? { sel } : {} }));
      else {
        const tab = VIEW_TABS.find((t) => t.key === event.key);
        if (tab && slug) navigate(appHref(slug, tab.view, [], { sel }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [route]);
}

/**
 * While any pane is open in another window, mirror the route to it, whatever
 * the view. The window reports when it closes.
 */
function usePopoutSync() {
  const anyDetached = useLayout((s) => s.detached.length > 0);
  useEffect(() => {
    if (!anyDetached) return;
    const routes = syncRoutes((pane) => layoutStore.getState().setDetached(pane as PaneId, false));
    const changes = syncChanges(explorerStore(), true, (command) => {
      if (command === "save") void save();
      else if (command === "undo") explorerStore().getState().undo();
      else explorerStore().getState().redo();
    }, sendToComposer);
    return () => {
      routes();
      changes();
    };
  }, [anyDetached]);
}

/** Save, undo, capture and delete keys; a warning before leaving with unsaved changes. */
function useAuthoring() {
  const unsaved = useExplorer((s) => s.unsaved.size > 0);
  useEffect(() => {
    window.addEventListener("keydown", onAuthoringKey);
    return () => window.removeEventListener("keydown", onAuthoringKey);
  }, []);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      // Opening a file in an editor (vscode://) does not leave the page.
      if (!launchingExternal()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
}

export default function App() {
  const route = useRoute();
  usePopoutSync();
  useAuthoring();
  const refreshApps = useExplorer((s) => s.refreshApps);
  const appStatus = useExplorer((s) => s.appStatus);
  const appError = useExplorer((s) => s.appError);
  useAppearance();
  useRouteApp(route);
  useViewKeys(route);

  useEffect(() => {
    void refreshApps().then((apps) => {
      if (window.location.hash && window.location.hash !== "#/") return;
      const last = localStorage.getItem(LAST_APP);
      // Under wasms serve, the workspace's own applications come before the bundled examples.
      const start = apps.find((a) => a.slug === last) ?? apps.find((a) => a.backend === "server" || a.backend === "store") ?? apps.find((a) => a.slug === "simple-spa") ?? apps[0];
      navigate(start ? appHref(start.slug, "surface") : "#/apps", { replace: true });
    });
  }, [refreshApps]);

  let body;
  if (route.page === "apps") body = <AppsView />;
  else if (route.page === "glossary") body = <GlossaryView term={route.term} query={route.query} />;
  else if (route.page === "app") {
    body =
      appStatus === "error" ? (
        <EmptyState action={<a className="btn" href="#/apps">Go to Applications</a>}>{appError}</EmptyState>
      ) : appStatus === "ready" ? (
        <Shell route={route} />
      ) : (
        <p className="loading">Loading {route.slug}…</p>
      );
  } else if (route.page === "not-found") {
    body = <EmptyState action={<a className="btn" href="#/apps">Go to Applications</a>}>There is no page at {route.hash}.</EmptyState>;
  } else body = <p className="loading">Loading…</p>;

  return (
    <div className="app-shell">
      <TopBar route={route} />
      {body}
      <StatusBar />
      <ContextMenuHost />
      <CommandPalette />
      <DialogHost />
      <GlossaryHover />
    </div>
  );
}

/** A pane opened in its own window (plan 4.1): follows the main window's route. */
export function PopoutApp({ pane }: { pane: string }) {
  const route = useRoute();
  useAppearance();
  useRouteApp(route);
  useEffect(() => {
    window.addEventListener("keydown", onAuthoringKey);
    return () => window.removeEventListener("keydown", onAuthoringKey);
  }, []);
  useEffect(() => {
    // Changes first, so the main window's reply to this window's hello finds a listener.
    const changes = syncChanges(explorerStore(), false);
    const routes = syncRoutes(undefined, pane);
    return () => {
      routes();
      changes();
    };
  }, [pane]);
  useEffect(() => {
    document.title = `${pane === "explorer" ? "Model" : "Inspector"} · WASMS Explorer`;
  }, [pane]);
  return (
    <div className="popout">
      {pane === "explorer" ? <ModelExplorer /> : <Inspector />}
      <ContextMenuHost />
      <DialogHost />
      <GlossaryHover />
    </div>
  );
}
