import { expect, test, type Page } from "@playwright/test";

const LOGIN = "int_01M8QEDC0S000000000000000S";

/** Fails the test on any page error or console error. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const pane = (page: Page, name: string) => page.locator(`[data-pane="${name}"]`);

test.describe("workbench", () => {
  test("opens the default example in the three-pane shell and validates it in a worker", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./");
    await expect(page).toHaveURL(/#\/app\/simple-spa\/surface$/);
    await expect(pane(page, "explorer")).toBeVisible();
    await expect(pane(page, "inspector")).toBeVisible();
    await expect(page.getByRole("region", { name: "Surface" }).getByRole("row")).toHaveCount(10); // header, filters and 8 Interactions
    await expect(page.locator(".statusbar .validation-status")).toContainText("0 errors");
    await page.screenshot({ path: "test-results/surface.png" });
    expect(errors).toEqual([]);
  });

  test("selection lives in the URL and follows across views", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    await page.getByRole("row", { name: /auth\/login/ }).click();
    await expect(page).toHaveURL(new RegExp(`sel=${LOGIN}`));
    await expect(pane(page, "inspector").getByRole("heading", { name: "Log in" })).toBeVisible();
    await pane(page, "inspector").getByRole("tab", { name: "Relations" }).click();
    await expect(pane(page, "inspector").getByRole("tabpanel")).toContainText("interfaceRef");
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Graph" }).click();
    await expect(page).toHaveURL(new RegExp(`/graph\\?sel=${LOGIN}`));
    await expect(page.locator(`.gnode.selected[data-id="${LOGIN}"]`)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/surface/);
  });

  test("the Composer starts empty and lists what is sent to it", async ({ page }) => {
    const errors = watchErrors(page);
    const saved = page.getByRole("navigation", { name: "Saved requests" }).getByRole("listitem");
    await page.goto("./#/app/simple-spa/composer");
    await expect(page.locator(".composer-view")).toContainText("choose Send to Composer");
    await expect(page.locator(".request-url")).toHaveCount(0);

    // A Matrix cell selects; sending it stays in the Matrix.
    await page.goto("./#/app/simple-spa/matrix");
    const cell = page.locator("td.observed button.cell").nth(3);
    await cell.click();
    await expect(page).toHaveURL(/\/matrix\?sel=obs_/);
    for (let i = 0; i < 2; i++) {
      await cell.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Send to Composer" }).click();
    }
    await expect(page.locator(".statusbar")).toContainText("Sent to Composer as #2");
    await expect(page).toHaveURL(/\/matrix/);

    // Selecting another object does not open it, and the list survives a reload.
    await page.getByRole("link", { name: /^Composer/ }).click();
    await expect(saved).toHaveCount(2);
    await expect(page.locator(".composer-view")).toContainText("Choose a saved request");

    // The same Observation twice: each keeps its own State and values.
    const form = page.locator(".composer-form");
    await saved.nth(1).getByRole("link").click();
    await expect(form.getByRole("heading")).toContainText("#2");
    await form.getByRole("combobox", { name: "State" }).selectOption({ label: "Admin" });
    await expect(saved.nth(1)).toContainText("as Admin");
    await expect(saved.nth(0)).not.toContainText("as Admin");
    await saved.nth(0).getByRole("link").click();
    await expect(form.getByRole("heading")).toContainText("#1");
    await expect(form.getByRole("combobox", { name: "State" })).not.toHaveValue("st_01M8QEDC0E000000000000000E");
    await saved.getByRole("button", { name: "Remove #1 from the Composer" }).click();
    await expect(saved).toHaveCount(1);
    await saved.getByRole("link").click();
    await expect(page.locator(".request-url")).toContainText("https://");
    await page.reload();
    await expect(saved).toHaveCount(1);
    await expect(saved).toContainText("as Admin");
    await expect(page.locator(".request-url")).toContainText("https://");

    // Another Observation takes the item's place.
    await page.locator(".composer-form").getByRole("combobox", { name: "Observation" }).selectOption("");
    await expect(page).toHaveURL(/\/composer\/int_[^/?]+\?.*item=2/);
    await expect(saved).toHaveCount(1);
    await expect(saved.getByRole("link")).toHaveAttribute("aria-current", "true");
    await saved.getByRole("button", { name: /^Remove/ }).click();
    await expect(page.locator(".composer-view")).toContainText("choose Send to Composer");
    expect(errors).toEqual([]);
  });

  test("every example opens", async ({ page }) => {
    const errors = watchErrors(page);
    for (const slug of ["graphql-api", "oauth-flow", "soap-service", "simple-spa"]) {
      await page.goto(`./#/app/${slug}/surface`);
      await expect(page.locator(".app-picker")).toHaveValue(slug);
      await expect(page.locator(".statusbar")).toContainText(slug);
      await expect(page.locator(".statusbar .validation-status")).toContainText("errors");
    }
    expect(errors).toEqual([]);
  });

  test("pane layout is kept per view across reloads", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    await expect(page.getByRole("region", { name: "Surface" })).toBeVisible();
    await page.keyboard.press("]");
    await expect(page.getByRole("complementary", { name: "Inspector (collapsed)" })).toBeVisible();
    await page.getByRole("button", { name: "Model options" }).click();
    await page.getByRole("menuitemradio", { name: "Dock right" }).click();
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Inspector (collapsed)" })).toBeVisible();
    await expect(pane(page, "explorer")).toHaveClass(/dock-right/);
    // Other views keep the default layout.
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Validator" }).click();
    await expect(pane(page, "inspector")).toBeVisible();
    await expect(pane(page, "explorer")).toHaveClass(/dock-left/);
  });

  test("resizing a pane by dragging its edge", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    const explorer = pane(page, "explorer");
    const before = (await explorer.boundingBox())!.width;
    const handle = page.getByRole("separator", { name: "Resize Model" });
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 200, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await explorer.boundingBox())!.width).toBeGreaterThan(before + 100);
  });

  test("the Inspector detaches into a window that follows the selection", async ({ page, context }) => {
    await page.goto("./#/app/simple-spa/surface");
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      (async () => {
        await page.getByRole("button", { name: "Inspector options" }).click();
        await page.getByRole("menuitem", { name: "Open in new window" }).click();
      })(),
    ]);
    await expect(page.getByRole("complementary", { name: "Inspector (in another window)" })).toBeVisible();
    await page.getByRole("row", { name: /auth\/login/ }).click();
    // The second window loads the whole app first; allow for that when the suite runs in parallel.
    await expect(popup.getByRole("heading", { name: "Log in" })).toBeVisible({ timeout: 10_000 });
    await popup.close();
    await expect(pane(page, "inspector")).toBeVisible();
  });

  test("switches theme", async ({ page }) => {
    await page.goto("./#/app/simple-spa/surface");
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.screenshot({ path: "test-results/surface-light.png" });
  });

  test("the glossary is generated from the spec", async ({ page }) => {
    await page.goto("./#/glossary/type.interaction");
    await expect(page.getByRole("heading", { level: 1, name: "Interaction" })).toBeVisible();
    await page.goto("./#/glossary/rules");
    await expect(page.getByRole("region", { name: "Glossary" })).toContainText("WASMS-L002");
  });
});
