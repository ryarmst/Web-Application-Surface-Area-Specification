import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const CHECKOUT = "wf_01M8QEDC120000000000000012";
const CUSTOMER_A = "st_01M8QEDC0C000000000000000C";
const DELETE_USER_OBS = "obs_01M8QEDC1H000000000000001H";

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const settled = async (page: Page) => {
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await expect(page.getByText("Laying out…")).toHaveCount(0);
};

test.describe("graph views, lenses and the Glossary (plan E5)", () => {
  test("a Workflow's action opens its sequence; the mode control switches to the auth chain", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`./#/app/simple-spa/graph?sel=${CHECKOUT}`);
    await settled(page);
    await page.getByRole("radio", { name: "Sequence" }).click();
    await expect(page).toHaveURL(new RegExp(`seq=${CHECKOUT}`));
    await settled(page);
    await expect(page.locator(".step-badge").first()).toHaveText("1");
    await expect(page.getByRole("application", { name: /^Steps of / })).toBeVisible();

    await page.getByRole("radio", { name: "Auth chain" }).click();
    await expect(page).toHaveURL(/chain=st_/);
    await settled(page);
    await page.getByRole("combobox", { name: "State" }).selectOption(CUSTOMER_A);
    await expect(page).toHaveURL(new RegExp(`chain=${CUSTOMER_A}`));
    await settled(page);
    await expect(page.locator(".gnode", { hasText: "$session." }).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the authorization lens colours Interactions and shows a legend; the drawing exports as SVG", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`./#/app/simple-spa/graph?lens=authorization&as=${CUSTOMER_A}`);
    await settled(page);
    const legend = page.getByLabel("Lens legend");
    await expect(legend).toContainText("allowed");
    await expect(legend).toContainText("denied");
    await expect(page.locator(".gnode.lens.lk-d-allowed").first()).toBeVisible();

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export drawing" }).click();
    await page.getByRole("menuitem", { name: "Export as SVG" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.svg$/);
    const svg = await readFile(await file.path(), "utf8");
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain("/orders");
    expect(errors).toEqual([]);
  });

  test("hovering a field label shows its definition, which links to the Glossary", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`./#/app/simple-spa/surface?sel=${DELETE_USER_OBS}`);
    const label = page.locator(".inspector dt", { hasText: /^Disposition$/ });
    await label.hover();
    const popover = page.getByRole("tooltip");
    await expect(popover).toContainText("The outcome an Observation records");
    await popover.getByRole("link", { name: "Open in the Glossary" }).click();
    await expect(page).toHaveURL(/#\/glossary\/concept\.disposition/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Disposition");
    await expect(page.locator(".glossary-values")).toContainText("unauthenticated");

    // An object type lists its fields and the types that refer to it.
    await page.getByRole("navigation", { name: "Glossary entries" }).getByRole("link", { name: "State", exact: true }).click();
    await expect(page.locator(".glossary-fields")).toContainText("authSchemeRef");
    await expect(page.locator(".glossary-refs")).toContainText("Referred to by");
    expect(errors).toEqual([]);
  });

  test("arrow keys in a sequence select the step's object, never the drawing's own ids", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`./#/app/simple-spa/graph?seq=${CHECKOUT}&sel=${CHECKOUT}`);
    await settled(page);
    await page.locator(".react-flow__node").first().click();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/sel=(int|obs)_/);
    await expect(page.locator(".inspector")).not.toContainText("is not in this application");
    await expect(page.getByRole("button", { name: "Zoom to selection" })).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/sel=(int|obs)_/);
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/seq=/);
    expect(errors).toEqual([]);
  });

  test("data flow draws an Interaction that returns and sends a Shape on both sides; the drawing exports as PNG", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/graph?flow=shp_01M8QEDC0N000000000000000N");
    await settled(page);
    await expect(page.locator(".gnode", { hasText: "/orders/{orderId}" })).toHaveCount(2);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export drawing" }).click();
    await page.getByRole("menuitem", { name: "Export as PNG" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.png$/);
    const png = await readFile(await file.path());
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(errors).toEqual([]);
  });

  test("a Finding's Glossary entry opens, and a rule's results open the Validator filtered to it", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/surface");
    await expect(page.locator(".statusbar")).toContainText("analysis");
    await page.goto("./#/glossary/type.finding");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Finding");
    await expect(page.locator(".glossary-refs")).toContainText("Any object");
    await page.goto("./#/glossary/rule.WASMS-A006");
    await page.getByRole("link", { name: "Show them in the Validator" }).click();
    await expect(page.getByRole("combobox", { name: "Rule" })).toHaveValue("WASMS-A006");
    await expect(page.locator(".validator-table tbody tr:not(.group-row)").first()).toContainText("WASMS-A006");
    expect(errors).toEqual([]);
  });

  test("a filter set in the Surface Table fades the Interactions it leaves out in the graph, and back", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/app/simple-spa/surface");
    await page.getByRole("searchbox", { name: "Filter interactions" }).fill("orders");
    await page.getByRole("link", { name: "Graph", exact: true }).click();
    await settled(page);
    await expect(page.getByRole("searchbox", { name: "Filter Interactions" })).toHaveValue("orders");
    await expect(page.getByText("2 of 8 match")).toBeVisible();
    await expect(page.locator(".gnode.operation.faded")).toHaveCount(6);
    await page.getByRole("searchbox", { name: "Filter Interactions" }).fill("logout");
    await expect(page.getByText("1 of 8 match")).toBeVisible();
    await page.getByRole("link", { name: "Surface", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Filter interactions" })).toHaveValue("logout");
    await expect(page.locator(".grid-body [role=row]")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("the Glossary opens on an overview, with rules and vocabulary on pages of their own", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/glossary");
    const index = page.getByRole("navigation", { name: "Glossary entries" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("How WASMS describes an application");
    await expect(page.locator(".glossary-types li svg")).toHaveCount(17);
    await expect(index.getByRole("link", { name: /WASMS-/ })).toHaveCount(0);

    await index.getByRole("link", { name: /^Vocabulary/ }).click();
    await page.getByRole("searchbox", { name: "Search vocabulary" }).fill("oauth");
    await expect(page).toHaveURL(/#\/glossary\/vocabulary\?q=oauth/);
    await page.getByRole("combobox", { name: "List" }).selectOption("auth-scheme-types");
    await expect(page.locator(".glossary-list section")).toHaveCount(1);
    await page.locator(".glossary-list tbody a").first().click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("oauth");
    // Back returns to the same search.
    await page.goBack();
    await expect(page.getByRole("combobox", { name: "List" })).toHaveValue("auth-scheme-types");
    await expect(page.locator(".glossary-list .filter")).toHaveValue("oauth");
    expect(errors).toEqual([]);
  });

  test("the Glossary search finds a rule by its details", async ({ page }) => {
    await page.goto("./#/glossary");
    const search = page.getByRole("searchbox", { name: "Search terms" });
    await search.fill("roleRelative");
    await page.getByRole("navigation", { name: "Glossary entries" }).getByRole("link", { name: /^Rules.*found/ }).click();
    await expect(page.locator(".glossary-list").getByRole("link", { name: "WASMS-A004" })).toBeVisible();
    // A concept's values are searched without regard to case.
    await search.fill("RATE-LIMITED");
    await expect(page.getByRole("navigation", { name: "Glossary entries" }).getByRole("link", { name: "Disposition" })).toBeVisible();
  });
});
