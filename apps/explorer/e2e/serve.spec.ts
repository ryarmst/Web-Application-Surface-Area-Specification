import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The explorer as `wasms serve` runs it (plan E3): needs `npm run build` (the CLI and the explorer).
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const LOGIN = "int_01M8QEDC0S000000000000000S";

interface Running {
  port: number;
  url: string;
  close(): Promise<void>;
}

let root: string;
let server: Running;
let context: BrowserContext;
let page: Page;
let edited: string;

const pane = (name: string) => page.locator(`[data-pane="${name}"]`);
const saveButton = () => page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^(Save|Saved|Saving)/ });
const loginFile = () => join(root, "simple-spa", "interactions", `${LOGIN}.json`);

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const dir = await mkdtemp(join(tmpdir(), "wasms-e2e-"));
  root = join(dir, "workspace");
  await cp(join(REPO, "examples"), root, { recursive: true });
  edited = join(dir, "edited.txt");
  const editor = join(dir, "editor.mjs");
  await writeFile(editor, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(edited)}, process.argv[2]);`);
  const { startServer } = (await import(join(REPO, "packages/cli/dist/serve.js"))) as { startServer(o: Record<string, unknown>): Promise<Running> };
  server = await startServer({ root, port: 0, ui: join(REPO, "apps/explorer/dist"), editor: `"${process.execPath}" "${editor}"` });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
  await server?.close();
});

test("without the printed address the page asks for it", async () => {
  await page.goto(`http://127.0.0.1:${server.port}/`);
  await expect(page.getByRole("heading", { name: "Not signed in" })).toBeVisible();
});

test("the printed address signs in once, leaves no token in the address, and survives a reload", async () => {
  await page.goto(server.url);
  // The workspace's first application, not the bundled example of the same kind (review B3).
  await expect(page).toHaveURL(/#\/app\/graphql-api\/surface/);
  expect(page.url()).not.toContain("auth=");
  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === "wasms_session")).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Workspace folder");
  await expect(page.locator(".statusbar")).toContainText("graphql-api");

  // The token was used up: a second browser cannot sign in with it.
  const other = await page.context().browser()!.newContext();
  const second = await other.newPage();
  await second.goto(server.url);
  await expect(second.getByRole("heading", { name: "Not signed in" })).toBeVisible();
  await other.close();
});

test("the Applications page manages the workspace folders", async () => {
  await page.goto(`http://127.0.0.1:${server.port}/#/apps`);
  await expect(page.locator(".page-note")).toContainText(root);
  const row = page.locator('tr[data-slug="oauth-flow"]');
  await expect(row).toContainText("Workspace folder");
  await row.getByRole("button", { name: "Rename" }).click();
  await row.getByLabel("New name").fill("OAuth (renamed)");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row).toContainText("OAuth (renamed)");
  expect(JSON.parse(await readFile(join(root, "oauth-flow", "application.json"), "utf8"))).toMatchObject({ name: "OAuth (renamed)" });

  const spa = page.locator('tr[data-slug="simple-spa"]');
  await spa.getByRole("button", { name: "Copy" }).click();
  await expect(page.locator('tr[data-slug^="acme-store"]')).toHaveCount(1);
  const copy = page.locator('tr[data-slug^="acme-store"]');
  const slug = await copy.getAttribute("data-slug");
  expect(JSON.parse(await readFile(join(root, slug!, "application.json"), "utf8"))).toMatchObject({ name: expect.stringContaining("(copy)") });
  page.once("dialog", (d) => void d.accept());
  await copy.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator('tr[data-slug^="acme-store"]')).toHaveCount(0);
  await expect(page.locator(".notice")).toContainText(".wasms/trash");

  await spa.getByRole("button", { name: "Open folder" }).click();
  await expect.poll(() => readFile(edited, "utf8").catch(() => "")).toBe(join(root, "simple-spa"));
});

