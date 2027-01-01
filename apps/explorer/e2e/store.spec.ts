import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The explorer over a store, as `wasms serve --store` runs it (M5 S2): needs `npm run build`.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const LOGIN = "int_01M8QEDC0S000000000000000S";

interface Running {
  port: number;
  url: string;
  close(): Promise<void>;
}
interface Doc {
  id: string;
  name?: string;
  safety?: string;
  description?: string;
  provenance?: Record<string, unknown>;
}
interface StoreLike {
  getDocument(slug: string, id: string): Promise<{ document: Doc; revision: number } | undefined>;
  apply(slug: string, change: { put: Doc[] }, meta: Record<string, string>, options?: { pending: boolean }): Promise<{ changeset?: { id: string } }>;
  listChangesets(slug: string, filter?: { status?: string }): Promise<Array<{ id: string; status: string; source: string; actor?: string; message?: string }>>;
  close(): Promise<void>;
}
interface StoreModule {
  SqliteStore: { open(dir: string): Promise<StoreLike> };
  importFolder(store: StoreLike, dir: string): Promise<unknown>;
}

interface McpClient {
  connect(transport: object): Promise<void>;
  callTool(call: object): Promise<{ content: Array<{ text: string }> }>;
  close(): Promise<void>;
}

let storeDir: string;
let server: Running;
let context: BrowserContext;
let page: Page;
let llm: string;
let scan: string;
let mod: StoreModule;

const pane = (name: string) => page.locator(`[data-pane="${name}"]`);
const saveButton = () => page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^(Save|Saved|Saving)/ });
const at = (hash: string) => `http://127.0.0.1:${server.port}/${hash}`;
/** Reads the store as another program would. */
async function withStore<T>(work: (store: StoreLike) => Promise<T>): Promise<T> {
  const store = await mod.SqliteStore.open(storeDir);
  try {
    return await work(store);
  } finally {
    await store.close();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  storeDir = join(await mkdtemp(join(tmpdir(), "wasms-e2e-store-")), "store");
  mod = (await import(join(REPO, "packages/store/dist/index.js"))) as StoreModule;
  const importer = (await import(join(REPO, "packages/import/dist/index.js"))) as {
    readCapture(file: string, format: string): Promise<unknown[]>;
    importIntoStore(store: StoreLike, slug: string, entries: unknown[], options: Record<string, unknown>): Promise<unknown>;
  };
  await withStore(async (store) => {
    await mod.importFolder(store, join(REPO, "examples", "simple-spa"));
    // `wasms import har … --pending`: the application is created and the rest waits for review.
    const entries = await importer.readCapture(join(REPO, "packages/import/test/fixtures/shopfront-session.har"), "har");
    await importer.importIntoStore(store, "shopfront", entries, { format: "har", pending: true, sourceRef: "shopfront-session.har" });
    // Two more queued by other programs: a model's suggestion and a scanner's write-back.
    const login = (await store.getDocument("simple-spa", LOGIN))!.document;
    // A model may not leave what it changes verified (ADR 0026).
    llm = (await store.apply("simple-spa", { put: [{ ...login, name: "Sign in (suggested)", provenance: { ...login.provenance, verified: false } }] }, { source: "llm", actor: "model", message: "Suggest a clearer name" }, { pending: true })).changeset!.id;
    scan = (await store.apply("simple-spa", { put: [{ ...login, description: "Seen by the scanner" }] }, { source: "scan", tool: "http-engine", message: "Scan write-back" }, { pending: true })).changeset!.id;
  });
  const { startServer } = (await import(join(REPO, "packages/cli/dist/serve.js"))) as { startServer(o: Record<string, unknown>): Promise<Running> };
  server = await startServer({ store: storeDir, port: 0, ui: join(REPO, "apps/explorer/dist"), actor: "tester" });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
  await server?.close();
});

