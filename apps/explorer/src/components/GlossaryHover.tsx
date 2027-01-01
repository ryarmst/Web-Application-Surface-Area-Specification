import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatRoute, parseHash } from "../routing";
import { definitionOf } from "../views/glossary/entries";
import { Inline } from "./Inline";

const SHOW_AFTER = 350;
const HIDE_AFTER = 200;

/**
 * Definitions on hover (plan 9). Any element with `data-term` (a Glossary key,
 * `field.<type>.<name>`, or `<key>#<value>`) shows its definition after a
 * moment's hover or on keyboard focus, with a link to the Glossary entry.
 * One listener serves the whole page, so labels and badges stay plain elements.
 */
export function GlossaryHover() {
  const [shown, setShown] = useState<{ term: string; rect: DOMRect }>();
  const timer = useRef<number>(undefined);
  const over = useRef(false);

  useEffect(() => {
    const termOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>("[data-term]") : null);
    const schedule = (fn: () => void, ms: number) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(fn, ms);
    };
    const enter = (event: Event) => {
      const el = termOf(event.target);
      if (el?.closest(".glossary-popover")) return;
      if (!el?.dataset.term) return;
      const term = el.dataset.term;
      if (!definitionOf(term)) return;
      // The element can be gone by then, when the view changed.
      schedule(() => el.isConnected && setShown({ term, rect: el.getBoundingClientRect() }), event.type === "focusin" ? 0 : SHOW_AFTER);
    };
    const leave = (event: Event) => {
      // Moving focus into the popover (its link) keeps it open; leaving the popover closes it.
      const next = (event as FocusEvent).relatedTarget;
      if (next instanceof Element && next.closest(".glossary-popover")) return;
      if (!termOf(event.target) && !(event.target instanceof Element && event.target.closest(".glossary-popover"))) return;
      schedule(() => !over.current && setShown(undefined), HIDE_AFTER);
    };
    const key = (event: KeyboardEvent) => event.key === "Escape" && setShown(undefined);
    document.addEventListener("pointerover", enter);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", leave);
    document.addEventListener("keydown", key);
    const hide = () => setShown(undefined);
    window.addEventListener("hashchange", hide);
    // The popover is placed once; a scrolled pane would leave it behind.
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusin", enter);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("keydown", key);
      window.removeEventListener("hashchange", hide);
      window.removeEventListener("scroll", hide, true);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!shown) return null;
  const def = definitionOf(shown.term);
  if (!def) return null;
  const { entry, field, value } = def;
  // The Glossary keeps the selection, so the way back returns to it.
  const route = parseHash(window.location.hash);
  const sel = "query" in route ? route.query.sel : undefined;
  const href = formatRoute({ page: "glossary", term: entry.key, query: { ...(sel ? { sel } : {}), ...(field ? { field: field.name } : {}) } });
  const below = shown.rect.bottom + 6;
  const style = below + 160 < window.innerHeight ? { top: below } : { bottom: window.innerHeight - shown.rect.top + 6 };
  return createPortal(
    <div
      className="glossary-popover"
      role="tooltip"
      style={{ ...style, left: Math.max(8, Math.min(shown.rect.left, window.innerWidth - 368)) }}
      onPointerEnter={() => {
        over.current = true;
        window.clearTimeout(timer.current);
      }}
      onPointerLeave={() => {
        over.current = false;
        setShown(undefined);
      }}
    >
      {field ? (
        <>
          <p className="muted mono">
            {entry.title}.{field.name} · {field.type}
            {field.required ? " · required" : ""}
          </p>
          {field.description && <p>{field.description}</p>}
        </>
      ) : value ? (
        <>
          <p className="muted">{entry.title}</p>
          <p>
            <strong className="mono">{value.term}</strong>: {value.description}
          </p>
        </>
      ) : (
        <>
          <p className="muted">{entry.kind}</p>
          <p>
            <strong>{entry.title}</strong>
          </p>
          <p>
            <Inline text={entry.description} />
          </p>
        </>
      )}
      <a href={href}>Open in the Glossary</a>
    </div>,
    document.body,
  );
}
