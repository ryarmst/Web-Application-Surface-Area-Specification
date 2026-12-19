import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

type Render = (close: () => void) => ReactNode;

const dialogStore = createStore<{ stack: Array<{ key: number; render: Render }> }>()(() => ({ stack: [] }));
let nextKey = 1;

/** Opens a dialog or drawer from anywhere (actions, menus, shortcuts). Returns a function that closes it. */
export function openDialog(render: Render): () => void {
  const key = nextKey++;
  const close = () => dialogStore.setState((s) => ({ stack: s.stack.filter((d) => d.key !== key) }));
  dialogStore.setState((s) => ({ stack: [...s.stack, { key, render }] }));
  return close;
}

export function closeAllDialogs(): void {
  dialogStore.setState({ stack: [] });
}

/** Renders open dialogs; mounted once per window. */
export function DialogHost() {
  const stack = useStore(dialogStore, (s) => s.stack);
  return (
    <>
      {stack.map(({ key, render }) => (
        <DialogSlot key={key} render={render} id={key} />
      ))}
    </>
  );
}

function DialogSlot({ render, id }: { render: Render; id: number }) {
  const close = () => dialogStore.setState((s) => ({ stack: s.stack.filter((d) => d.key !== id) }));
  return <>{render(close)}</>;
}

/**
 * A modal dialog, or a drawer that slides in from the right edge so the view
 * stays visible (plan 4.4: add an Observation, a parameter or a Finding
 * without leaving the view). Escape closes; focus returns where it was.
 */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  drawer = false,
  wide = false,
}: {
  title: ReactNode;
  onClose(): void;
  children: ReactNode;
  footer?: ReactNode;
  drawer?: boolean;
  wide?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>("[autofocus], input:not([type=checkbox]):not([disabled]), textarea, select, button.primary");
    (first ?? box.current)?.focus();
    return () => previous?.focus?.();
  }, []);
  return (
    <div className={`dialog-backdrop${drawer ? " drawer" : ""}`} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        className={`dialog${drawer ? " drawer" : ""}${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="dialog-header">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-footer">{footer}</footer>}
      </div>
    </div>
  );
}
