import { expect, test, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Speed, against the targets in notes/archive/explorer-plan.md (F7). playwright.config.ts runs this file alone, after the
// others: a test that runs at the same time takes the processor from it. The first of several samples also compiles the
// explorer's code, so the middle one counts.

const SCALE = fileURLToPath(new URL("../fixtures/scale/", import.meta.url));

/** Fails the test on any page error or console error. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const pane = (page: Page, name: string) => page.locator(`[data-pane="${name}"]`);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;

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
    const scrolls: number[] = [];
    for (let i = 0; i < 3; i++)
      scrolls.push(
        await grid.evaluate(async (el) => {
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
        }),
      );
    const scrollFps = median(scrolls);
    console.log(`scale fixture: table scrolled end to end at ${scrollFps} frames per second (${scrolls.join(", ")})`);
    expect(scrollFps).toBeGreaterThan(40);

    // F7: an edit shows within 50 ms. Timed in the page, from the change event to the
    // repainted Save button (the store, schema check and React render, without Playwright's overhead).
    await grid.evaluate((el) => (el.scrollTop = 0));
    await page.locator(".grid-body .grid-row").first().click();
    await expect(pane(page, "inspector").getByLabel("Safety")).toBeVisible();
    const edits: number[] = [];
    for (let i = 0; i < 5; i++) {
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
      edits.push(Math.round(editMs * 10) / 10);
      await grid.focus();
      await page.keyboard.press("Control+z");
      await expect(page.locator(".btn.save")).toHaveText(/Saved/);
    }
    const editMs = median(edits);
    console.log(`scale fixture: an edit was applied and shown in ${editMs} ms (${edits.join(", ")})`);
    expect(editMs).toBeLessThan(50);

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
    const pans: number[] = [];
    for (let i = 0; i < 5; i++) pans.push(await pan());
    const targetFps = median(pans);
    console.log(`scale fixture: panned with ${target} nodes on screen at ${targetFps} frames per second (${pans.join(", ")})`);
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
