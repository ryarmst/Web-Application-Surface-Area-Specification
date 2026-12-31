import { expect, test, type Page } from "@playwright/test";

const CREATE_ORDER = "int_01M8QEDC0X000000000000000X";

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const saveButton = (page: Page) => page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^(Save|Saved|Saving)/ });
const results = (page: Page) => page.locator(".validator-table tbody tr:not(.group-row):not(.suppress-row)");

async function editableCopy(page: Page, view: string): Promise<string> {
  await page.goto(`./#/app/simple-spa/${view}`);
  await page.getByRole("button", { name: "Switch to Edit Mode" }).first().click();
  await expect(page).not.toHaveURL(/\/app\/simple-spa\//);
  await expect(saveButton(page)).toHaveText(/Saved/);
  return /#\/app\/([^/]+)\//.exec(page.url())![1]!;
}

test.describe("analysis (plan E4)", () => {
  test("the Analysis group lists results; a suppression with a reason survives a reload", async ({ page }) => {
    const errors = watchErrors(page);
    await editableCopy(page, "validator");
    await page.getByRole("radio", { name: /^Analysis/ }).click();
    await expect(results(page)).toHaveCount(2);
    await expect(page.getByRole("radio", { name: /^Analysis/ })).toContainText("2");

    const row = results(page).filter({ hasText: "Create order changes state" });
    await row.getByRole("button", { name: "Suppress" }).click();
    await page.getByLabel("Reason").fill("Covered by the manual test plan");
    await page.getByRole("button", { name: "Suppress", exact: true }).last().click();
    await expect(results(page)).toHaveCount(1);
    await expect(page.getByRole("radio", { name: /^Analysis/ })).toContainText("1");

    await page.reload();
    await page.getByRole("radio", { name: /^Analysis/ }).click();
    await expect(results(page)).toHaveCount(1);
    await page.getByLabel(/Show suppressed/).check();
    await expect(results(page)).toHaveCount(2);
    await expect(page.locator("tr.suppressed")).toContainText("Suppressed: Covered by the manual test plan");
    await page.locator("tr.suppressed").getByRole("button", { name: "Unsuppress" }).click();
    await expect(page.locator("tr.suppressed")).toHaveCount(0);
    await page.screenshot({ path: "test-results/validator-analysis.png" });
    expect(errors).toEqual([]);
  });

  test("a quick fix adds an Observation, which resolves the result", async ({ page }) => {
    await editableCopy(page, "validator");
    await page.getByRole("radio", { name: /^Analysis/ }).click();
    const row = results(page).filter({ hasText: "Create order changes state" });
    await row.getByRole("button", { name: "Add Observation" }).click();
    const drawer = page.getByRole("dialog", { name: /Add Observation · Create order/ });
    await drawer.getByLabel("State").selectOption({ label: "Anonymous" });
    await drawer.getByLabel("Disposition").selectOption("unauthenticated");
    await drawer.getByRole("button", { name: "Add" }).click();
    await expect(results(page)).toHaveCount(1);
  });

  test("results group by rule and object, filter, and focus the graph", async ({ page }) => {
    await page.goto("./#/app/simple-spa/validator");
    await page.getByRole("radio", { name: "Object" }).click();
    await expect(page.locator(".group-row").first()).toBeVisible();
    await page.getByLabel("Rule").selectOption("WASMS-A006");
    await expect(results(page)).toHaveCount(2);
    await page.getByLabel("Filter results").fill("Create order");
    await expect(results(page)).toHaveCount(1);
    // A read-only example offers no suppressions or fixes.
    await expect(results(page).getByRole("button", { name: "Suppress" })).toHaveCount(0);
    await results(page).getByRole("button", { name: "Focus in graph" }).click();
    await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${CREATE_ORDER}`));
  });

  test("checking evidence loads the exchanges and reports what it checked", async ({ page }) => {
    await page.goto("./#/app/simple-spa/validator");
    await page.getByRole("radio", { name: /^Analysis/ }).click();
    await page.getByRole("button", { name: "Check evidence" }).click();
    await expect(page.locator(".analysis-evidence")).toContainText(/Checked \d+ exchanges/);
  });
});

test.describe("matrix and composer (plan 8)", () => {
  test("an Engagement's rule is saved once it matches something", async ({ page }) => {
    await editableCopy(page, "object/eng_01M8QEDC1Z000000000000001Z");
    await page.getByRole("button", { name: "Rule" }).last().click();
    await expect(page.getByText("Not saved until it matches something.")).toBeVisible();
    await expect(saveButton(page)).toHaveText(/Saved/);
    await page.getByLabel("Out of scope rule 3 match by").selectOption({ label: "URL pattern" });
    await page.getByLabel("Out of scope rule 3 URL pattern").fill("^/orders");
    await page.getByLabel("Out of scope rule 3 URL pattern").press("Enter");
    await expect(page.getByText("Not saved until it matches something.")).toHaveCount(0);
    await expect(saveButton(page)).toHaveText("Save 1");
    await page.screenshot({ path: "test-results/engagement-form.png" });
  });

  test("matrix filters, and an untested cell adds an Observation", async ({ page }) => {
    await editableCopy(page, "matrix");
    const rows = page.locator(".matrix tbody tr");
    const all = await rows.count();
    await page.getByLabel("Gaps only").check();
    const gaps = await rows.count();
    expect(gaps).toBeLessThan(all);
    // An Engagement's scope takes what it leaves out off the gaps, and is remembered.
    await page.getByLabel("Engagement").selectOption({ label: "Customer portal test" });
    expect(await rows.count()).toBeLessThan(gaps);
    await page.getByLabel("Gaps only").uncheck();
    await expect(page.locator(".matrix tr.out-of-scope")).toHaveCount(1);
    await expect(page.locator(".matrix tr.out-of-scope")).toContainText("Out of scope");
    await page.screenshot({ path: "test-results/matrix-engagement.png" });
    // Putting one more Interaction out of scope edits the Engagement, not the Interaction.
    await page.locator(".matrix tbody th").filter({ hasText: "Create order" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Put out of scope for Customer portal test" }).click();
    await expect(page.locator(".matrix tr.out-of-scope")).toHaveCount(2);
    await page.keyboard.press("Control+z");
    await expect(page.locator(".matrix tr.out-of-scope")).toHaveCount(1);
    await page.getByLabel("Engagement").selectOption({ label: "None" });
    await expect(page.locator(".matrix tr.out-of-scope")).toHaveCount(0);
    const cell = page.getByRole("button", { name: /^Add Observation: Create order as Anonymous/ });
    await cell.click();
    await expect(page.getByRole("dialog", { name: /Add Observation · Create order/ }).getByLabel("State")).toHaveValue(/^st_/);
    await page.screenshot({ path: "test-results/matrix-filters.png" });
  });

  test("the composer sends what tells two Interactions at one address apart", async ({ page }) => {
    await page.goto("./#/app/oauth-flow/composer/int_01M8Z5KH0Q000000000000000Q");
    const raw = page.locator(".raw-editor textarea");
    await expect(raw).toHaveValue(/\r?\n\r?\ngrant_type=refresh_token&/);
    const field = page.locator(".composer-form").getByLabel("grant_type");
    await expect(field).toHaveAttribute("placeholder", "refresh_token (from the Interaction)");
    await field.fill("password");
    await expect(raw).toHaveValue(/\ngrant_type=password&/);
    await page.screenshot({ path: "test-results/composer-discriminator.png" });
    await field.fill("");
    await expect(raw).toHaveValue(/\ngrant_type=refresh_token&/);
  });

  test("the composer builds GraphQL requests and copies them as cURL", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("./#/app/graphql-api/surface");
    await page.locator(".grid-body [role=row]").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Send to Composer" }).click();
    await page.getByRole("link", { name: /^Composer/ }).click();
    await page.getByRole("navigation", { name: "Saved requests" }).getByRole("link").first().click();
    await expect(page.locator(".request-url")).toHaveText(/graphql\.bookshelf\.test\/graphql/);
    await expect(page.locator(".raw-editor textarea")).toHaveValue(/operationName/);
    await page.getByRole("button", { name: "Copy as cURL" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^curl [^]*-X 'POST'[^]*--url 'https:\/\/graphql\.bookshelf\.test\/graphql'$/);
    await page.screenshot({ path: "test-results/composer-graphql.png" });
  });
});
