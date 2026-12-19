import { ExternalLink, MoreHorizontal, PanelBottom, PanelLeft, PanelRight } from "lucide-react";
import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { Menu } from "../components/Menu";
import { PANE_LIMITS, type Dock, type PaneId, type PaneLayout } from "../store/layout";

export interface PaneProps {
  id: PaneId;
  title: string;
  icon: ReactNode;
  layout: PaneLayout;
  onChange(change: Partial<PaneLayout>): void;
  onDetach?(): void;
  children: ReactNode;
}

const shortcut: Record<PaneId, string> = { explorer: "[", inspector: "]" };

/**
 * A side or bottom pane (plan 4.1): resizable by its inner edge, collapsible to
 * a rail, hideable, dockable left, right or bottom, and detachable.
 */
export function Pane({ id, title, icon, layout, onChange, onDetach, children }: PaneProps) {
  const ref = useRef<HTMLElement>(null);
  const { dock, mode, size } = layout;

  if (mode === "rail") {
    return (
      <aside className={`pane-rail dock-${dock}`} aria-label={`${title} (collapsed)`}>
        <button className="icon-btn" title={`Expand ${title} (${shortcut[id]})`} aria-label={`Expand ${title}`} onClick={() => onChange({ mode: "open" })}>
          {icon}
        </button>
        <span className="rail-label">{title}</span>
      </aside>
    );
  }

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const start = dock === "bottom" ? event.clientY : event.clientX;
    const startSize = size;
    const limits = PANE_LIMITS[dock === "bottom" ? "bottom" : "side"];
    const sign = dock === "left" ? 1 : -1;
    const el = ref.current!;
    let latest = startSize;
    const move = (e: PointerEvent) => {
      const delta = ((dock === "bottom" ? e.clientY : e.clientX) - start) * sign;
      latest = Math.min(limits.max, Math.max(limits.min, startSize + delta));
      el.style.setProperty("--pane-size", `${latest}px`);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      onChange({ size: latest });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const nudge = (event: KeyboardEvent) => {
    const grow = dock === "left" ? "ArrowRight" : dock === "right" ? "ArrowLeft" : "ArrowUp";
    const shrink = dock === "left" ? "ArrowLeft" : dock === "right" ? "ArrowRight" : "ArrowDown";
    if (event.key === grow) onChange({ size: size + 16 });
    else if (event.key === shrink) onChange({ size: size - 16 });
  };

  const dockItem = (to: Dock, label: string) => ({ label, checked: dock === to, onSelect: () => onChange({ dock: to }) });

  return (
    <aside ref={ref} className={`pane dock-${dock}`} style={{ "--pane-size": `${size}px` } as CSSProperties} aria-label={title} data-pane={id}>
      <div
        className="resize-handle"
        role="separator"
        aria-orientation={dock === "bottom" ? "horizontal" : "vertical"}
        aria-label={`Resize ${title}`}
        aria-valuenow={size}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={nudge}
      />
      <header className="pane-header">
        <span className="pane-title">
          {icon}
          {title}
        </span>
        <span className="pane-tools">
          <Menu
            icon={<MoreHorizontal size={14} />}
            title={`${title} options`}
            align={dock === "left" ? "left" : "right"}
            items={[
              dockItem("left", "Dock left"),
              dockItem("right", "Dock right"),
              dockItem("bottom", "Dock at bottom"),
              "separator",
              ...(onDetach ? [{ label: "Open in new window", onSelect: onDetach }] : []),
              { label: "Hide", onSelect: () => onChange({ mode: "hidden" }) },
            ]}
          />
          <button className="icon-btn" title={`Collapse (${shortcut[id]})`} aria-label={`Collapse ${title}`} onClick={() => onChange({ mode: "rail" })}>
            {dock === "left" ? <PanelLeft size={14} /> : dock === "right" ? <PanelRight size={14} /> : <PanelBottom size={14} />}
          </button>
        </span>
      </header>
      <div className="pane-body">{children}</div>
    </aside>
  );
}

/** Placeholder left in the main window while a pane is open in another window. */
export function DetachedRail({ title, dock, onReattach }: { title: string; dock: Dock; onReattach(): void }) {
  return (
    <aside className={`pane-rail dock-${dock}`} aria-label={`${title} (in another window)`}>
      <button className="icon-btn" title={`Bring ${title} back to this window`} aria-label={`Bring ${title} back`} onClick={onReattach}>
        <ExternalLink size={14} />
      </button>
      <span className="rail-label">{title} · other window</span>
    </aside>
  );
}