test("signs in to the store and lists its applications", async () => {
  await page.goto(server.url);
  await expect(page).toHaveURL(/#\/app\/(shopfront|simple-spa)\/surface/);
  await page.goto(at("#/apps"));
  await expect(page.locator(".page-note")).toContainText(storeDir);
  await expect(page.locator('tr[data-slug="simple-spa"]')).toContainText("Store");
  await expect(page.locator('tr[data-slug="shopfront"]')).toContainText("Store");
  // The bundled examples can be copied into the store.
  await expect(page.locator('tr[data-slug="graphql-api"]')).toContainText("Template");
});

test("an edit is saved as one explorer changeset", async () => {
  await page.goto(at("#/app/simple-spa/surface"));
  await expect(page.locator(".statusbar")).toContainText("Store");
  await page.getByRole("row", { name: /auth\/login/ }).click();
  await pane("inspector").getByLabel("Safety").selectOption("destructive");
  await expect(saveButton()).toHaveText("Save 1");
  await page.keyboard.press("Control+s");
  await expect(saveButton()).toHaveText("Saved");
  await expect.poll(() => withStore(async (s) => (await s.getDocument("simple-spa", LOGIN))!.document.safety)).toBe("destructive");
  const [latest] = await withStore((s) => s.listChangesets("simple-spa", { status: "applied" }));
  expect(latest).toMatchObject({ source: "explorer", actor: "tester", message: "Set safety" });
});

test("schema-invalid documents are refused, as for folders", async () => {
  const status = await page.evaluate(async (id) => {
    const res = await fetch("/api/store/apps/simple-spa/changes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ put: [{ id, $schema: "x" }] }) });
    return res.status;
  }, LOGIN);
  expect(status).toBe(422);
});

test("the Inspector shows a document's history, a revision's diff and content, and reverts a changeset", async () => {
  await page.getByRole("row", { name: /auth\/login/ }).click();
  const inspector = pane("inspector");
  await inspector.getByRole("tab", { name: "History" }).click();
  const revisions = inspector.getByRole("list", { name: "Revisions" });
  await expect(revisions.getByRole("listitem")).toHaveCount(2);
  await expect(revisions.getByRole("listitem").first()).toContainText("r2");
  await expect(revisions.getByRole("listitem").first()).toContainText("explorer");
  await expect(revisions.getByRole("listitem").first()).toContainText("tester");
  await expect(revisions.getByRole("listitem").first()).toContainText("Set safety");
  await expect(revisions.getByRole("listitem").nth(1)).toContainText("import");

  const diff = inspector.getByLabel("Differences");
  await expect(diff.locator(".diff-line.diff-add")).toContainText('"safety": "destructive"');
  await expect(diff.locator(".diff-line.diff-remove")).toHaveCount(1);
  await inspector.getByRole("button", { name: "Content", exact: true }).click();
  await expect(inspector.locator("pre.json")).toContainText('"safety": "destructive"');
  // The first revision, the import, adds the whole document.
  await revisions.getByRole("listitem").nth(1).getByRole("button").click();
  await inspector.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(diff.locator(".diff-line.diff-remove")).toHaveCount(0);

  await revisions.getByRole("listitem").first().getByRole("button").click();
  await inspector.getByRole("button", { name: "Revert changeset" }).click();
  await expect(page.locator(".statusbar")).toContainText("Reverted");
  await expect(revisions.getByRole("listitem")).toHaveCount(3);
  await expect(revisions.getByRole("listitem").first()).toContainText("revert");
  await expect(revisions.getByRole("listitem").nth(1)).toContainText("reverted");
  await expect.poll(() => withStore(async (s) => (await s.getDocument("simple-spa", LOGIN))!.document.safety)).not.toBe("destructive");
  await inspector.getByRole("tab", { name: "Summary" }).click();
  await expect(inspector.getByLabel("Safety")).not.toHaveValue("destructive");
});

test("the review queue lists pending changesets with diffs, and rejects one", async () => {
  const changes = page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: /Changes/ });
  await expect(changes).toContainText("2");
  await changes.click();
  const view = page.getByRole("region", { name: "Changes" });
  await expect(view.locator("tbody tr")).toHaveCount(2);
  await view.locator(`tr[data-changeset="${scan}"]`).click();
  const detail = view.getByRole("article", { name: `Changeset ${scan}` });
  await expect(detail).toContainText("Scan write-back");
  await expect(detail).toContainText("http-engine");
  await expect(detail.locator(".change-lines ins")).toHaveText("Seen by the scanner");
  await detail.getByRole("button", { name: "JSON" }).click();
  await expect(detail.locator(".diff-line.diff-add")).toContainText("Seen by the scanner");
  // The login Interaction was saved and reverted since this was queued, so accepting overwrites nothing.
  const conflict = detail.locator(".tag", { hasText: "conflict" });
  await expect(conflict).toHaveCount(0);
  await withStore(async (s) => {
    const login = (await s.getDocument("simple-spa", LOGIN))!.document;
    await s.apply("simple-spa", { put: [{ ...login, description: "Signs in by hand" }] }, { source: "manual", actor: "someone", message: "Reword the description" });
  });
  await expect(conflict).toBeVisible();
  await detail.getByRole("button", { name: "Reject all" }).click();
  await expect(view.locator("tbody tr")).toHaveCount(1);
  await expect(changes.locator(".tab-count")).toHaveText("1");
  expect((await withStore((s) => s.listChangesets("simple-spa"))).find((c) => c.id === scan)?.status).toBe("rejected");
});