test("Ctrl+S in a table cell saves what is typed there, and loading logs no error", async () => {
  const errors: string[] = [];
  const watch = (m: { type(): string; text(): string }) => void (m.type() === "error" && errors.push(m.text()));
  page.on("console", watch);
  await page.goto(`http://127.0.0.1:${server.port}/#/app/simple-spa/surface`);
  await page.reload();
  const original = await readFile(loginFile(), "utf8");
  const cell = page.getByRole("row", { name: /auth\/login/ }).getByText("Log in", { exact: true });
  await cell.dblclick();
  await page.getByLabel("Edit Name").fill("Sign in");
  await page.keyboard.press("Control+s");
  await expect(page.locator(".statusbar")).toContainText("Saved 1 document");
  expect(JSON.parse(await readFile(loginFile(), "utf8"))).toMatchObject({ name: "Sign in" });
  await page.keyboard.press("Control+s");
  await expect(page.locator(".statusbar")).toContainText("Everything is saved");
  page.off("console", watch);
  expect(errors).toEqual([]);
  await writeFile(loginFile(), original);
  await expect(page.getByRole("row", { name: /auth\/login/ })).toContainText("Log in");
});

test("an edit saves to the file on disk", async () => {
  await page.goto(`http://127.0.0.1:${server.port}/#/app/simple-spa/surface`);
  await page.getByRole("row", { name: /auth\/login/ }).click();
  await pane("inspector").getByLabel("Safety").selectOption("destructive");
  await expect(saveButton()).toHaveText("Save 1");
  await page.keyboard.press("Control+s");
  await expect(saveButton()).toHaveText("Saved");
  await expect.poll(async () => JSON.parse(await readFile(loginFile(), "utf8")).safety).toBe("destructive");
});

test("a file changed in another program reloads in the explorer", async () => {
  await page.getByRole("row", { name: /auth\/login/ }).click();
  const doc = JSON.parse(await readFile(loginFile(), "utf8")) as Record<string, unknown>;
  await writeFile(loginFile(), JSON.stringify({ ...doc, name: "Signed in from an IDE" }, null, 2));
  await expect(page.locator(".statusbar")).toContainText("Reloaded 1 document changed on disk");
  await expect(pane("inspector")).toContainText("Signed in from an IDE");
  await expect(saveButton()).toHaveText("Saved");
});

test("an unsaved edit is kept when its file changes on disk", async () => {
  await pane("inspector").getByLabel("Safety").selectOption("state-changing");
  await expect(saveButton()).toHaveText("Save 1");
  const doc = JSON.parse(await readFile(loginFile(), "utf8")) as Record<string, unknown>;
  await writeFile(loginFile(), JSON.stringify({ ...doc, description: "Changed on disk meanwhile" }, null, 2));
  await expect(page.locator(".statusbar")).toContainText("changed on disk while you were editing it");
  await expect(pane("inspector").getByLabel("Safety")).toHaveValue("state-changing");
  // Saving asks first, showing both versions; cancelling writes nothing.
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "Changed by another program" });
  await expect(dialog).toContainText("Changed on disk meanwhile");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(saveButton()).not.toHaveText("Saved");
  expect(JSON.parse(await readFile(loginFile(), "utf8")).description).toBe("Changed on disk meanwhile");
  await page.keyboard.press("Control+s");
  await dialog.getByRole("button", { name: "Save anyway" }).click();
  await expect(saveButton()).toHaveText("Saved");
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => JSON.parse(await readFile(loginFile(), "utf8")).safety).toBe("state-changing");
});

