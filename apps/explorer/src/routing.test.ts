import { describe, expect, it } from "vitest";
import { appHref, formatRoute, parseHash, withSelection } from "./routing";

describe("hash routes", () => {
  it.each([
    ["#/", { page: "home" }],
    ["", { page: "home" }],
    ["#/apps", { page: "apps" }],
    ["#/glossary/type.interaction", { page: "glossary", term: "type.interaction", query: {} }],
    ["#/app/simple-spa", { page: "app", slug: "simple-spa", view: "surface", args: [], query: {} }],
    ["#/app/simple-spa/graph?focus=int_1&depth=2", { page: "app", slug: "simple-spa", view: "graph", args: [], query: { focus: "int_1", depth: "2" } }],
    ["#/app/x/composer/int_1/obs_2?sel=obs_2", { page: "app", slug: "x", view: "composer", args: ["int_1", "obs_2"], query: { sel: "obs_2" } }],
    ["#/app/x/nowhere", { page: "not-found", hash: "#/app/x/nowhere" }],
    ["#/app/foo/%ZZ", { page: "not-found", hash: "#/app/foo/%ZZ" }],
  ])("parses %s", (hash, route) => {
    expect(parseHash(hash)).toEqual(route);
  });

  it("round-trips through formatRoute", () => {
    for (const hash of ["#/apps", "#/app/a%20b/object/int_1?sel=int_1", "#/glossary/term.semantics.identifier"]) {
      expect(formatRoute(parseHash(hash))).toBe(hash);
    }
  });

  it("keeps the view when the selection changes and drops an empty selection", () => {
    const route = parseHash("#/app/x/matrix?sel=a");
    expect(withSelection(route, "b")).toBe("#/app/x/matrix?sel=b");
    expect(withSelection(route, undefined)).toBe("#/app/x/matrix");
    expect(appHref("x", "validator", [], { sel: undefined })).toBe("#/app/x/validator");
  });
});
