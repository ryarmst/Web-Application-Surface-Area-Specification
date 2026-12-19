import "fake-indexeddb/auto";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

if (typeof window !== "undefined") {
  // jsdom has no layout, so virtualised lists would render no rows. Give their
  // scroll containers a window-sized box; everything else keeps jsdom's zero.
  const sized = (el: Element) => el.classList.contains("grid-scroll") || el.classList.contains("tree-scroll");
  for (const [prop, size] of [
    ["clientHeight", 900],
    ["clientWidth", 1400],
    ["offsetHeight", 900],
    ["offsetWidth", 1400],
  ] as const) {
    const base = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop) ?? Object.getOwnPropertyDescriptor(Element.prototype, prop);
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        return sized(this) ? size : (base?.get?.call(this) ?? 0);
      },
    });
  }
}

afterEach(() => {
  // Some tests run in the node environment, without a DOM.
  if (typeof window === "undefined") return;
  cleanup();
  localStorage.clear();
  window.location.hash = "";
});
