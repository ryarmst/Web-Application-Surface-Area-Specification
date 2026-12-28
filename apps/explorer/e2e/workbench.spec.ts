import { expect, test, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const SCALE = fileURLToPath(new URL("../fixtures/scale/", import.meta.url));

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

test.describe("applications", () => {
  test.skip(!existsSync(SCALE), "run `npm run scale-fixture` first");

  test("imports the scale fixture into browser storage and meets the load targets", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("./#/apps");
    await page.getByTestId("import-folder").setInputFiles(SCALE);
    await expect(page.getByRole("status")).toContainText("documents", { timeout: 30_000 });
    const row = page.locator("tr", { hasText: "This browser" }).first();
    const slug = await row.getAttribute("data-slug");

    const started = Date.now();
    await page.goto(`./#/app/${slug}/surface`);
    await expect(page.locator(".statusbar .validation-status")).toContainText("0 errors", { timeout: 10_000 });
    const loadAndValidate = Date.now() - started;
    console.log(`scale fixture: loaded and validated in ${loadAndValidate} ms`);
    expect(loadAndValidate).toBeLessThan(4000);
    await expect(page.getByRole("region", { name: "Surface" })).toContainText("1008 interactions");
    await page.screenshot({ path: "test-results/scale-surface.png" });

    // F7: the Surface Table scrolls through all rows smoothly: end to end in two seconds, about 500 rows a second.
    const grid = page.locator(".grid-scroll");
    const scrollFps = await grid.evaluate(async (el) => {
      let frames = 0;
      const start = performance.now();
      await new Promise<void>((done) => {
        const step = () => {
          frames++;
          el.scrollTop = ((performance.now() - start) / 2000) * el.scrollHeight;
          if (performance.now() - start < 2000) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      return frames / 2;
    });
    console.log(`scale fixture: table scrolled end to end at ${scrollFps} frames per second`);
    expect(scrollFps).toBeGreaterThan(40);

    // F7: an edit shows within 50 ms. Timed in the page, from the change event to the
    // repainted Save button (the store, schema check and React render, without Playwright's overhead).
    await grid.evaluate((el) => (el.scrollTop = 0));
    await page.locator(".grid-body .grid-row").first().click();
    await expect(pane(page, "inspector").getByLabel("Safety")).toBeVisible();
    const editMs = await page.evaluate(async () => {
      const select = document.querySelector<HTMLSelectElement>('[data-pane="inspector"] select[aria-label="Safety"]')!;
      const next = select.value === "destructive" ? "safe" : "destructive";
      const start = performance.now();
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, next);
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise<void>((done) => {
        const check = () => (document.querySelector(".btn.save")?.textContent?.includes("Save 1") ? done() : requestAnimationFrame(check));
        check();
      });
      return performance.now() - start;
    });
    console.log(`scale fixture: an edit was applied and shown in ${editMs.toFixed(1)} ms`);
    expect(editMs).toBeLessThan(50);
    await grid.focus();
    await page.keyboard.press("Control+z");
    await expect(page.locator(".btn.save")).toHaveText(/Saved/);

    // The matrix and the Validator mount their first 200 rows, and show the rest on request.
    for (const [view, rows] of [["matrix", ".matrix tbody tr"], ["validator", ".validator-table tbody tr"]] as const) {
      const start = Date.now();
      await page.goto(`./#/app/${slug}/${view}`);
      await expect(page.locator(rows).first()).toBeVisible();
      console.log(`scale fixture: ${view} shown in ${Date.now() - start} ms`);
      await expect(page.locator(rows)).toHaveCount(200);
      await page.getByRole("button", { name: "Show 200 more" }).click();
      await expect(page.locator(rows)).toHaveCount(400);
    }

    // The graph with every Interface open, then panned (F7: 60 fps with up to 500 nodes on screen).
    await page.goto(`./#/app/${slug}/graph`);
    await expect(page.locator(".gnode.zone").first()).toBeVisible();
    const opened = Date.now();
    await page.getByRole("button", { name: "Expand all" }).click();
    await expect(page.locator(".gnode.operation").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Laying out…")).toHaveCount(0, { timeout: 30_000 });
    console.log(`scale fixture: every Interface opened and laid out in ${Date.now() - opened} ms`);
    await page.getByRole("button", { name: "Fit to window" }).click();
    await page.waitForTimeout(300);
    const box = (await page.locator(".graph-canvas").boundingBox())!;
    /** Frames per second over one second while dragging the canvas. */
    const pan = async () => {
      const fps = page.evaluate(
        () =>
          new Promise<number>((done) => {
            let frames = 0;
            const start = performance.now();
            const tick = () => {
              frames++;
              if (performance.now() - start < 1000) requestAnimationFrame(tick);
              else done(frames);
            };
            requestAnimationFrame(tick);
          }),
      );
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      for (let i = 0; i < 30; i++) await page.mouse.move(box.x + box.width / 2 + i * 4, box.y + box.height / 2 + i * 2);
      await page.mouse.up();
      return fps;
    };
    const visibleNodes = () => page.evaluate(() => [...document.querySelectorAll(".graph-canvas .react-flow__node")].filter((n) => {
      const r = n.getBoundingClientRect();
      const c = document.querySelector(".graph-canvas")!.getBoundingClientRect();
      return r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom;
    }).length);
    const allFps = await pan();
    console.log(`scale fixture: panned with ${await visibleNodes()} nodes on screen (outlines) at ${allFps} frames per second`);
    await page.screenshot({ path: "test-results/scale-graph.png" });
    // Zoom in until about 500 nodes are on screen, as in the F7 target.
    for (let i = 0; i < 8 && (await visibleNodes()) > 500; i++) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(150);
    }
    const target = await visibleNodes();
    const targetFps = await pan();
    console.log(`scale fixture: panned with ${target} nodes on screen at ${targetFps} frames per second`);
    expect(targetFps).toBeGreaterThan(40);

    // Rename and delete from the Apps page.
    await page.goto("./#/apps");
    await page.locator(`tr[data-slug="${slug}"]`).getByRole("button", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "New name" }).fill("Scale fixture");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(`tr[data-slug="${slug}"]`)).toContainText("Scale fixture");
    page.once("dialog", (d) => d.accept());
    await page.locator(`tr[data-slug="${slug}"]`).getByRole("button", { name: "Delete" }).click();
    await expect(page.locator(`tr[data-slug="${slug}"]`)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
