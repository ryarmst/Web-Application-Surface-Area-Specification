import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Graph, WasmsDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App";
import { BrowserBackend } from "../backends/browser";
import { BundledBackend } from "../backends/bundled";
import { Workspace } from "../backends/workspace";
import { createExplorerStore, resetExplorerStore } from "../store/explorer";

const LOGIN = "int_01M8QEDC0S000000000000000S";

vi.mock("../views/matrix/MatrixView", () => ({
  default: ({ graph }: { graph: Graph }) => {
    if (graph.get(LOGIN)!.name === "Broken") throw new Error("Cannot read a broken object");
    return <p>The matrix</p>;
  },
}));

afterEach(() => vi.restoreAllMocks());

it("an error in a view stays in the view, and undoing the edit that caused it brings the view back", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const store = createExplorerStore(new Workspace([new BundledBackend(), new BrowserBackend(new IDBFactory())]));
  resetExplorerStore(store);
  const { slug } = await store.getState().copyApp("simple-spa");
  window.location.hash = `#/app/${slug}/matrix`;
  render(<App />);
  await screen.findByText("The matrix", {}, { timeout: 5000 });
  const login = store.getState().app!.graph.get(LOGIN)!;
  act(() => void store.getState().edit("Break", { upsert: [{ ...login, name: "Broken" } as WasmsDocument], removed: [] }));
  expect(screen.getByRole("alert").textContent).toContain("Cannot read a broken object");
  expect(screen.getByRole("navigation", { name: "Views" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("The matrix")).toBeTruthy();
});
