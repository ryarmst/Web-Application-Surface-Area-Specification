import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The review board over a store (M6 L3, step 4): an agent asks, a person answers, and the agent changes the fact. Needs `npm run build`.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

interface Doc {
  id: string;
  name?: string;
  provenance: Record<string, unknown> & { review?: { state: string; note?: string } };
  observations?: Array<Doc & { disposition?: string }>;
}
interface StoreLike {
  listDocuments(slug: string): Promise<Array<{ document: Doc }>>;
  getDocument(slug: string, id: string): Promise<{ document: Doc } | undefined>;
  apply(slug: string, change: { put: Doc[] }, meta: Record<string, string>): Promise<{ changeset?: { status: string } }>;
  close(): Promise<void>;
}

let storeDir: string;
let server: { port: number; url: string; close(): Promise<void> };
let context: BrowserContext;
let page: Page;
/** The Interaction with a question, and the Observation that it is about. */
let asked: Doc;
let result: string;

async function withStore<T>(work: (store: StoreLike) => Promise<T>): Promise<T> {
  const { SqliteStore } = (await import(join(REPO, "packages/store/dist/index.js"))) as { SqliteStore: { open(dir: string): Promise<StoreLike> } };
  const store = await SqliteStore.open(storeDir);
  try {
    return await work(store);
  } finally {
    await store.close();
  }
}
const current = () => withStore(async (s) => (await s.getDocument("shopfront", asked.id))!.document);
const reviewOf = async () => (await current()).observations!.find((o) => o.id === result)!.provenance?.review;
const board = () => page.getByRole("region", { name: "Review" });
const card = () => board().getByRole("article", { name: asked.name!, exact: true });
const save = async () => {
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("group", { name: "Editing" }).getByRole("button", { name: /^Save/ })).toHaveText("Saved");
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  storeDir = join(await mkdtemp(join(tmpdir(), "wasms-e2e-review-")), "store");
  const importer = (await import(join(REPO, "packages/import/dist/index.js"))) as {
    readCapture(file: string, format: string): Promise<unknown[]>;
    importIntoStore(store: StoreLike, slug: string, entries: unknown[], options: Record<string, unknown>): Promise<unknown>;
  };
  await withStore(async (store) => {
    const entries = await importer.readCapture(join(REPO, "packages/import/test/fixtures/shopfront-session.har"), "har");
    await importer.importIntoStore(store, "shopfront", entries, { format: "har", sourceRef: "shopfront-session.har" });
    asked = (await store.listDocuments("shopfront")).map((d) => d.document).find((d) => d.observations?.some((o) => o.provenance))!;
    const o = asked.observations!.find((x) => x.provenance)!;
    result = o.id;
    o.provenance.review = { state: "question", note: "Is this answer a refusal?" };
    await store.apply("shopfront", { put: [asked] }, { source: "llm", actor: "model", message: "Ask about a result" });
  });
  const { startServer } = (await import(join(REPO, "packages/cli/dist/serve.js"))) as { startServer(o: Record<string, unknown>): Promise<typeof server> };
  server = await startServer({ store: storeDir, port: 0, ui: join(REPO, "apps/explorer/dist"), actor: "tester" });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
  await server?.close();
});

test("the tab counts questions, and the card shows who got what and the traffic behind it", async () => {
  await page.goto(server.url);
  await expect(page).toHaveURL(/#\/app\/shopfront\/surface/);
  const tab = page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: /Review/ });
  await expect(tab.locator(".tab-count")).toHaveText("1");
  await tab.click();
  await expect(board()).toContainText(/\d+ of \d+ exchanges match the model/);
  await expect(card()).toContainText("Is this answer a refusal?");
  const row = card().getByRole("list", { name: "Results" }).getByRole("listitem").first();
  await row.getByRole("button", { name: /^Traffic of/ }).click();
  await expect(row.locator(".exchange")).toContainText("Request headers");
  await expect(row.locator(".exchange")).toContainText("Response headers");
});

test("an answer reaches the agent, and its change brings the card back without the note", async () => {
  await card().getByRole("button", { name: "Answer" }).click();
  await card().getByRole("textbox", { name: /Your answer/ }).fill("No. The item is out of stock.");
  await page.keyboard.press("Control+Enter");
  await expect(card()).toHaveCount(0);
  await save();
  expect(await reviewOf()).toEqual({ state: "rework", note: "No. The item is out of stock.\n\nThis answers: Is this answer a refusal?" });

  await withStore(async (store) => {
    const document = (await store.getDocument("shopfront", asked.id))!.document;
    const o = document.observations!.find((x) => x.id === result)!;
    o.name = "Out of stock";
    delete o.provenance.review;
    const { changeset } = await store.apply("shopfront", { put: [document] }, { source: "llm", actor: "model", message: "Rename a result" });
    expect(changeset?.status).toBe("applied");
  });
  await board().getByRole("button", { name: /^All unreviewed/ }).click();
  await expect(card()).toContainText("Out of stock");
});

test("accepting is saved like any edit", async () => {
  await card().getByRole("button", { name: /^Accept/ }).click();
  await expect(card()).toHaveCount(0);
  await save();
  expect((await current()).provenance.review).toEqual({ state: "accepted" });
  expect(await reviewOf()).toEqual({ state: "accepted" });
  await page.reload();
  await board().getByRole("button", { name: /^Accepted/ }).click();
  await expect(card()).toBeVisible();
});

test("fits a window 1024 pixels wide", async () => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await board().getByRole("button", { name: /^All unreviewed/ }).click();
  await expect(board().getByRole("article").first()).toBeVisible();
  const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".topbar, .review-list")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.className));
  expect(wide).toEqual([]);
});