test("accepting a changeset over later changes shows the conflict and can be forced", async () => {
  const view = page.getByRole("region", { name: "Changes" });
  await view.locator(`tr[data-changeset="${llm}"]`).click();
  const detail = view.getByRole("article", { name: `Changeset ${llm}` });
  await expect(detail).toContainText("Suggest a clearer name");
  await detail.getByRole("button", { name: "Accept all" }).click();
  const note = detail.getByRole("alert");
  await expect(note).toContainText("changed since this changeset was made");
  await expect(note).toContainText("revision 1 → 4");
  await note.getByRole("button", { name: "Accept anyway" }).click();
  await expect(page.locator(".statusbar")).toContainText(`Accepted ${llm}`);
  await expect(view.getByText("Nothing is waiting for review.")).toBeVisible();
  await expect(detail.locator(".tag.status-applied")).toBeVisible();
  await expect.poll(() => withStore(async (s) => (await s.getDocument("simple-spa", LOGIN))!.document.name)).toBe("Sign in (suggested)");
  await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Surface" }).click();
  await expect(page.getByRole("row", { name: /Sign in \(suggested\)/ })).toBeVisible();
});

test("a pending HAR import is reviewed and accepted, bringing its Interactions in", async () => {
  await page.goto(at("#/app/shopfront/surface"));
  await expect(page.locator(".statusbar")).toContainText("0 interactions");
  await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: /Changes/ }).click();
  const view = page.getByRole("region", { name: "Changes" });
  await expect(view.locator("tbody tr")).toHaveCount(1);
  await expect(view.locator("tbody tr")).toContainText("import");
  const detail = view.locator(".changeset-detail");
  await expect(detail).toContainText("wasms import har");
  // What the import does, in one line per type, and then a line for each Interaction with who got what.
  await expect(detail.getByLabel("Summary")).toContainText("32 Interactions");
  await expect(detail.getByLabel("Summary")).not.toContainText("sha256");
  await expect(detail.getByRole("list", { name: "Interactions" }).locator("> li")).toHaveCount(32);
  await detail.getByRole("button", { name: "Accept all" }).click();
  await expect(page.locator(".statusbar")).toContainText("32 interactions");
  await expect(view.getByText("Nothing is waiting for review.")).toBeVisible();
});

test("a write by another program reloads the application and the queue", async () => {
  const view = page.getByRole("region", { name: "Changes" });
  await withStore(async (s) => {
    const app = (await s.listChangesets("shopfront"))[0]!;
    expect(app.status).toBe("applied");
    const docs = await (s as unknown as { listDocuments(slug: string): Promise<Array<{ document: Doc }>> }).listDocuments("shopfront");
    const one = docs.find((d) => d.document.id.startsWith("int_"))!.document;
    await s.apply("shopfront", { put: [{ ...one, name: "Queued from the CLI" }] }, { source: "cli", message: "From the CLI" }, { pending: true });
  });
  await expect(view.locator("tbody tr")).toHaveCount(1);
  await expect(view.locator("tbody tr")).toContainText("From the CLI");
  await expect(page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: /Changes/ }).locator(".tab-count")).toHaveText("1");
});

