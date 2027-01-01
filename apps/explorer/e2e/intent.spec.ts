import { expect, test, type Page } from "@playwright/test";

const PROFILE = "int_01M8QEDC0T000000000000000T";

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // A browser that asks for a favicon after a reload gets a 404: the explorer has none.
  page.on("console", (m) => m.type() === "error" && !m.location().url.endsWith("/favicon.ico") && errors.push(m.text()));
  return errors;
}

const saveButton = (page: Page) => page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^(Save|Saved|Saving)/ });

/** Opens the bundled example, then edits a copy of it in this browser. */
async function editableCopy(page: Page, view: string): Promise<void> {
  await page.goto(`./#/app/simple-spa/${view}`);
  await page.getByRole("button", { name: "Switch to Edit Mode" }).first().click();
  await expect(page).not.toHaveURL(/\/app\/simple-spa\//);
  await expect(saveButton(page)).toHaveText(/Saved/);
}

test.describe("what an Interaction does and who may use it (ADRs 0034 and 0035)", () => {
  test("an operation and intended-access rules set in the form show in the table and the matrix", async ({ page }) => {
    const errors = watchErrors(page);
    await editableCopy(page, `object/${PROFILE}?sel=${PROFILE}`);
    const form = page.getByLabel("Form");

    // What it does.
    await form.getByLabel("Action").selectOption("read");
    await form.getByLabel("Operation Entity").fill("User");
    await form.getByRole("option", { name: /User/ }).click();
    await form.getByLabel("Scope").selectOption("instance");

    // Who should be able to use it: nobody, except an administrator.
    await form.getByRole("button", { name: "Rule" }).click();
    await expect(form.getByLabel("Rule 1 who")).toHaveValue("anyone");
    await expect(form.getByLabel("Rule 1 access")).toHaveValue("denied");
    await form.getByLabel("Rule 1 note").fill("Set in a test.");
    await form.getByLabel("Rule 1 note").press("Enter");
    await form.getByRole("button", { name: "Rule" }).click();
    await form.getByLabel("Rule 2 who").selectOption("role");
    await expect(form.getByText("Not saved until it names a Role.")).toBeVisible();
    await form.getByLabel("Rule 2 Role").fill("Admin");
    await form.getByRole("option", { name: /Administrator/ }).click();
    await form.getByLabel("Rule 2 access").selectOption("allowed");
    await form.getByLabel("Rule 2 basis").selectOption("stated");
    await expect(form.getByRole("button", { name: /Intended access \(2\)/ })).toBeVisible();
    await page.screenshot({ path: "test-results/intent-form.png" });

    await page.keyboard.press("Control+s");
    await expect(saveButton(page)).toHaveText("Saved");

    // Still there after a reload, in the form and in the table.
    await page.reload();
    await expect(form.getByLabel("Action")).toHaveValue("read");
    await expect(form.getByLabel("Rule 1 note")).toHaveValue("Set in a test.");
    await expect(form.getByLabel("Rule 2 access")).toHaveValue("allowed");
    await page.goto(page.url().replace(/\/object\/.*$/, "/surface"));
    const row = page.getByRole("table", { name: "Interactions" }).getByRole("row", { name: /Get my profile/ });
    await expect(row).toContainText("read User (instance)");
    await expect(row.getByLabel("contradicts the intended access")).toHaveCount(1);

    // The matrix: Customer A got in, and the rules say a customer should not.
    await page.goto(page.url().replace(/\/surface.*$/, "/matrix"));
    const matrix = page.locator(".matrix tbody tr").filter({ hasText: "Get my profile" });
    await expect(matrix.locator("td.contradicts")).toHaveCount(1);
    await expect(matrix.locator("td.contradicts")).toContainText("intended: denied");
    await expect(matrix.locator("td.contradicts button")).toHaveAttribute("title", "Allowed, but the intended access is denied.");
    await expect(page.locator(".matrix-view .view-header")).toContainText("1 contradicts the intended access");
    // The example's own rules are shown too, and nothing there contradicts them.
    await expect(page.locator(".matrix tbody tr").filter({ hasText: "Get order" }).locator("td.contradicts")).toHaveCount(0);
    await expect(page.locator(".matrix tbody tr").filter({ hasText: "Get order" })).toContainText("intended: allowed, own objects");
    await page.getByLabel("Contradictions only").check();
    await expect(page.locator(".matrix tbody tr")).toHaveCount(1);
    await page.screenshot({ path: "test-results/intent-matrix.png" });
    expect(errors).toEqual([]);
  });
});
