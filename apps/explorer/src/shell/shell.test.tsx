import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { explorerStore } from "../store/explorer";
import { layoutStore } from "../store/layout";
import { authzMatrix } from "../model/describe";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const ANONYMOUS = "st_01M8QEDC0B000000000000000B";

async function open(hash: string) {
  window.location.hash = hash;
  render(<App />);
  await screen.findByRole("region", { name: "Surface" }, { timeout: 5000 }).catch(() => undefined);
}

const pane = (name: string) => document.querySelector(`[data-pane="${name}"]`) as HTMLElement | null;

describe("workbench shell", () => {
  beforeEach(() => {
    layoutStore.getState().reset();
    layoutStore.setState({ detached: [] });
    layoutStore.getState().setTheme("dark");
  });

  it("shows the Model Explorer, the view and the Inspector, with the selection from the URL", async () => {
    await open(`#/app/simple-spa/surface?sel=${LOGIN}`);
    expect(pane("explorer")).not.toBeNull();
    const inspector = pane("inspector")!;
    expect(within(inspector).getByRole("heading", { name: "Log in" })).toBeTruthy();
    expect(screen.getByRole("row", { selected: true }).textContent).toContain("/auth/login");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("shows the Application when nothing is selected", async () => {
    await open("#/app/simple-spa/surface");
    expect(within(pane("inspector")!).getByRole("heading", { name: "Acme Store" })).toBeTruthy();
  });

  it("shows the newly selected object's evidence, not the previous one's", async () => {
    await open(`#/app/simple-spa/surface?sel=${LOGIN}`);
    const inspector = pane("inspector")!;
    fireEvent.click(within(inspector).getByRole("tab", { name: "Evidence" }));
    await within(inspector).findByText(/auth\/login/);
    const row = screen.getAllByRole("row").find((r) => r.textContent?.includes("/orders/{orderId}"))!;
    fireEvent.click(row);
    await waitFor(() => expect(within(inspector).getByRole("tabpanel").textContent).toContain("/orders/"));
    expect(within(inspector).getByRole("tabpanel").textContent).not.toContain("/auth/login");
  });

  it("shows every distinct disposition a State received", async () => {
    await open("#/app/simple-spa/surface");
    const graph = explorerStore().getState().app!.graph;
    const mixed = authzMatrix(graph).flatMap((r) => [...r.cells.values()]).filter((c) => c.kind === "observed" && new Set(c.dispositions).size > 1).length;
    expect(mixed).toBeGreaterThan(0);
    const groups = [...document.querySelectorAll(".surface-view .disp-group")].filter((g) => g.children.length > 1);
    expect(groups).toHaveLength(mixed);
    // One column per State, named in the header.
    expect(screen.getByRole("columnheader", { name: "Customer A" })).toBeTruthy();
  });

  it("keeps a detached pane detached in every view, without persisting it", async () => {
    const popup = { close: vi.fn() } as unknown as Window;
    vi.spyOn(window, "open").mockReturnValue(popup);
    await open("#/app/simple-spa/surface");
    fireEvent.click(screen.getByRole("button", { name: "Inspector options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in new window" }));
    expect(screen.getByRole("complementary", { name: "Inspector (in another window)" })).toBeTruthy();
    act(() => {
      window.location.hash = "#/app/simple-spa/validator";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByRole("complementary", { name: "Inspector (in another window)" })).toBeTruthy();
    expect(localStorage.getItem("wasms-explorer-layout")).not.toContain("detached");
    fireEvent.click(screen.getByRole("button", { name: "Bring Inspector back" }));
    expect(popup.close).toHaveBeenCalled();
    expect(pane("inspector")).not.toBeNull();
    vi.restoreAllMocks();
  });

  it("lists references in both directions on the Relations tab", async () => {
    await open(`#/app/simple-spa/surface?sel=${ANONYMOUS}`);
    const inspector = pane("inspector")!;
    fireEvent.click(within(inspector).getByRole("tab", { name: /Relations/ }));
    const panel = within(inspector).getByRole("tabpanel");
    expect(panel.textContent).toContain("applicationRef");
    expect(panel.textContent).toContain("Referred to by");
    expect(panel.textContent).toContain("stateRef");
  });

  it("selecting a row updates the URL and the Inspector", async () => {
    await open("#/app/simple-spa/surface");
    const row = screen.getAllByRole("row").find((r) => r.textContent?.includes("/auth/login"))!;
    fireEvent.click(row);
    expect(window.location.hash).toContain(`sel=${LOGIN}`);
    await waitFor(() => expect(within(pane("inspector")!).getByRole("heading", { name: "Log in" })).toBeTruthy());
  });

  it("collapses and restores panes with [ and ], per view", async () => {
    await open("#/app/simple-spa/surface");
    act(() => {
      fireEvent.keyDown(window, { key: "]" });
    });
    expect(pane("inspector")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Inspector (collapsed)" })).toBeTruthy();
    expect(layoutStore.getState().views.surface?.panes.inspector.mode).toBe("rail");
    expect(layoutStore.getState().views.graph).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Expand Inspector" }));
    expect(pane("inspector")).not.toBeNull();
  });

  it("docks a pane at the bottom and hides it from its menu", async () => {
    await open("#/app/simple-spa/surface");
    fireEvent.click(screen.getByRole("button", { name: "Inspector options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Dock at bottom/ }));
    expect(pane("inspector")!.className).toContain("dock-bottom");
    fireEvent.click(screen.getByRole("button", { name: "Inspector options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Hide/ }));
    expect(pane("inspector")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show Inspector" }));
    expect(pane("inspector")).not.toBeNull();
  });

  it("resizes a pane from the keyboard within its limits", async () => {
    await open("#/app/simple-spa/surface");
    const handle = screen.getByRole("separator", { name: "Resize Model" });
    for (let i = 0; i < 40; i++) fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(layoutStore.getState().views.surface?.panes.explorer.size).toBe(720);
  });

  it("applies a preset and moves to its view", async () => {
    await open("#/app/simple-spa/surface");
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Review/ }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/app\/simple-spa\/validator/));
    expect(layoutStore.getState().views.validator?.panes.inspector.dock).toBe("bottom");
  });

  it("splits the active view", async () => {
    await open("#/app/simple-spa/surface");
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Split with Matrix" }));
    expect(await screen.findByRole("region", { name: "Authorization matrix" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Surface" })).toBeTruthy();
  });

  it("renames Lint to Validator and shows the glossary in place of the tutorial", async () => {
    await open("#/app/simple-spa/surface");
    const nav = screen.getByRole("navigation", { name: "Views" });
    expect(within(nav).getByText("Validator")).toBeTruthy();
    expect(within(nav).queryByText("Lint")).toBeNull();
    fireEvent.click(within(nav).getByText("Glossary"));
    expect(await screen.findByRole("region", { name: "Glossary" })).toBeTruthy();
  });
});
