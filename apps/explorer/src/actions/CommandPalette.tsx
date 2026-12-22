import { typeOfId } from "@wasms/core";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { TypeIcon } from "../components/objects";
import { TYPE_META } from "../design/objectTypes";
import { interactionSummary, nameOf } from "../model/describe";
import { appHref, formatRoute, navigate, useRoute, withSelection } from "../routing";
import { VIEW_TABS } from "../shell/TopBar";
import { isTyping, modalOpen } from "../shell/Shell";
import { useExplorer } from "../store/explorer";
import { appCommands } from "./commands";
import { actionsFor } from "./actions";
import { closePalette, paletteStore } from "./paletteStore";


interface Entry {
  key: string;
  section: "Actions" | "Commands" | "Views" | "Objects";
  label: string;
  detail?: string;
  icon?: ReactNode;
  hint?: string;
  run(): void;
}

/** Most results listed at once; typing narrows the rest. */
const LIMIT = 60;

/** Ranks a match: whole-word prefix first, then any prefix, then substring; -1 for no match. */
export function rank(text: string, query: string): number {
  const t = text.toLowerCase();
  const i = t.indexOf(query);
  if (i < 0) return -1;
  if (i === 0) return 0;
  return /[\s/._-]/.test(t[i - 1]!) ? 1 : 2;
}

/**
 * Ctrl+K (⌘K) or "/": run an action on the selection, switch view, or jump
 * to any object by name, path or id (plan 5.4).
 */
export function CommandPalette() {
  const open = useStore(paletteStore, (s) => s.open);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Over another dialog the palette does not open; when it is itself open, Ctrl+K closes it.
      if (!paletteStore.getState().open && modalOpen()) return;
      if ((event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) || (event.key === "/" && !isTyping(event.target) && !event.metaKey && !event.ctrlKey)) {
        event.preventDefault();
        paletteStore.setState((s) => ({ open: !s.open }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Mounted only while open: every opening starts with an empty query and a focused input.
  return open ? <PaletteDialog /> : null;
}

function PaletteDialog() {
  const route = useRoute();
  const app = useExplorer((s) => s.app);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const sel = route.page === "app" || route.page === "glossary" ? route.query.sel : undefined;
  const slug = app?.summary.slug;

  // Every object, indexed once per application.
  const objects = useMemo(() => {
    if (!app) return [];
    const out: Array<{ id: string; name: string; text: string; detail: string }> = [];
    // Imported documents may be invalid (that is why they are being inspected): no name, unknown prefix.
    for (const [id, { doc }] of app.graph.documents) {
      const type = typeOfId(id);
      if (!type || !TYPE_META[type]) continue;
      const name = typeof doc.name === "string" && doc.name ? doc.name : id;
      const detail = type === "interaction" ? interactionSummary(doc as never) : TYPE_META[type].label;
      out.push({ id, name, text: `${name} ${detail} ${id}`, detail });
    }
    return out;
  }, [app]);

  const entries = useMemo((): Entry[] => {
    const q = query.trim().toLowerCase();
    const out: Entry[] = [];
    const select = (id: string) => {
      if (route.page === "app") navigate(withSelection(route, id));
      else if (slug) navigate(appHref(slug, "surface", [], { sel: id }));
    };
    if (app && sel && app.graph.has(sel)) {
      // "Inspect" would only re-select what is already selected.
      for (const a of actionsFor(sel, { graph: app.graph, slug: slug!, select }).filter((x) => x.id !== "inspect")) {
        const label = `${a.label}: ${nameOf(app.graph, sel)}`;
        if (!q || rank(label, q) >= 0) out.push({ key: `a:${a.id}`, section: "Actions", label, hint: a.hint, run: () => void a.run() });
      }
    }
    for (const c of appCommands()) {
      if (!q || rank(c.label, q) >= 0) out.push({ key: `c:${c.id}`, section: "Commands", label: c.label, hint: c.hint, run: () => void c.run() });
    }
    const views = [
      ...(slug ? VIEW_TABS.map((t) => ({ label: `Go to ${t.label}`, hint: `g ${t.key}`, href: appHref(slug, t.view, [], { sel }) })) : []),
      ...(slug && app?.summary.slug === slug && app.backend.listChangesets ? [{ label: "Go to Changes", hint: "", href: appHref(slug, "changes", [], { sel }) }] : []),
      { label: "Go to Applications", hint: "g a", href: "#/apps" },
      { label: "Go to Glossary", hint: "g l", href: formatRoute({ page: "glossary", query: sel ? { sel } : {} }) },
    ];
    for (const v of views) if (!q || rank(v.label, q) >= 0) out.push({ key: `v:${v.label}`, section: "Views", label: v.label, hint: v.hint, run: () => navigate(v.href) });
    if (q) {
      const matches = objects
        .map((o) => ({ o, r: Math.min(...[rank(o.name, q), rank(o.text, q)].filter((r) => r >= 0).concat(9)) }))
        .filter((m) => m.r < 9)
        .sort((a, b) => a.r - b.r || a.o.name.localeCompare(b.o.name, undefined, { numeric: true }))
        .slice(0, LIMIT);
      for (const { o } of matches) out.push({ key: `o:${o.id}`, section: "Objects", label: o.name, detail: o.detail, icon: <TypeIcon id={o.id} />, run: () => select(o.id) });
    }
    return out;
  }, [query, app, sel, slug, objects, route]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    closePalette();
    entry.run();
  };
  let lastSection = "";
  return (
    <div className="palette-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closePalette()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input">
          <Search size={14} aria-hidden="true" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={entries[index] ? `palette-${index}` : undefined}
            aria-label="Search objects, views and actions"
            placeholder={sel ? "Act on the selection, go to a view, or find an object" : "Go to a view or find an object"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setIndex((i) => Math.min(entries.length - 1, i + 1));
              else if (e.key === "ArrowUp") setIndex((i) => Math.max(0, i - 1));
              else if (e.key === "Enter") run(entries[index]);
              else if (e.key === "Escape") closePalette();
              else return;
              e.preventDefault();
            }}
          />
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {entries.length === 0 && <p className="muted palette-empty">{query ? "No matches." : "Type to search."}</p>}
          {entries.map((entry, i) => {
            const heading = entry.section !== lastSection ? entry.section : undefined;
            lastSection = entry.section;
            return (
              <div key={entry.key}>
                {heading && <div className="palette-section">{heading}</div>}
                <div
                  id={`palette-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === index}
                  className={`palette-item${i === index ? " active" : ""}`}
                  onPointerMove={() => setIndex(i)}
                  onClick={() => run(entry)}
                >
                  <span className="palette-icon">{entry.icon}</span>
                  <span className="palette-label">{entry.label}</span>
                  {entry.detail && <span className="mono muted palette-detail">{entry.detail}</span>}
                  {entry.hint && <kbd>{entry.hint}</kbd>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
