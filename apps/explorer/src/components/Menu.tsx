import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  checked?: boolean;
  hint?: string;
  /** Shown on hover, where the label alone is terse. */
  title?: string;
  /** A checkbox that leaves the menu open, for choosing several things in turn. */
  toggle?: boolean;
}

/** A button that opens a list of actions. Closes on selection, Escape or an outside click. */
export function Menu({ label, icon, items, align = "left", title }: { label?: string; icon?: ReactNode; items: Array<MenuItem | "separator">; align?: "left" | "right"; title?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // The list is positioned against the window, not its header, so a wrapped header or a
  // neighbouring pane can never clip or cover it. It stays inside the window.
  const [place, setPlace] = useState<{ left: number; top: number }>();
  useLayoutEffect(() => {
    if (!open) return setPlace(undefined);
    const button = ref.current?.querySelector("button")?.getBoundingClientRect();
    const list = ref.current?.querySelector<HTMLElement>(".menu-list")?.getBoundingClientRect();
    if (!button || !list) return;
    const left = align === "right" ? button.right - list.width : button.left;
    setPlace({ left: Math.max(4, Math.min(left, window.innerWidth - list.width - 4)), top: Math.min(button.bottom + 4, Math.max(4, window.innerHeight - list.height - 4)) });
  }, [open, align]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={label ? "btn" : "icon-btn"} aria-haspopup="menu" aria-expanded={open} title={title ?? label} aria-label={title ?? label} onClick={() => setOpen(!open)}>
        {icon}
        {label && <span>{label}</span>}
      </button>
      {open && (
        <div role="menu" className="menu-list floating" style={{ ...(place ?? { visibility: "hidden" }), ...(items.length > 16 ? { maxHeight: "70vh", overflowY: "auto" } : {}) }}>
          {items.map((item, i) =>
            item === "separator" ? (
              <hr key={i} />
            ) : (
              <button
                key={item.label}
                role={item.checked === undefined ? "menuitem" : item.toggle ? "menuitemcheckbox" : "menuitemradio"}
                aria-checked={item.checked}
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  if (!item.toggle) setOpen(false);
                  item.onSelect();
                }}
              >
                <span className="check" aria-hidden="true">{item.checked ? "✓" : ""}</span>
                <span>{item.label}</span>
                {item.hint && <kbd>{item.hint}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
