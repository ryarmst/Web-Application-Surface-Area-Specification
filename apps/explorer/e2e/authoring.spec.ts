import { expect, test, type Page } from "@playwright/test";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";
const RATE_LIMITED = "obs_01M8QEDC170000000000000017";

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const pane = (page: Page, name: string) => page.locator(`[data-pane="${name}"]`);
const saveButton = (page: Page) => page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^(Save|Saved|Saving)/ });

/** Opens the bundled example, then edits a copy of it in this browser. Returns the copy's slug. */
async function editableCopy(page: Page, view = "surface", query = ""): Promise<string> {
  await page.goto(`./#/app/simple-spa/${view}${query}`);
  await page.getByRole("button", { name: "Edit a copy" }).first().click();
  await expect(page).not.toHaveURL(/\/app\/simple-spa\//);
  await expect(saveButton(page)).toHaveText(/Saved/);
  return /#\/app\/([^/]+)\//.exec(page.url())![1]!;
}

test.describe("authoring", () => {
  test("a bundled example is read-only until copied", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    await expect(page.getByRole("button", { name: "Edit a copy" }).first()).toBeVisible();
    await page.getByRole("row", { name: /auth\/login/ }).click();
    await expect(pane(page, "inspector").getByLabel("Safety")).toHaveCount(0);
    await page.getByRole("row", { name: /auth\/login/ }).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Delete…" })).toHaveCount(0);
  });

  test("inline edits are undoable, saved on Ctrl+S and still there after a reload", async ({ page }) => {
    const errors = watchErrors(page);
    await editableCopy(page);
    await page.getByRole("row", { name: /auth\/login/ }).click();
    const inspector = pane(page, "inspector");
    await inspector.getByLabel("Safety").selectOption("destructive");
    await expect(saveButton(page)).toHaveText("Save 1");
    await expect(page.getByRole("row", { name: /auth\/login/ })).toContainText("destructive");
    await expect(inspector.locator(".unsaved-dot")).toBeVisible();

    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("Control+z");
    await expect(saveButton(page)).toHaveText("Saved");
    await expect(page.getByRole("row", { name: /auth\/login/ })).not.toContainText("destructive");
    await page.keyboard.press("Control+Shift+Z");
    await expect(saveButton(page)).toHaveText("Save 1");

    await inspector.getByLabel("Description").fill("Exchanges credentials for a token. Edited in a test.");
    await inspector.getByLabel("Description").press("Control+Enter");
    await expect(saveButton(page)).toHaveText("Save 1");
    await page.keyboard.press("Control+s");
    await expect(saveButton(page)).toHaveText("Saved");
    await expect(page.locator(".statusbar")).toContainText("No unsaved changes");

    await page.reload();
    await page.getByRole("row", { name: /auth\/login/ }).click();
    await expect(pane(page, "inspector").getByLabel("Safety")).toHaveValue("destructive");
    await expect(pane(page, "inspector").getByLabel("Description")).toHaveValue(/Edited in a test/);
    expect(errors).toEqual([]);
  });

  test("table rows can be ticked for bulk actions and simple cells edited in place", async ({ page }) => {
    await editableCopy(page);
    const grid = page.getByRole("table", { name: "Interactions" });
    await grid.getByRole("checkbox", { name: /Select POST/ }).first().check();
    await grid.getByRole("row", { name: /auth\/logout/ }).click({ modifiers: ["Control"] });
    const bar = page.getByRole("toolbar", { name: "Bulk actions" });
    await expect(bar).toContainText("2 Interactions selected");
    await bar.getByRole("button", { name: "Review" }).click();
    await page.getByRole("menuitem", { name: "in-progress" }).click();
    await expect(grid.getByRole("row", { name: /auth\/logout/ })).toContainText("in-progress");
    await expect(grid.getByRole("row", { name: /Select POST/ }).first()).toContainText("in-progress");
    await expect(saveButton(page)).toHaveText("Save 2");
    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("Control+a");
    await expect(bar).toContainText("8 Interactions selected");

    await bar.getByRole("button", { name: "Add tag…" }).click();
    await bar.getByLabel("Tag").fill("sprint-4");
    await bar.getByLabel("Tag").press("Enter");
    await page.screenshot({ path: "test-results/bulk.png" });
    await bar.getByRole("button", { name: "Clear selection" }).click();
    await expect(bar).toHaveCount(0);

    const row = grid.getByRole("row", { name: /auth\/login/ });
    const groupCell = row.locator(".grid-cell.editable").filter({ hasText: "Authentication" });
    await groupCell.dblclick();
    await row.getByLabel("Edit Group").fill("Identity");
    await row.getByLabel("Edit Group").press("Enter");
    await expect(row).toContainText("Identity");
    await expect(page).not.toHaveURL(/\/object\//);
  });

  test("quick capture adds an Observation to a matching Interaction and stores the exchange", async ({ page }) => {
    const errors = watchErrors(page);
    await editableCopy(page);
    await page.getByRole("button", { name: "Capture" }).click();
    const dialog = page.getByRole("dialog", { name: "Capture HTTP" });
    await dialog.getByLabel("Request").fill(
      ["GET /orders/7c9e6679-7425-40de-944b-e07fc1f90ae7 HTTP/1.1", "Host: api.acme-store.test", "Authorization: Bearer eyJhbGciOi", "Accept: application/json", ""].join("\n"),
    );
    await dialog.getByLabel("Response").fill(["HTTP/1.1 404 Not Found", "Content-Type: application/json; charset=utf-8", "", '{"error":"not_found"}'].join("\n"));
    const result = dialog.getByLabel("Capture result");
    await expect(result).toContainText("Get order");
    await expect(dialog.getByLabel("Disposition")).toHaveValue("not-found");
    await dialog.getByLabel("State").selectOption({ label: "Customer B" });
    await page.screenshot({ path: "test-results/capture.png" });
    await dialog.getByRole("button", { name: "Add Observation" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/sel=obs_/);
    const inspector = pane(page, "inspector");
    await expect(inspector.getByRole("heading", { name: "Customer B" })).toBeVisible();
    await expect(inspector.getByLabel("Disposition")).toHaveValue("not-found");
    await inspector.getByRole("tab", { name: "Evidence" }).click();
    await expect(inspector.getByRole("tabpanel")).toContainText("404");
    await expect(page.locator(".statusbar")).toContainText("5 exchanges");
    await page.keyboard.press("Control+s");
    await expect(saveButton(page)).toHaveText("Saved");
    expect(errors).toEqual([]);
  });

  test("quick capture of an unknown cURL request scaffolds a new Interaction with parameters", async ({ page }) => {
    await editableCopy(page);
    await page.keyboard.press("Shift+N");
    const dialog = page.getByRole("dialog", { name: "Capture HTTP" });
    await dialog.getByLabel("Request").fill(`curl 'https://api.acme-store.test/carts/42/items?expand=prices' -X POST -H 'Content-Type: application/json' --data-raw '{"productId":"p-1","quantity":2}'`);
    await expect(dialog.getByLabel("Capture result")).toContainText("New: POST /carts/{cartId}/items");
    await dialog.getByRole("checkbox", { name: "Record an Observation" }).uncheck();
    await dialog.getByRole("button", { name: "Create Interaction" }).click();
    await expect(page).toHaveURL(/sel=int_/);
    const inspector = pane(page, "inspector");
    await expect(inspector.getByRole("heading", { name: "POST /carts/{cartId}/items" })).toBeVisible();
    await page.keyboard.press("e");
    await expect(page).toHaveURL(/\/object\/int_/);
    const form = page.getByLabel("Form");
    await expect(form.getByLabel("Parameter 1 name")).toHaveValue("cartId");
    await expect(form.getByLabel("Parameter 2 name")).toHaveValue("expand");
    await expect(form.getByLabel("Parameter 3 name")).toHaveValue("productId");
    await expect(form.getByLabel("Parameter 4 name")).toHaveValue("quantity");
    await page.screenshot({ path: "test-results/expanded-editor.png" });
  });

  test("the JSON editor marks schema errors where they are and applies valid changes", async ({ page }) => {
    await editableCopy(page, "object", `/${LOGIN}?sel=${LOGIN}`);
    // The expanded editor opens on the form; the JSON is one click away.
    await expect(page.getByTestId("json-editor")).toHaveCount(0);
    await page.getByRole("group", { name: "Editor layout" }).getByRole("button", { name: "Both" }).click();
    const editor = page.getByTestId("json-editor").locator(".cm-content");
    await expect(editor).toContainText('"safety": "state-changing"');
    await editor.click();
    await page.keyboard.press("Control+f");
    await page.keyboard.type('"state-changing"');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    // Replace the selected match with a value the schema rejects.
    await page.keyboard.type('"sometimes"');
    await expect(page.locator(".cm-lintRange-error").first()).toBeVisible();
    await page.keyboard.press("Control+Enter");
    await expect(saveButton(page)).toHaveText("Save 1");
    await expect(page.getByLabel("Form").getByLabel("Safety")).toHaveValue("sometimes");
    await page.keyboard.press("Control+s");
    await expect(page.locator(".statusbar")).toContainText(/does not match the schema/);
    await expect(saveButton(page)).toHaveText("Save 1");
    await page.getByLabel("Form").getByLabel("Safety").selectOption("safe");
    await expect(page.getByTestId("json-editor").locator(".cm-content")).toContainText('"safety": "safe"');
    await page.keyboard.press("Control+s");
    await expect(saveButton(page)).toHaveText("Saved");
  });

  test("the Criterion tester checks a signature against linked evidence", async ({ page }) => {
    await editableCopy(page, "object", `/${RATE_LIMITED}?sel=${RATE_LIMITED}`);
    const form = page.getByLabel("Form");
    await form.getByRole("button", { name: "Test" }).click();
    await expect(form.getByRole("status")).toHaveText("All criteria hold");
    await form.getByLabel("Criterion 1 condition").fill("$statusCode == 200");
    await form.getByLabel("Criterion 1 condition").press("Enter");
    await expect(form.getByRole("status")).toContainText("of");
    await expect(form.locator(".resolved").first()).toContainText("$statusCode = 429");
    await page.screenshot({ path: "test-results/criterion-tester.png" });
    await form.getByLabel("Test against").selectOption("paste");
    await form.getByLabel("Response to test").fill("HTTP/1.1 200 OK\nContent-Type: application/json\n\n{}");
    await expect(form.locator(".verdict.pass").first()).toBeVisible();
  });

  test("evidence diff compares two Observations and records field access", async ({ page }) => {
    await editableCopy(page, "surface", `?sel=${LOGIN}`);
    await pane(page, "inspector").getByRole("button", { name: "Compare evidence" }).click();
    const dialog = page.getByRole("dialog", { name: /Compare evidence/ });
    const table = dialog.getByRole("table", { name: "Differences" });
    await expect(table).toContainText("/accessToken");
    await expect(table).toContainText("429");
    await page.screenshot({ path: "test-results/evidence-diff.png" });
    await table.getByRole("row", { name: /\/accessToken/ }).getByRole("button", { name: "Record" }).click();
    await expect(table.getByRole("row", { name: /\/accessToken/ })).toContainText("recorded");
    await expect(saveButton(page)).toHaveText("Save 1");
  });

  test("creating and deleting objects warns about references and can be undone", async ({ page }) => {
    await editableCopy(page);
    await page.getByRole("group", { name: "Editing" }).getByRole("button", { name: "New" }).click();
    await page.getByRole("menuitem", { name: "Principal and State…" }).click();
    const create = page.getByRole("dialog", { name: "New Principal and State" });
    await create.getByLabel("Principal name").fill("Customer C");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(pane(page, "inspector").getByRole("heading", { name: "Signed in as Customer C" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Signed in as Customer C" })).toBeVisible();
    await expect(saveButton(page)).toHaveText("Save 2");

    // Delete the Customer A State: its Observations depend on it, and other objects refer to it.
    await page.goto(page.url().replace(/surface.*$/, "surface?type=state"));
    await page.getByRole("row", { name: /Customer A/ }).first().click();
    await page.locator(".grid-scroll").focus();
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("dialog", { name: /Delete/ });
    await expect(dialog).toContainText("Observations made as this State");
    await page.screenshot({ path: "test-results/delete.png" });
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("row", { name: /Customer A/ })).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expect(page.getByRole("row", { name: /Customer A/ }).first()).toBeVisible();
  });

  test("a detached Inspector shows unsaved edits made in the main window", async ({ page, context }) => {
    await editableCopy(page, "surface", `?sel=${GET_ORDER}`);
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      (async () => {
        await page.getByRole("button", { name: "Inspector options" }).click();
        await page.getByRole("menuitem", { name: "Open in new window" }).click();
      })(),
    ]);
    await expect(popup.getByRole("heading", { name: "Get order" })).toBeVisible({ timeout: 10_000 });
    await page.getByRole("row", { name: /orders\/\{orderId\}/ }).dblclick();
    const name = page.getByLabel("Form").getByLabel("Name", { exact: true });
    await name.fill("Read an order");
    await name.press("Enter");
    await expect(popup.getByRole("heading", { name: "Read an order" })).toBeVisible();
    await popup.getByLabel("Description", { exact: true }).fill("Edited in the detached window.");
    await popup.getByLabel("Description", { exact: true }).press("Control+Enter");
    await expect(page.getByLabel("Form").getByLabel("Description", { exact: true })).toHaveValue("Edited in the detached window.");
  });

  test("export downloads a zip of the export folder", async ({ page }) => {
    const slug = await editableCopy(page);
    await page.getByRole("button", { name: "Search" }).click();
    await page.keyboard.type("export");
    const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
    expect(download.suggestedFilename()).toBe(`${slug}.zip`);
    await expect(page.locator(".statusbar")).toContainText(/Exported 4\d files/);
  });

  test("review E2 fixes: base URL typing, Ctrl+S in the JSON editor, filtered bulk actions, dialog shortcuts, separate tabs", async ({ page, context }) => {
    const errors = watchErrors(page);
    await editableCopy(page);

    // E2-B1: "https://" on the way to a URL used to crash the page.
    await page.getByRole("group", { name: "Editing" }).getByRole("button", { name: "New" }).click();
    await page.getByRole("menuitem", { name: "Target Scope…" }).click();
    const create = page.getByRole("dialog", { name: "New Target Scope" });
    await create.getByLabel("Base URL").pressSequentially("https://api.new.test");
    await expect(create).toContainText("Matches ^https://api\\.new\\.test(/|$)");

    // E2-M3: single-key shortcuts do nothing behind a dialog.
    await create.getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.press("g");
    await page.keyboard.press("m");
    await expect(page).toHaveURL(/\/surface/);
    await create.getByRole("button", { name: "Cancel" }).click();

    // E2-B8: a filter that hides ticked rows leaves them out of bulk actions.
    const grid = page.getByRole("table", { name: "Interactions" });
    await grid.getByRole("row", { name: /auth\/login/ }).click({ modifiers: ["Control"] });
    await grid.getByRole("row", { name: /auth\/logout/ }).click({ modifiers: ["Control"] });
    const bar = page.getByRole("toolbar", { name: "Bulk actions" });
    await expect(bar).toContainText("2 Interactions selected");
    await page.getByLabel("Filter interactions").fill("logout");
    await expect(bar).toContainText("1 Interaction selected");
    await expect(bar).toContainText("1 more hidden by the filter");
    await page.getByLabel("Filter interactions").fill("");

    // E2-B5: another tab on the same application does not follow this one.
    const other = await context.newPage();
    await other.goto(page.url().replace(/\?.*$/, ""));
    await expect(other.getByRole("region", { name: "Surface" })).toBeVisible();
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Graph" }).click();
    await expect(page).toHaveURL(/\/graph/);
    await other.waitForTimeout(500);
    await expect(other).toHaveURL(/\/surface/);
    await other.close();

    // E2-B4: Ctrl+S while typing in the JSON editor saves what is on screen.
    await page.goto(page.url().replace(/\/graph.*$/, `/object/${LOGIN}?sel=${LOGIN}`));
    await page.getByRole("group", { name: "Editor layout" }).getByRole("button", { name: "JSON" }).click();
    const editor = page.getByTestId("json-editor").locator(".cm-content");
    await expect(editor).toContainText('"name": "Log in"');
    await editor.click();
    await page.keyboard.press("Control+f");
    await page.keyboard.type('"Log in"');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.keyboard.type('"Sign in"');
    await page.keyboard.press("Control+s");
    await expect(saveButton(page)).toHaveText("Saved");
    await expect(page.locator(".object-header h1")).toHaveText("Sign in");
    expect(errors).toEqual([]);
  });
});
