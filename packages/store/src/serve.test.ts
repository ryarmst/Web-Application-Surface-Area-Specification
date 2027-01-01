// What `wasms serve` needs from a store (M5 S2): settings, history with each
// changeset's status, and documents at a past revision.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { typeOfId, type WasmsDocument } from "@wasms/core";
import { SqliteStore, StoreError, importFolder, type Store } from "./index.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const EXPLORER = { source: "explorer" as const, actor: "ryan", tool: "wasms serve" };

let dir: string;
let store: Store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-serve-store-"));
  store = await SqliteStore.open(join(dir, "store"));
  await importFolder(store, join(EXAMPLES, "simple-spa"));
});

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

async function role(): Promise<WasmsDocument & { name: string }> {
  return (await store.listDocuments("simple-spa")).find((d) => typeOfId(d.document.id) === "role")!.document as WasmsDocument & { name: string };
}

describe("settings", () => {
  it("stores, replaces and removes JSON values", async () => {
    expect(await store.getSetting("explorer-layout")).toBeUndefined();
    await store.setSetting("explorer-layout", { panes: [1, 2] });
    await store.setSetting("explorer-layout", { panes: [3] });
    expect(await store.getSetting("explorer-layout")).toEqual({ panes: [3] });
    await store.setSetting("explorer-layout", undefined);
    expect(await store.getSetting("explorer-layout")).toBeUndefined();
  });

  it("refuses names that are not plain words", async () => {
    await expect(store.setSetting("../x", 1)).rejects.toBeInstanceOf(StoreError);
    await expect(store.getSetting("A B")).rejects.toMatchObject({ code: "invalid" });
  });

  it("adds the settings table to a schema 2 store", async () => {
    await store.close();
    const db = new DatabaseSync(join(dir, "store", "store.sqlite"));
    db.exec("DROP TABLE settings; ALTER TABLE exchanges DROP COLUMN state; PRAGMA user_version = 2;");
    db.close();
    store = await SqliteStore.open(join(dir, "store"));
    await store.setSetting("x", true);
    expect(await store.getSetting("x")).toBe(true);
    expect((await store.listApps()).map((a) => a.slug)).toEqual(["simple-spa"]);
  });
});

describe("history for the explorer", () => {
  it("gives each revision its changeset's tool and status, and marks reverts", async () => {
    const r = await role();
    const { changeset } = await store.apply("simple-spa", { put: [{ ...r, name: "Shopper" }] }, { ...EXPLORER, message: "Rename" });
    const { changeset: revert } = await store.revertChangeset(changeset!.id, EXPLORER);
    const history = await store.history("simple-spa", r.id);
    expect(history.map((h) => ({ revision: h.revision, source: h.source, status: h.status, revertOf: h.revertOf, revertedBy: h.revertedBy }))).toEqual([
      { revision: 3, source: "explorer", status: "applied", revertOf: changeset!.id, revertedBy: undefined },
      { revision: 2, source: "explorer", status: "reverted", revertOf: undefined, revertedBy: revert!.id },
      { revision: 1, source: "import", status: "applied", revertOf: undefined, revertedBy: undefined },
    ]);
    expect(history[1]).toMatchObject({ actor: "ryan", tool: "wasms serve", message: "Rename" });
  });

  it("reads a document at a past revision", async () => {
    const r = await role();
    await store.apply("simple-spa", { put: [{ ...r, name: "Shopper" }] }, EXPLORER);
    await store.apply("simple-spa", { delete: [r.id] }, EXPLORER);
    expect(await store.documentAt("simple-spa", r.id, 0)).toBeNull();
    expect(await store.documentAt("simple-spa", r.id, 1)).toMatchObject({ name: r.name });
    expect(await store.documentAt("simple-spa", r.id, 2)).toMatchObject({ name: "Shopper" });
    expect(await store.documentAt("simple-spa", r.id, 3)).toBeNull();
    expect(await store.documentAt("simple-spa", r.id, 4)).toBeUndefined();
  });

  it("does not count a pending change as a revision", async () => {
    const r = await role();
    await store.apply("simple-spa", { put: [{ ...r, name: "Pending" }] }, EXPLORER, { pending: true });
    expect((await store.history("simple-spa", r.id)).map((h) => h.revision)).toEqual([1]);
    expect(await store.documentAt("simple-spa", r.id, 2)).toBeUndefined();
  });
});
