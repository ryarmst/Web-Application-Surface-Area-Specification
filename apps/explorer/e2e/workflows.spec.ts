import { expect, test, type Page } from "@playwright/test";

const ORDER = "wf_01M8QEDC120000000000000012";

/** The sample application's editable copy, on a Workflow. */
async function edit(page: Page) {
  await page.goto(`./#/app/simple-spa/workflows/${ORDER}`);
  await page.getByRole("button", { name: "Switch to Edit Mode" }).click();
  await expect(page.getByRole("complementary", { name: "Steps to add" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workflows" })).toBeVisible();
}
const names = (page: Page) => page.locator(".wblock.step .wblock-head strong");
const settings = (page: Page) => page.getByRole("region", { name: "Block settings" });

test.describe("Workflows", () => {
  test("a template's Workflow can be read but not changed", async ({ page }) => {
    await page.goto("./#/app/simple-spa/graph");
    await page.getByRole("link", { name: "Workflows" }).click();
    await page.getByRole("combobox", { name: "Workflow", exact: true }).selectOption({ label: "Place and view an order" });
    await expect(names(page)).toHaveText(["create", "view"]);
    await page.locator(".wblock", { hasText: "view" }).first().click();
    await expect(settings(page).getByRole("combobox", { name: "Value of orderId" })).toBeDisabled();
    await expect(page.getByRole("complementary", { name: "Steps to add" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove step" })).toHaveCount(0);
  });

  test("builds a Workflow from Interactions, by click, drag and settings", async ({ page }) => {
    await edit(page);
    const palette = page.getByRole("complementary", { name: "Steps to add" });
    await palette.getByRole("button", { name: /Get order/ }).click();
    await expect(names(page)).toHaveText(["create", "view", "getOrder"]);
    await expect(settings(page)).toContainText("getOrder");

    // Draw a line from the first step's output to the new step's input.
    const lines = page.locator(".gedge.e-value");
    const before = await lines.count();
    const from = page.locator('.wblock[data-id="steps/0"] [data-handleid="out:orderId"]');
    const to = page.locator('.wblock[data-id="steps/2"] [data-handleid="in:orderId"]');
    await from.dragTo(to);
    await expect(lines).toHaveCount(before + 1);
    await expect(settings(page).getByRole("combobox", { name: "Value of orderId" })).toHaveValue("$steps.create.outputs.orderId");

    // A later step's output cannot fill an earlier input.
    await page.locator('.wblock[data-id="steps/2"] [data-handleid="out:total"]').dragTo(page.locator('.wblock[data-id="steps/0"] [data-handleid="in:items"]'));
    await expect(lines).toHaveCount(before + 1);

    // Drop another Interaction between the first two steps.
    const second = (await page.locator('.wblock[data-id="steps/1"]').boundingBox())!;
    const canvas = (await page.locator(".workflow-canvas").boundingBox())!;
    await palette.getByRole("button", { name: /Get my profile/ }).dragTo(page.locator(".workflow-canvas"), { targetPosition: { x: second.x - canvas.x - 10, y: 200 } });
    await expect(names(page)).toHaveText(["create", "getMyProfile", "view", "getOrder"]);

    // Every edit is one undo step.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(names(page)).toHaveText(["create", "view", "getOrder"]);
    await page.getByRole("button", { name: /^Save \d/ }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
    await page.reload();
    await expect(names(page)).toHaveText(["create", "view", "getOrder"]);
  });

  test("moves, renames, disconnects and removes steps", async ({ page }) => {
    await edit(page);
    const block = (n: number) => page.locator(`.wblock[data-id="steps/${n}"]`);
    // Drag the first step past the second.
    const a = (await block(0).boundingBox())!;
    const b = (await block(1).boundingBox())!;
    await page.mouse.move(a.x + 60, a.y + 12);
    await page.mouse.down();
    await page.mouse.move(a.x + 90, a.y + 20, { steps: 4 });
    await page.mouse.move(b.x + b.width - 20, b.y + 20, { steps: 8 });
    await page.mouse.up();
    await expect(names(page)).toHaveText(["view", "create"]);
    await expect(block(0)).toContainText("from a later step");
    await settings(page).getByRole("button", { name: "Move earlier" }).click();
    await expect(names(page)).toHaveText(["create", "view"]);

    const name = settings(page).getByRole("textbox", { name: "Step name" });
    await name.fill("view");
    await name.press("Enter");
    await expect(settings(page).getByRole("alert")).toHaveText("Another step is named view.");
    await name.fill("place");
    await name.press("Enter");
    await expect(names(page)).toHaveText(["place", "view"]);

    await block(1).click();
    const value = settings(page).getByRole("combobox", { name: "Value of orderId" });
    await expect(value).toHaveValue("$steps.place.outputs.orderId");
    await value.selectOption("literal");
    await settings(page).getByRole("textbox", { name: "Typed value of orderId" }).fill("ord_1");
    await settings(page).getByRole("textbox", { name: "Typed value of orderId" }).press("Enter");
    await expect(block(1)).toContainText("“ord_1”");

    // Delete acts on the step, not on the Interaction it uses.
    await block(1).click();
    await page.keyboard.press("Delete");
    await expect(names(page)).toHaveText(["place"]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await block(0).click();
    await expect(page.getByRole("button", { name: "Remove step" })).toBeDisabled();
  });

  test("draws and edits IF/ELSE branches", async ({ page }) => {
    await edit(page);
    const palette = page.getByRole("complementary", { name: "Steps to add" });
    await palette.getByRole("button", { name: /Get my profile/ }).click();
    await expect(names(page)).toHaveText(["create", "view", "getMyProfile"]);
    const block = (n: number) => page.locator(`.wblock[data-id="steps/${n}"]`);
    const branches = page.locator(".gedge.e-branch");
    // Anywhere on the block will do.
    const from = (await block(0).locator('[data-handleid="rule:+"]').boundingBox())!;
    const to = (await block(2).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 100, to.y + 60, { steps: 10 });
    await page.mouse.up();
    await expect(branches).toHaveCount(1);
    await expect(block(0)).toContainText("→ getMyProfile");

    // The settings open on the new rule.
    const rule = settings(page).getByRole("listitem", { name: "When it succeeds: rule 1" });
    const condition = rule.getByRole("textbox", { name: "Criterion 1 condition" }).or(rule.getByRole("combobox", { name: "Criterion 1 condition" }));
    await condition.fill("$statusCode == 202");
    await condition.press("Enter");
    await expect(block(0)).toContainText("if status == 202");
    const otherwise = settings(page).getByRole("combobox", { name: "When it succeeds: otherwise" });
    await expect(otherwise.locator("option:checked")).toHaveText("Continue to view");
    await expect(page.locator(".gedge.e-order:not(.e-branch)")).toHaveCount(4);
    await otherwise.selectOption({ label: "End the Workflow: success" });
    await expect(block(0)).toContainText("→ end");
    await expect(page.locator(".gedge.e-order:not(.e-branch)")).toHaveCount(3);
    await settings(page).getByRole("combobox", { name: "When it fails: otherwise" }).selectOption({ label: "Retry this step" });
    await expect(block(0)).toContainText("retry 3×");

    // Removing the step a branch goes to removes the branch.
    await block(2).click();
    await page.keyboard.press("Delete");
    await expect(branches).toHaveCount(0);
    await expect(page.locator(".statusbar .validation-status")).toContainText("0 errors");
  });

  test("computes a value between two steps", async ({ page }) => {
    await edit(page);
    await page.locator('.wblock[data-id="steps/0"]').click();
    await page.getByRole("complementary", { name: "Steps to add" }).getByRole("button", { name: /Computation/ }).click();
    await expect(names(page)).toHaveText(["create", "compute", "view"]);
    const port = (step: number, id: string) => page.locator(`.wblock[data-id="steps/${step}"] [data-handleid="${id}"]`);

    await settings(page).getByRole("combobox", { name: "Function" }).selectOption({ label: "Add to a number" });
    await port(0, "out:orderId").dragTo(port(1, "in:value"));
    await expect(settings(page).getByRole("combobox", { name: "Value of value" })).toHaveValue("$steps.create.outputs.orderId");
    await settings(page).getByRole("combobox", { name: "Value of by" }).selectOption({ label: "Typed value" });
    const by = settings(page).getByRole("textbox", { name: "Typed value of by" });
    await by.fill("2");
    await by.press("Enter");
    await port(1, "out:value").dragTo(port(2, "in:orderId"));
    await expect(page.locator('.wblock[data-id="steps/2"] .port.in', { hasText: "orderId" })).not.toContainText("from");
    await page.locator('.wblock[data-id="steps/2"]').click();
    await expect(settings(page).getByRole("combobox", { name: "Value of orderId" })).toHaveValue("$steps.compute.outputs.value");

    // The value stays connected when the function changes; a branch can use the result.
    await page.locator('.wblock[data-id="steps/1"]').click();
    await settings(page).getByRole("combobox", { name: "Function" }).selectOption({ label: "Hash with SHA-256" });
    await expect(settings(page).getByRole("combobox", { name: "Value of input" })).toHaveValue("$steps.create.outputs.orderId");
    await settings(page).getByRole("combobox", { name: "Value of encoding" }).selectOption("base64");
    await settings(page).getByRole("radio", { name: "What happens next" }).click();
    await settings(page).getByRole("button", { name: "Add a condition" }).click();
    await expect(page.locator('.wblock[data-id="steps/1"]')).toContainText("if value == 1");
    await expect(page.locator(".statusbar .validation-status")).toContainText("0 errors");
  });
});