test("two tabs on one folder: the second save does not overwrite the first", async () => {
  // The server does not report its own writes, so the second tab hears of the first one's save only when it saves.
  const second = await page.context().newPage();
  await second.goto(`http://127.0.0.1:${server.port}/#/app/simple-spa/surface`);
  await second.getByRole("row", { name: /auth\/login/ }).click();
  const safety = second.locator('[data-pane="inspector"]').getByLabel("Safety");
  await expect(safety).toHaveValue("state-changing");

  await pane("inspector").getByLabel("Safety").selectOption("destructive");
  await page.keyboard.press("Control+s");
  await expect(saveButton()).toHaveText("Saved");

  await safety.selectOption("safe");
  await second.keyboard.press("Control+s");
  const dialog = second.getByRole("dialog", { name: "Changed by another program" });
  await expect(dialog).toContainText("destructive");
  expect(JSON.parse(await readFile(loginFile(), "utf8")).safety).toBe("destructive");
  await dialog.getByRole("button", { name: "Use the other version" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(safety).toHaveValue("destructive");
  await second.close();
});

test("Open file in editor opens the object's file", async () => {
  await page.getByRole("row", { name: /auth\/login/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open file in editor" }).click();
  await expect.poll(() => readFile(edited, "utf8").catch(() => "")).toBe(loginFile());
});

test("layout settings are kept in the workspace's .wasms folder", async () => {
  const toggle = page.getByRole("button", { name: /Switch to (light|dark) theme/ });
  const before = await page.locator("html").getAttribute("data-theme");
  await toggle.click();
  const after = before === "dark" ? "light" : "dark";
  const file = join(root, ".wasms", "settings", "explorer-layout.json");
  await expect.poll(async () => (JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as { state?: { theme?: string } }).state?.theme).toBe(after);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", after);
});

test.describe("one application folder, no editor configured (review B3, B6, B9, B2, M3)", () => {
  let single: Running;
  let folder: string;
  let ctx: BrowserContext;
  let tab: Page;

  test.beforeAll(async ({ browser }) => {
    folder = join(await mkdtemp(join(tmpdir(), "wasms-one-")), "acme engagement");
    await cp(join(REPO, "examples", "simple-spa"), folder, { recursive: true });
    const saved = { WASMS_EDITOR: process.env.WASMS_EDITOR, EDITOR: process.env.EDITOR };
    delete process.env.WASMS_EDITOR;
    delete process.env.EDITOR;
    const { startServer } = (await import(join(REPO, "packages/cli/dist/serve.js"))) as { startServer(o: Record<string, unknown>): Promise<Running> };
    single = await startServer({ root: folder, port: 0, ui: join(REPO, "apps/explorer/dist") });
    Object.assign(process.env, Object.fromEntries(Object.entries(saved).filter(([, v]) => v !== undefined)));
    ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    tab = await ctx.newPage();
  });

  test.afterAll(async () => {
    await ctx?.close();
    await single?.close();
  });

  test("opens the workspace's application, not a bundled example, and offers no copies or deletion", async () => {
    await tab.goto(single.url);
    await expect(tab).toHaveURL(/#\/app\/acme-engagement\/surface/);
    await expect(tab.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^Save/ })).toBeVisible();
    await tab.goto(`http://127.0.0.1:${single.port}/#/apps`);
    await expect(tab.locator("tbody tr")).toHaveCount(1);
    const row = tab.locator('tr[data-slug="acme-engagement"]');
    await expect(row.getByRole("button", { name: "Rename" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Copy" })).toHaveCount(0);
    await expect(tab.getByRole("button", { name: "Import folder" })).toBeDisabled();
  });

  test("a JSON syntax error saved in another program keeps the object and is reported", async () => {
    await tab.goto(`http://127.0.0.1:${single.port}/#/app/acme-engagement/surface`);
    const file = join(folder, "interactions", `${LOGIN}.json`);
    const text = await readFile(file, "utf8");
    await writeFile(file, text.slice(0, 40));
    await expect(tab.locator(".statusbar")).toContainText("1 unreadable file");
    await expect(tab.locator(".statusbar")).toContainText("not valid JSON");
    await expect(tab.getByRole("row", { name: /auth\/login/ })).toBeVisible();
    await writeFile(file, text);
    await expect(tab.locator(".statusbar")).not.toContainText("unreadable");
  });

  test("Open file in editor hands a vscode:// link over without the leave-page warning", async () => {
    const dialogs: string[] = [];
    tab.on("dialog", (d) => {
      dialogs.push(d.type());
      void d.dismiss();
    });
    await tab.getByRole("row", { name: /auth\/login/ }).click();
    await tab.locator('[data-pane="inspector"]').getByLabel("Safety").selectOption("destructive");
    const launched = tab.waitForRequest((r) => r.url().startsWith("vscode://"), { timeout: 5000 }).catch(() => undefined);
    await tab.getByRole("row", { name: /auth\/login/ }).click({ button: "right" });
    await tab.getByRole("menuitem", { name: "Open file in editor" }).click();
    await launched;
    await tab.waitForTimeout(500);
    expect(dialogs).toEqual([]);
    expect(tab.url()).toContain("/#/app/acme-engagement/");
    await expect(tab.locator(".statusbar")).toContainText("does not have your unsaved changes");
  });

  test("says so when the server stops", async () => {
    await single.close();
    await expect(tab.locator(".statusbar")).toContainText(/Lost the connection to wasms serve|Stopped following changes/, { timeout: 15000 });
  });
});
