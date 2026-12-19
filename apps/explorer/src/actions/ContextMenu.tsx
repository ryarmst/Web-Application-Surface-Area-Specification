import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { TypeIcon } from "../components/objects";
import { nameOf } from "../model/describe";
import { navigate, useRoute, withSelection } from "../routing";
import { useExplorer } from "../store/explorer";
import { actionsFor } from "./actions";

/** The one open context menu: the object it is for and where it was opened. */
const menuStore = createStore<{ menu: { id: string; x: number; y: number } | null }>()(() => ({ menu: null }));

export function openContextMenu(id: string, x: number, y: number): void {
  menuStore.setState({ menu: { id, x, y } });
}

export function closeContextMenu(): void {
  menuStore.setState({ menu: null });
}

/** Right-click handler for any element that stands for an object. */
export function onObjectContextMenu(id: string) {
  return (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(id, event.clientX, event.clientY);
  };
}

/** Selects an object from the current route, keeping the view. */
export function useSelectInRoute(): (id: string) => void {
  const route = useRoute();
  return (id) => navigate(withSelection(route, id), { replace: true });
}

/** Renders the open context menu. Mounted once, in the app shell. */
export function ContextMenuHost() {
  const menu = useStore(menuStore, (s) => s.menu);
  const app = useExplorer((s) => s.app);
  const select = useSelectInRoute();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) closeContextMenu();
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close);
    window.addEventListener("blur", closeContextMenu);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", close);
      window.removeEventListener("blur", closeContextMenu);
    };
  }, [menu]);

  if (!menu || !app) return null;
  const actions = actionsFor(menu.id, { graph: app.graph, slug: app.summary.slug, select });
  if (!actions.length) return null;
  // Keep the menu inside the window.
  const x = Math.min(menu.x, window.innerWidth - 248);
  const y = Math.min(menu.y, window.innerHeight - (actions.length * 28 + 48));
  const move = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(i + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  return (
    <div ref={ref} className="menu-list context-menu" role="menu" aria-label={`Actions for ${nameOf(app.graph, menu.id)}`} style={{ left: x, top: Math.max(4, y) }} onKeyDown={move}>
      <div className="menu-title">
        <TypeIcon id={menu.id} />
        <span>{nameOf(app.graph, menu.id)}</span>
      </div>
      {actions.map((a) => (
        <button
          key={a.id}
          role="menuitem"
          onClick={() => {
            closeContextMenu();
            void a.run();
          }}
        >
          <span className="check" aria-hidden="true" />
          <span>{a.label}</span>
          {a.hint && <kbd>{a.hint}</kbd>}
        </button>
      ))}
    </div>
  );
}
