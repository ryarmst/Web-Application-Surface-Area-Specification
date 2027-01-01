import { useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { settingsStorage } from "./settings";
import { createStore } from "zustand/vanilla";
import type { AppView } from "../routing";

export type PaneId = "explorer" | "inspector";
export type Dock = "left" | "right" | "bottom";
/** open: full pane; rail: a narrow strip that restores it; hidden: gone until reopened. */
export type PaneMode = "open" | "rail" | "hidden";

export interface PaneLayout {
  mode: PaneMode;
  dock: Dock;
  /** Width when docked left or right, height when docked at the bottom, in pixels. */
  size: number;
}

export interface ViewLayout {
  panes: Record<PaneId, PaneLayout>;
  /** A second view below the active one, sharing the selection. */
  split: { view: AppView; ratio: number } | null;
}

export type PresetName = "triage" | "explore" | "review";

export const PANE_LIMITS: Record<"side" | "bottom", { min: number; max: number }> = {
  side: { min: 200, max: 720 },
  bottom: { min: 140, max: 640 },
};

const pane = (mode: PaneMode, dock: Dock, size: number): PaneLayout => ({ mode, dock, size });

export const DEFAULT_LAYOUT: ViewLayout = {
  panes: { explorer: pane("open", "left", 260), inspector: pane("open", "right", 380) },
  split: null,
};

/** Views whose default differs: the expanded editor and the Workflow editor have settings of their own, so the Inspector starts as a rail. The review board and Changes need the width more than the Model pane. */
const VIEW_DEFAULTS: Partial<Record<AppView, ViewLayout>> = {
  object: { panes: { explorer: pane("open", "left", 260), inspector: pane("rail", "right", 380) }, split: null },
  review: { panes: { explorer: pane("rail", "left", 260), inspector: pane("open", "right", 380) }, split: null },
  changes: { panes: { explorer: pane("rail", "left", 260), inspector: pane("open", "right", 380) }, split: null },
  workflows: { panes: { explorer: pane("open", "left", 260), inspector: pane("rail", "right", 380) }, split: null },
};

const NARROW = "(max-width: 1199px)";
/** A window where the view and two open panes do not fit next to each other. */
const isNarrow = () => typeof window !== "undefined" && !!window.matchMedia?.(NARROW).matches;
/** Follows the window as it is resized across that width. */
export const useNarrow = () =>
  useSyncExternalStore((changed) => {
    const query = window.matchMedia?.(NARROW);
    query?.addEventListener("change", changed);
    return () => query?.removeEventListener("change", changed);
  }, isNarrow);

/** In a narrow window the Inspector starts as a rail. A layout the user chose stays as it is. */
function defaultFor(view: AppView): ViewLayout {
  const layout = VIEW_DEFAULTS[view] ?? DEFAULT_LAYOUT;
  if (!isNarrow()) return layout;
  return { ...layout, panes: { ...layout.panes, inspector: { ...layout.panes.inspector, mode: "rail" } } };
}

/** Layout presets (plan 4.1). Each applies to one view and moves to it. */
export const PRESETS: Record<PresetName, { label: string; description: string; view: AppView; layout: ViewLayout }> = {
  triage: {
    label: "Triage",
    description: "Surface Table with the Inspector open",
    view: "surface",
    layout: { panes: { explorer: pane("rail", "left", 260), inspector: pane("open", "right", 420) }, split: null },
  },
  explore: {
    label: "Explore",
    description: "Wide graph, Inspector collapsed",
    view: "graph",
    layout: { panes: { explorer: pane("open", "left", 260), inspector: pane("rail", "right", 380) }, split: null },
  },
  review: {
    label: "Validate",
    description: "Validator with the Inspector docked below",
    view: "validator",
    layout: { panes: { explorer: pane("rail", "left", 260), inspector: pane("open", "bottom", 280) }, split: null },
  },
};

export interface TableLayout {
  columns: string[];
  widths: Record<string, number>;
}

/** A named Surface Table filter: free text, per-column filters and sort, for one object type. */
export interface SavedFilter {
  name: string;
  type: string;
  text: string;
  columns: Record<string, string>;
  sort?: { column: string; descending: boolean };
}

export interface GraphSavedView {
  slug: string;
  name: string;
  focus?: string;
  depth: number;
  expanded: string[];
  actors: boolean;
  callouts: boolean;
  /** The view of one object and the lens: seq, chain, flow, lens, as and wf from the route. */
  query?: Record<string, string>;
}

/** An Interaction or Observation sent to the Composer. The same one may be sent several times. */
export interface ComposerItem {
  slug: string;
  id: string;
  /** Its number in the application's list, shown as #1, #2… and never given to another item. */
  n: number;
  /** The State its request is built for, once chosen. */
  stateRef?: string;
}

export type Theme = "dark" | "light";
export type Density = "compact" | "comfortable";

interface LayoutState {
  theme: Theme;
  density: Density;
  views: Partial<Record<AppView, ViewLayout>>;
  /**
   * Panes open in a second window. Applies to every view and is never
   * persisted: after a reload no such window is being mirrored.
   */
  detached: PaneId[];
  setDetached(id: PaneId, detached: boolean): void;
  /** Surface Table columns per object type: visible ids in order, and widths. */
  tables: Record<string, TableLayout>;
  setTable(key: string, table: TableLayout | undefined): void;
  savedFilters: SavedFilter[];
  saveFilter(filter: SavedFilter): void;
  deleteFilter(name: string, type: string): void;
  /** Named graph views per application (plan D8). */
  graphViews: GraphSavedView[];
  saveGraphView(view: GraphSavedView): void;
  deleteGraphView(slug: string, name: string): void;
  composerItems: ComposerItem[];
  /** The last number given out per application. */
  composerCount: Record<string, number>;
  /** Adds an item and returns its number. */
  saveComposerItem(slug: string, id: string, stateRef?: string): number;
  updateComposerItem(slug: string, n: number, change: Partial<Pick<ComposerItem, "id" | "stateRef">>): void;
  removeComposerItem(slug: string, n: number): void;
  /** The Engagement chosen per application, whose scope the views apply. */
  engagements: Record<string, string>;
  chooseEngagement(slug: string, id: string | undefined): void;
  /** How the Model Explorer groups objects. */
  explorerGrouping: "site" | "type" | "review";
  setExplorerGrouping(grouping: LayoutState["explorerGrouping"]): void;
  setTheme(theme: Theme): void;
  setDensity(density: Density): void;
  updatePane(view: AppView, id: PaneId, change: Partial<PaneLayout>): void;
  setSplit(view: AppView, split: ViewLayout["split"]): void;
  applyPreset(name: PresetName): AppView;
  reset(view?: AppView): void;
}

const clampSize = (p: PaneLayout): PaneLayout => {
  const limits = PANE_LIMITS[p.dock === "bottom" ? "bottom" : "side"];
  return { ...p, size: Math.round(Math.min(limits.max, Math.max(limits.min, p.size))) };
};

export const layoutStore = createStore<LayoutState>()(
  persist(
    (set, get) => ({
      theme: "dark",
      density: "compact",
      views: {},
      detached: [],
      tables: {},
      setTable(key, table) {
        const tables = { ...get().tables };
        if (table) tables[key] = table;
        else delete tables[key];
        set({ tables });
      },
      savedFilters: [],
      saveFilter(filter) {
        set({ savedFilters: [...get().savedFilters.filter((f) => !(f.name === filter.name && f.type === filter.type)), filter] });
      },
      deleteFilter(name, type) {
        set({ savedFilters: get().savedFilters.filter((f) => !(f.name === name && f.type === type)) });
      },
      graphViews: [],
      saveGraphView(view) {
        set({ graphViews: [...get().graphViews.filter((v) => !(v.slug === view.slug && v.name === view.name)), view] });
      },
      deleteGraphView(slug, name) {
        set({ graphViews: get().graphViews.filter((v) => !(v.slug === slug && v.name === name)) });
      },
      composerItems: [],
      composerCount: {},
      saveComposerItem(slug, id, stateRef) {
        const n = (get().composerCount[slug] ?? 0) + 1;
        set({ composerItems: [...get().composerItems, { slug, id, n, ...(stateRef ? { stateRef } : {}) }], composerCount: { ...get().composerCount, [slug]: n } });
        return n;
      },
      updateComposerItem(slug, n, change) {
        set({ composerItems: get().composerItems.map((i) => (i.slug === slug && i.n === n ? { ...i, ...change } : i)) });
      },
      removeComposerItem(slug, n) {
        set({ composerItems: get().composerItems.filter((i) => !(i.slug === slug && i.n === n)) });
      },
      engagements: {},
      chooseEngagement(slug, id) {
        const engagements = { ...get().engagements };
        if (id) engagements[slug] = id;
        else delete engagements[slug];
        set({ engagements });
      },
      explorerGrouping: "site",
      setExplorerGrouping: (explorerGrouping) => set({ explorerGrouping }),
      setDetached(id, detached) {
        const rest = get().detached.filter((p) => p !== id);
        set({ detached: detached ? [...rest, id] : rest });
      },
      setTheme: (theme) => set({ theme }),
      setDensity: (density) => set({ density }),
      updatePane(view, id, change) {
        const current = get().views[view] ?? defaultFor(view);
        const next = clampSize({ ...current.panes[id], ...change });
        // Moving between side and bottom keeps a sensible size for the new edge.
        if (change.dock && change.dock !== current.panes[id].dock && (change.dock === "bottom") !== (current.panes[id].dock === "bottom") && change.size === undefined) {
          next.size = change.dock === "bottom" ? 280 : DEFAULT_LAYOUT.panes[id].size;
        }
        set({ views: { ...get().views, [view]: { ...current, panes: { ...current.panes, [id]: next } } } });
      },
      setSplit(view, split) {
        const current = get().views[view] ?? defaultFor(view);
        set({ views: { ...get().views, [view]: { ...current, split } } });
      },
      applyPreset(name) {
        const preset = PRESETS[name];
        set({ views: { ...get().views, [preset.view]: structuredClone(preset.layout) } });
        return preset.view;
      },
      reset(view) {
        if (!view) return set({ views: {} });
        const views = { ...get().views };
        delete views[view];
        set({ views });
      },
    }),
    {
      name: "wasms-explorer-layout",
      version: 3,
      // localStorage, or the workspace's .wasms/settings/ under `wasms serve` (plan D8).
      storage: createJSONStorage(() => settingsStorage),
      // Version 2 kept Composer items without numbers.
      // Version 1 stored a per-view `detached` flag, which could strand a pane after a reload.
      migrate: (stored) => {
        const s = stored as { views?: Record<string, ViewLayout>; composerItems?: ComposerItem[]; composerCount?: Record<string, number> };
        const count = (s.composerCount ??= {});
        for (const item of s.composerItems ?? []) item.n ??= count[item.slug] = (count[item.slug] ?? 0) + 1;
        for (const layout of Object.values(s.views ?? {})) for (const p of Object.values(layout.panes ?? {})) delete (p as Partial<PaneLayout> & { detached?: boolean }).detached;
        return s as LayoutState;
      },
      partialize: (s) => ({ theme: s.theme, density: s.density, views: s.views, explorerGrouping: s.explorerGrouping, tables: s.tables, savedFilters: s.savedFilters, graphViews: s.graphViews, composerItems: s.composerItems, composerCount: s.composerCount, engagements: s.engagements }),
    },
  ),
);

export function useLayout<T>(selector: (state: LayoutState) => T): T {
  return useStore(layoutStore, selector);
}

export function viewLayout(views: LayoutState["views"], view: AppView): ViewLayout {
  return views[view] ?? defaultFor(view);
}
