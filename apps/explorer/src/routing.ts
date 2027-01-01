import { useSyncExternalStore } from "react";

/** Views inside an application. `object` is the expanded editor; `changes` lists a store's waiting changesets (`changes/<changeset>`); `review` is the review board (`review/<document>`). */
export const APP_VIEWS = ["surface", "graph", "workflows", "matrix", "composer", "validator", "review", "object", "changes"] as const;
export type AppView = (typeof APP_VIEWS)[number];

export type Route =
  | { page: "home" }
  | { page: "apps" }
  | { page: "glossary"; term?: string; query: Record<string, string> }
  | { page: "app"; slug: string; view: AppView; args: string[]; query: Record<string, string> }
  | { page: "not-found"; hash: string };

/**
 * Hash routes (plan F1), so the static Pages build needs no server rewrites:
 *
 *   #/apps
 *   #/app/<slug>/<view>[/<arg>…][?key=value&sel=<id>]
 *   #/glossary[/<term>]
 *   #/glossary/rules, #/glossary/vocabulary [?q=<text>&group=<group>]
 */
export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  const [pathPart = "", queryPart = ""] = raw.split("?", 2);
  let parts: string[];
  try {
    parts = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    // Malformed percent-encoding (URIError).
    return { page: "not-found", hash };
  }
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  if (parts.length === 0) return { page: "home" };
  if (parts[0] === "apps" && parts.length === 1) return { page: "apps" };
  if (parts[0] === "glossary") return { page: "glossary", term: parts[1], query };
  if (parts[0] === "app" && parts[1]) {
    const view = (parts[2] ?? "surface") as AppView;
    if (!APP_VIEWS.includes(view)) return { page: "not-found", hash };
    return { page: "app", slug: parts[1], view, args: parts.slice(3), query };
  }
  return { page: "not-found", hash };
}

export function formatRoute(route: Route): string {
  const q = (query: Record<string, string | undefined>) => {
    const entries = Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== "");
    return entries.length ? `?${new URLSearchParams(entries)}` : "";
  };
  const enc = (parts: string[]) => parts.map(encodeURIComponent).join("/");
  switch (route.page) {
    case "home":
      return "#/";
    case "apps":
      return "#/apps";
    case "glossary":
      return `#/${enc(["glossary", ...(route.term ? [route.term] : [])])}${q(route.query)}`;
    case "app":
      return `#/${enc(["app", route.slug, route.view, ...route.args])}${q(route.query)}`;
    case "not-found":
      return route.hash;
  }
}

/** Link to a view of an application, keeping the selection unless told otherwise. */
export function appHref(slug: string, view: AppView, args: string[] = [], query: Record<string, string | undefined> = {}): string {
  return formatRoute({ page: "app", slug, view, args, query: Object.fromEntries(Object.entries(query).filter((e): e is [string, string] => !!e[1])) });
}

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
  return parseHash(hash);
}

/**
 * Go to a route. `replace` updates the address without a history entry, for
 * changes such as the selection that Back should not step through.
 */
export function navigate(hash: string, options: { replace?: boolean } = {}): void {
  if (window.location.hash === hash) return;
  if (options.replace) {
    history.replaceState(history.state, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = hash;
  }
}

/** The current route with the selection changed. */
export function withSelection(route: Route, id: string | undefined): string {
  if (route.page === "app") return formatRoute({ ...route, query: { ...route.query, sel: id ?? "" } });
  if (route.page === "glossary") return formatRoute({ ...route, query: { ...route.query, sel: id ?? "" } });
  return formatRoute(route);
}
