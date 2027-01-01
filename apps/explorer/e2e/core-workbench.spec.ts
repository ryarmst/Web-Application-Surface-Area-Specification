import { expect, test, type Page } from "@playwright/test";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const surface = (page: Page) => page.getByRole("region", { name: "Surface" });

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

test.describe("E1 core workbench", () => {
  test("graph overview draws zones, operations and actors, and focus shows a neighbourhood", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/graph");
    await expect(page.locator(".gnode.zone.frame")).not.toHaveCount(0);
    await expect(page.locator(".gnode.operation")).toHaveCount(8);
    await page.getByRole("checkbox", { name: "Actors" }).check();
    await expect(page.locator(".gnode.actor").first()).toBeVisible();
    await page.getByRole("checkbox", { name: "Actors" }).uncheck();
    await page.screenshot({ path: "test-results/graph-overview.png" });

    // Collapse an Interface: its Interactions are replaced by a count.
    await page.getByRole("button", { name: "Collapse REST API" }).click();
    await expect(page.locator(".gnode.zone.closed", { hasText: "REST API" })).toContainText("7");
    await page.getByRole("button", { name: "Expand REST API" }).click();

    // Select, then focus with the keyboard.
    await page.locator(`.gnode[data-id="${LOGIN}"]`).click();
    await expect(page).toHaveURL(new RegExp(`sel=${LOGIN}`));
    await page.keyboard.press("f");
    await expect(page).toHaveURL(new RegExp(`focus=${LOGIN}`));
    await expect(page.locator(".gnode.focus")).toHaveAttribute("data-id", LOGIN);
    await expect(page.getByRole("region", { name: "Graph" })).toContainText("objects");
    await page.screenshot({ path: "test-results/graph-focus.png" });

    // The hover toolbar offers the main actions.
    await page.locator(`.gnode[data-id="${LOGIN}"]`).hover();
    await expect(page.locator(".node-toolbar").getByRole("button", { name: "Send to Composer" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("surface table sorts, filters, hides columns and saves a filter", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/surface");
    const rows = surface(page).locator(".grid-body [role=row]");
    await expect(rows).toHaveCount(8);

    await surface(page).getByRole("columnheader", { name: "Path or operation" }).getByRole("button").click();
    await expect(rows.first()).toContainText("/");
    await surface(page).getByRole("columnheader", { name: "Path or operation" }).getByRole("button").click();
    await expect(surface(page).getByRole("columnheader", { name: "Path or operation" })).toHaveAttribute("aria-sort", "descending");

    await surface(page).getByRole("combobox", { name: "Filter Method" }).selectOption("POST");
    await expect(rows).toHaveCount(3);
    await expect(surface(page)).toContainText("3 of 8 interactions");

    page.once("dialog", (d) => d.accept("Posts"));
    await surface(page).getByRole("button", { name: "Saved filters" }).click();
    await page.getByRole("menuitem", { name: "Save current filter…" }).click();
    await surface(page).getByRole("button", { name: "Clear filters" }).click();
    await expect(rows).toHaveCount(8);
    await surface(page).getByRole("button", { name: "Saved filters" }).click();
    await page.getByRole("menuitem", { name: "Posts", exact: true }).click();
    await expect(rows).toHaveCount(3);

    await surface(page).getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Group" }).click();
    await page.keyboard.press("Escape");
    await expect(surface(page).getByRole("columnheader", { name: "Group" })).toHaveCount(0);
    await page.reload();
    await expect(surface(page).getByRole("columnheader", { name: "Group" })).toHaveCount(0);

    // Other object types.
    await surface(page).getByRole("combobox", { name: "Object type" }).selectOption("state");
    await expect(page).toHaveURL(/type=state/);
    await expect(surface(page).locator(".grid-body [role=row]")).toHaveCount(4);
    await page.screenshot({ path: "test-results/surface-states.png" });
    expect(errors).toEqual([]);
  });

  test("the same actions appear on table rows and tree rows", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("./#/app/simple-spa/surface");
    await surface(page).getByRole("row", { name: /auth\/login/ }).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Actions for Log in" });
    await expect(menu.getByRole("menuitem")).toContainText(["Inspect", "Send to Composer", "Copy as cURL", "Focus in graph"]);
    await menu.getByRole("menuitem", { name: "Copy as cURL" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^curl [^]*-X 'POST'[^]*--url 'https:\/\/api\.acme-store\.test\/auth\/login'$/);

    await page.getByRole("searchbox", { name: "Filter objects" }).fill("log in");
    await page.locator(`[data-pane="explorer"] [role=treeitem]`, { hasText: "Log in" }).click({ button: "right" });
    await page.getByRole("menu", { name: "Actions for Log in" }).getByRole("menuitem", { name: "Focus in graph" }).click();
    await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${LOGIN}`));
  });

  test("the Model Explorer groups by site map, by type and for review", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    const tree = page.getByRole("tree");
    await expect(tree.getByRole("treeitem", { name: /\/orders/ }).first()).toBeVisible();
    await page.getByRole("radio", { name: "By type" }).click();
    await expect(tree.getByRole("treeitem", { name: /Actors/ })).toBeVisible();
    await page.getByRole("radio", { name: "Review" }).click();
    await expect(tree).toBeVisible();
    await page.getByRole("radio", { name: "Site map" }).click();
    await page.getByRole("searchbox", { name: "Filter objects" }).fill("logout");
    await expect(tree.getByRole("treeitem", { name: /Log out/ })).toBeVisible();
    await expect(tree.getByRole("treeitem", { name: /Log in/ })).toHaveCount(0);
  });

  test("the command palette finds objects, switches views and acts on the selection", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/surface");
    await expect(surface(page)).toBeVisible();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.type("orderid");
    await expect(palette.getByRole("option").first()).toContainText("Get order");
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(page).toHaveURL(/sel=int_/);
    await expect(page.locator('[data-pane="inspector"]').getByRole("heading", { name: "Get order" })).toBeVisible();

    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("/");
    await page.keyboard.type("focus in");
    await expect(palette.getByRole("option").first()).toContainText("Focus in graph: Get order");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/graph\?.*focus=int_/);

    await page.getByRole("button", { name: "Search" }).click();
    await page.keyboard.type("validator");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/validator/);
    await expect(page.getByRole("heading", { name: "Validator" })).toBeVisible();
    await page.screenshot({ path: "test-results/validator-after-palette.png" });
    expect(errors).toEqual([]);
  });

  test("table keyboard: arrows move the selection, Enter opens the expanded view", async ({ page }) => {
    await page.goto(`./#/app/simple-spa/surface?sel=${LOGIN}`);
    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page).not.toHaveURL(new RegExp(`sel=${LOGIN}`));
    await page.keyboard.press("ArrowUp");
    await expect(page).toHaveURL(new RegExp(`sel=${LOGIN}`));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/object/${LOGIN}\\?sel=${LOGIN}`));
  });

  test("f and e work from any view", async ({ page }) => {
    await page.goto(`./#/app/simple-spa/surface?sel=${LOGIN}`);
    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("f");
    await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${LOGIN}`));
    await expect(page.locator(".gnode.focus")).toHaveAttribute("data-id", LOGIN);
    await page.keyboard.press("e");
    await expect(page).toHaveURL(new RegExp(`/object/${LOGIN}`));
    await page.goto(`./#/app/simple-spa/validator?sel=${LOGIN}`);
    await page.keyboard.press("f");
    await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${LOGIN}`));
  });

  test("resizing one State column leaves the others alone", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    const header = (name: string) => surface(page).getByRole("columnheader", { name });
    const before = (await header("Anonymous").boundingBox())!.width;
    const handle = (await header("Customer A").getByRole("separator").boundingBox())!;
    await page.mouse.move(handle.x + 2, handle.y + 5);
    await page.mouse.down();
    await page.mouse.move(handle.x + 60, handle.y + 5, { steps: 5 });
    // Mid-drag, the first State column keeps its width.
    expect((await header("Anonymous").boundingBox())!.width).toBeCloseTo(before, 0);
    await page.mouse.up();
    expect((await header("Customer A").boundingBox())!.width).toBeGreaterThan(before + 40);
    expect((await header("Anonymous").boundingBox())!.width).toBeCloseTo(before, 0);
  });

  test("a Target Scope link filters the table until cleared", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    await page.getByRole("searchbox", { name: "Filter objects" }).fill("Storefront");
    await page.locator('[data-pane="explorer"] [role=treeitem]', { hasText: "Storefront" }).first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show its Interactions in the table" }).click();
    await expect(page).toHaveURL(/scope=tgt_/);
    await expect(surface(page).locator(".grid-body [role=row]")).toHaveCount(1);
    // Hiding a column does not undo the link filter.
    await surface(page).getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Interface" }).click();
    await page.keyboard.press("Escape");
    await expect(surface(page).locator(".grid-body [role=row]")).toHaveCount(1);
    await surface(page).getByRole("button", { name: "Clear filters" }).click();
    await expect(page).not.toHaveURL(/scope=/);
    await expect(surface(page).locator(".grid-body [role=row]")).toHaveCount(8);
  });
});

test.describe("bugs found in the review of 2027-01-01 (The-Orchestrator issue 78)", () => {
  test("the graph overview leaves a margin round the drawing", async ({ page }) => {
    await page.goto("./#/app/simple-spa/graph");
    await expect(page.locator(".gnode.operation")).toHaveCount(8);
    const gaps = () =>
      page.evaluate(() => {
        const canvas = document.querySelector(".react-flow")!.getBoundingClientRect();
        const nodes = [...document.querySelectorAll(".react-flow__node")].map((n) => n.getBoundingClientRect());
        return [Math.min(...nodes.map((n) => n.left)) - canvas.left, canvas.right - Math.max(...nodes.map((n) => n.right))];
      });
    await expect.poll(async () => Math.min(...(await gaps()))).toBeGreaterThan(15);
    const [left, right] = await gaps();
    expect(Math.abs(left! - right!)).toBeLessThan(4);
  });

  test("in a window 1024 pixels wide the Inspector starts as a rail, and the table shows its States", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("./#/app/simple-spa/surface");
    const inspector = page.locator('[data-pane="inspector"]');
    const state = page.getByRole("columnheader", { name: "Customer A" });
    await expect(state).toBeInViewport({ ratio: 1 });
    await expect(inspector).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
    // Opened by the user, it stays open.
    await page.keyboard.press("]");
    await expect(inspector).toBeVisible();
    await page.reload();
    await expect(inspector).toBeVisible();
    // A view that was not changed follows the window.
    await page.goto("./#/app/simple-spa/matrix");
    await expect(page.getByRole("region", { name: "Authorization matrix" })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(inspector).toBeVisible();
  });

  test("State columns with similar names can be told apart, and rows are ticked by name", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    const label = (name: string) => page.getByRole("columnheader", { name }).locator(".head-label");
    for (const name of ["Customer A", "Customer B", "Anonymous"]) {
      await expect(label(name)).toHaveText(name);
      expect(await label(name).evaluate((e) => e.scrollWidth <= e.clientWidth && e.firstElementChild!.scrollWidth <= e.firstElementChild!.clientWidth), name).toBe(true);
    }
    await page.goto("./#/app/simple-spa/matrix");
    const cell = page.locator(".matrix tbody tr", { hasText: "Get order" }).locator("td", { hasText: /allowed.*denied/s });
    for (const disposition of ["denied", "allowed"]) {
      await cell.getByRole("button", { name: disposition }).click();
      await expect(cell.getByRole("button", { name: disposition })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator('[data-pane="inspector"] .disp').first()).toContainText(disposition);
      // Its menu acts on the same Observation, whichever one is selected.
      for (const [other, name] of [["denied", "Another customer's order"], ["allowed", "Owner"]] as const) {
        await cell.getByRole("button", { name: other }).click({ button: "right" });
        await expect(page.getByRole("menu", { name: `Actions for ${name}` })).toBeVisible();
        await page.keyboard.press("Escape");
      }
    }
  });

  test("a definition does not appear once its term has left the page", async ({ page }) => {
    await page.goto("./#/app/simple-spa/matrix");
    await page.locator(".matrix .disp", { hasText: "denied" }).first().hover();
    await page.evaluate(() => (window.location.hash = "#/app/simple-spa/surface"));
    await expect(surface(page)).toBeVisible();
    // Longer than the 350 ms after which a definition shows.
    await page.waitForTimeout(600);
    await expect(page.locator(".glossary-popover")).toHaveCount(0);
  });

  test("the JSON editor is legible in both themes", async ({ page }) => {
    await page.goto(`./#/app/simple-spa/object/${LOGIN}`);
    await page.getByRole("button", { name: "Switch to Edit Mode" }).first().click();
    await page.getByRole("group", { name: "Editor layout" }).getByRole("button", { name: "Both" }).click();
    await expect(page.getByTestId("json-editor").locator(".cm-line span").first()).toBeVisible();
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      const lowest = await page.evaluate(() => {
        const light = (css: string) => {
          const [r, g, b] = css.match(/[\d.]+/g)!.slice(0, 3).map((c) => Number(c) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const back = light(getComputedStyle(document.querySelector(".cm-editor")!).backgroundColor);
        return Math.min(...[...document.querySelectorAll(".cm-line span")].map((e) => light(getComputedStyle(e).color)).map((l) => (Math.max(l, back) + 0.05) / (Math.min(l, back) + 0.05)));
      });
      expect(lowest, theme).toBeGreaterThanOrEqual(4.5);
    }
  });
});