test("an edit made through wasms mcp appears at once, and one to a verified fact waits in Changes (M6 L2)", async () => {
  await page.goto(at("#/app/simple-spa/surface"));
  await expect(page.locator(".statusbar")).toContainText("Store");
  const { Client } = (await import(join(REPO, "node_modules/@modelcontextprotocol/client/dist/index.mjs"))) as { Client: new (info: object) => McpClient };
  const { StdioClientTransport } = (await import(join(REPO, "node_modules/@modelcontextprotocol/client/dist/stdio.mjs"))) as { StdioClientTransport: new (options: object) => object };
  const client = new Client({ name: "chat", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(REPO, "packages/cli/dist/cli.js"), "mcp", "--store", storeDir], stderr: "ignore" }));
  const propose = async (message: string, changes: object[]) =>
    (await client.callTool({ name: "propose_changes", arguments: { app: "simple-spa", message, changes } })).content[0]!.text;
  try {
    const representation = { method: "GET", path: "/orders/export" };
    expect(await propose("Add the export", [{ action: "create", type: "interaction", document: { interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Export orders", protocol: "rest", representation } }])).toMatch(/^Applied/);
    await expect(page.getByRole("row", { name: /orders\/export/ })).toBeVisible();

    // "Get order" is verified.
    expect(await propose("Say what it returns", [{ action: "edit", id: "int_01M8QEDC0W000000000000000W", set: [{ path: "/description", value: "Suggested in chat" }] }])).toMatch(/^Waiting for review/);
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: /Changes/ }).click();
    const view = page.getByRole("region", { name: "Changes" });
    await expect(view.locator("tbody tr").first()).toContainText("Say what it returns");
    await expect(view.locator("tbody tr").first()).toContainText("llm");
    await view.locator("tbody tr").first().click();
    await expect(view.locator(".changeset-detail")).toContainText("Suggested in chat");
  } finally {
    await client.close();
  }
});

test("a save over another program's change asks first, and can take the other version", async () => {
  await page.goto(at("#/app/simple-spa/surface"));
  await page.getByRole("row", { name: /auth\/login/ }).click();
  await pane("inspector").getByLabel("Safety").selectOption("safe");
  await expect(saveButton()).toHaveText("Save 1");
  const theirs = await withStore(async (s) => {
    const login = { ...(await s.getDocument("simple-spa", LOGIN))!.document, description: "Written meanwhile" };
    await s.apply("simple-spa", { put: [login] }, { source: "cli" });
    return login;
  });
  expect(theirs.safety).not.toBe("safe");
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "Changed by another program" });
  await expect(dialog).toContainText("Written meanwhile");
  await dialog.getByRole("button", { name: "Use the other version" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(saveButton()).toHaveText("Saved");
  await expect(pane("inspector")).toContainText("Written meanwhile");
  expect(await withStore(async (s) => (await s.getDocument("simple-spa", LOGIN))!.document)).toEqual(theirs);
});

test("a person accepts 28 of 30 proposed objects, changes one and rejects one, in one view (issue 80)", async () => {
  const entity = (n: number) => `ent_01M8QEDC0S00000000000000${String(n).padStart(2, "0")}`;
  const proposed = await withStore(async (s) => {
    const docs = (await (s as unknown as { listDocuments(slug: string): Promise<Array<{ document: Doc }>> }).listDocuments("simple-spa")).map((d) => d.document);
    const shape = docs.find((d) => d.id.startsWith("shp_"))! as Doc & { applicationRef: string };
    const provenance = { origin: "inferred", verified: false, confidence: 0.6, source: "llm" };
    const put = Array.from({ length: 30 }, (_, n) => ({ $schema: (shape as unknown as { $schema: string }).$schema, id: entity(n + 1).replace("ent_", "shp_"), applicationRef: shape.applicationRef, name: `Shape ${n + 1}`, kind: "string", provenance }));
    return (await s.apply("simple-spa", { put: put as Doc[] }, { source: "llm", actor: "model", message: "Propose 30 Shapes" }, { pending: true })).changeset!.id;
  });
  await page.goto(at(`#/app/simple-spa/changes/${proposed}?status=pending`));
  const detail = page.getByRole("article", { name: `Changeset ${proposed}` });
  await expect(detail.getByLabel("Summary")).toContainText("30 Shapes");
  // One line until it is opened.
  await expect(detail.getByRole("list", { name: "Shapes" })).toHaveCount(0);
  await detail.getByRole("button", { name: "Open Shapes" }).click();
  await expect(detail.getByRole("list", { name: "Shapes" }).locator("> li")).toHaveCount(30);

  // By keyboard: reject the second, and go back over a mark made by mistake.
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const row = (name: string) => detail.locator("li[data-doc]", { has: page.getByRole("button", { name: `Accept ${name}`, exact: true }) });
  await expect(row("Shape 2").locator(".change-row")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("r");
  await expect(detail.getByRole("button", { name: "Reject Shape 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(row("Shape 3").locator(".change-row")).toHaveAttribute("aria-current", "true");

  // Edit another before accepting it. Nothing is written, and the edit survives a reload of the page.
  await row("Shape 7").getByRole("button", { name: "Open Shape 7", exact: true }).click();
  await row("Shape 7").getByRole("button", { name: "Edit", exact: true }).click();
  await detail.locator(".object-form").getByLabel("Name", { exact: true }).fill("Order id");
  await detail.locator(".object-form").getByLabel("Name", { exact: true }).press("Enter");
  await expect(detail.getByRole("status")).toHaveText("1 accepted, 1 rejected, 28 undecided");
  await expect(saveButton()).toHaveText(/Saved/);
  await page.reload();
  await expect(detail.getByRole("status")).toHaveText("1 accepted, 1 rejected, 28 undecided");

  await detail.getByRole("button", { name: "Accept the rest" }).click();
  await expect(page.locator(".statusbar")).toContainText("Accepted 29 (1 with your edits), rejected 1");
  await expect(detail.locator(".tag.status-applied")).toBeVisible();
  await expect(page.locator(`tr[data-changeset="${proposed}"]`)).toHaveCount(0);
  const [names, log] = await withStore(async (s) => [await Promise.all([1, 2, 7].map(async (n) => (await s.getDocument("simple-spa", entity(n).replace("ent_", "shp_")))?.document.name)), (await s.listChangesets("simple-spa")).slice(0, 3)] as const);
  expect(names).toEqual(["Shape 1", undefined, "Order id"]);
  expect(log.map((c) => `${c.source} ${c.status}`).sort()).toEqual(["explorer applied", "llm applied", "llm rejected"]);
});

test("one Observation is decided about alone, and the rest goes on waiting", async () => {
  interface Seen extends Doc {
    observations: Array<Doc & { disposition?: string }>;
  }
  const [id, first, second] = await withStore(async (s) => {
    const login = (await s.getDocument("simple-spa", LOGIN))!.document as Seen;
    const observations = login.observations.map((o, n) => (n < 2 ? { ...o, disposition: n ? "error" : "blocked" } : o));
    const provenance = { ...login.provenance, verified: false };
    return [(await s.apply("simple-spa", { put: [{ ...login, observations, provenance } as Doc] }, { source: "scan", message: "Two results" }, { pending: true })).changeset!.id, observations[0]!.id, observations[1]!.id];
  });
  await page.goto(at(`#/app/simple-spa/changes/${id}?status=pending`));
  const detail = page.getByRole("article", { name: `Changeset ${id}` });
  const results = detail.locator(".change-results > li");
  await expect(results.filter({ hasText: "blocked" }).locator(".change-lines")).toContainText("Disposition");
  await results.filter({ hasText: "blocked" }).getByRole("button", { name: /^Accept / }).click();
  await detail.getByRole("button", { name: "Apply 1 decision" }).click();
  await expect(page.locator(".statusbar")).toContainText("Accepted 1, 1 still waiting");
  await expect(results.filter({ hasText: "blocked" })).toHaveCount(0);
  await expect(results.filter({ hasText: "error" })).toHaveCount(1);
  const now = (await withStore((s) => s.getDocument("simple-spa", LOGIN)))!.document as Seen;
  expect([first, second].map((o) => now.observations.find((x) => x.id === o)!.disposition)).toEqual(["blocked", expect.not.stringMatching("error")]);
});
