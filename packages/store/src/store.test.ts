import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { typeOfId, type WasmsDocument } from "@wasms/core";
import { SqliteStore, StoreError, exportFolder, importFolder, type Store } from "./index.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const CLI = { source: "cli" as const, actor: "test" };

async function filesUnder(root: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(join(root, rel))).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if ((await stat(join(root, r))).isDirectory()) out.push(...(await filesUnder(root, r)));
    else out.push(r);
  }
  return out;
}

let dir: string;
let store: Store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-store-"));
  store = await SqliteStore.open(join(dir, "store"));
});

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

/** The first document of a type in an imported application. */
async function first(slug: string, type: string): Promise<WasmsDocument & { name: string }> {
  const docs = await store.listDocuments(slug);
  return docs.find((d) => typeOfId(d.document.id) === type)!.document as WasmsDocument & { name: string };
}

describe("folder import and export", () => {
  for (const example of ["simple-spa", "graphql-api", "soap-service", "oauth-flow"]) {
    it(`exports ${example} back to identical files`, async () => {
      const { app, changeset } = await importFolder(store, join(EXAMPLES, example));
      expect(app.slug).toBe(example);
      expect(changeset?.source).toBe("import");
      const out = join(dir, "out");
      await exportFolder(store, example, out);
      const expected = await filesUnder(join(EXAMPLES, example));
      expect(await filesUnder(out)).toEqual(expected);
      for (const f of expected) expect(await readFile(join(out, f), "utf8"), f).toBe(await readFile(join(EXAMPLES, example, f), "utf8"));
    });
  }

  it("counts what an application holds", async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"));
    const [app] = await store.listApps();
    expect(app!.name).toBe("Acme Store");
    expect(app!.counts.interactions).toBeGreaterThan(0);
    expect(app!.counts.evidence).toBe(4);
    expect(app!.counts.pending).toBe(0);
  });

  it("keeps a document's path, suppressions and wire records", async () => {
    const src = join(dir, "src");
    await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
    const state = (await readdir(join(src, "states")))[0]!;
    await mkdir(join(src, "states", "nested"));
    await cp(join(src, "states", state), join(src, "states", "nested", state));
    await rm(join(src, "states", state));
    const hash = `sha256:${"a".repeat(64)}`;
    await mkdir(join(src, "wire"), { recursive: true });
    await writeFile(join(src, "wire", `${"a".repeat(64)}.json`), `${JSON.stringify({ $schema: "https://wasms.dev/schemas/0.6/evidence/wire.json", hash, protocol: "http/1.1" }, null, 2)}\n`);
    await mkdir(join(src, ".wasms"), { recursive: true });
    await writeFile(join(src, ".wasms", "suppressions.json"), `${JSON.stringify({ suppressions: [{ key: "k", rule: "WASMS-A006", reason: "accepted" }] }, null, 2)}\n`);
    await importFolder(store, src, { slug: "copy" });
    const out = join(dir, "out");
    await exportFolder(store, "copy", out);
    expect(await readFile(join(out, "states", "nested", state), "utf8")).toBe(await readFile(join(src, "states", "nested", state), "utf8"));
    expect(await readFile(join(out, "wire", `${"a".repeat(64)}.json`), "utf8")).toBe(await readFile(join(src, "wire", `${"a".repeat(64)}.json`), "utf8"));
    expect(await readFile(join(out, ".wasms", "suppressions.json"), "utf8")).toBe(await readFile(join(src, ".wasms", "suppressions.json"), "utf8"));
  });

  it("refuses a folder with an unreadable file, and an existing slug", async () => {
    const src = join(dir, "src");
    await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
    await importFolder(store, src);
    await expect(importFolder(store, src)).rejects.toMatchObject({ code: "exists" });
    await writeFile(join(src, "roles", "broken.json"), "{ not json");
    await expect(importFolder(store, src, { slug: "other" })).rejects.toMatchObject({ code: "invalid" });
    expect(await store.getApp("other")).toBeUndefined();
  });

  it("updates an application from a changed folder as one changeset", async () => {
    const src = join(dir, "src");
    await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
    await importFolder(store, src);
    const again = await importFolder(store, src, { update: true });
    expect(again.changeset).toBeUndefined();

    const roles = await readdir(join(src, "roles"));
    await rm(join(src, "roles", roles[0]!));
    const stateFile = join(src, "states", (await readdir(join(src, "states")))[0]!);
    const state = JSON.parse(await readFile(stateFile, "utf8")) as { name: string };
    await writeFile(stateFile, `${JSON.stringify({ ...state, name: "Renamed" }, null, 2)}\n`);
    const result = await importFolder(store, src, { update: true });
    expect(result.changeset?.counts).toEqual({ put: 1, deleted: 1 });
  });
});

describe("changesets and history", () => {
  beforeEach(async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"));
  });

  it("records each write as the next revision, and skips unchanged documents", async () => {
    const role = await first("simple-spa", "role");
    const { changeset } = await store.apply("simple-spa", { put: [{ ...role, name: "Shopper" }] }, { ...CLI, message: "rename" });
    expect(changeset?.counts).toEqual({ put: 1, deleted: 0 });
    expect((await store.getDocument("simple-spa", role.id))?.revision).toBe(2);
    const same = await store.apply("simple-spa", { put: [{ ...role, name: "Shopper" }] }, CLI);
    expect(same).toEqual({ unchanged: 1 });
    const history = await store.history("simple-spa", role.id);
    expect(history.map((r) => [r.revision, r.source, (r.document as { name?: string } | undefined)?.name])).toEqual([
      [2, "cli", "Shopper"],
      [1, "import", role.name],
    ]);
  });

  it("refuses an invalid change as a whole", async () => {
    const role = await first("simple-spa", "role");
    const state = await first("simple-spa", "state");
    const bad = { ...state, provenance: "nope" } as unknown as WasmsDocument;
    const err = await store.apply("simple-spa", { put: [{ ...role, name: "Shopper" }, bad] }, CLI).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect((err as StoreError).code).toBe("invalid");
    expect((err as StoreError).details).toEqual([expect.objectContaining({ id: state.id })]);
    expect((await store.getDocument("simple-spa", role.id))?.revision).toBe(1);
    expect(await store.listChangesets("simple-spa")).toHaveLength(1);
  });

  it("refuses a second Application, deleting the Application and unsafe paths", async () => {
    const app = await first("simple-spa", "application");
    await expect(store.apply("simple-spa", { put: [{ ...app, id: "app_01M8Z5KH0P0000000000000ZZZ" } as WasmsDocument] }, CLI)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.apply("simple-spa", { delete: [app.id] }, CLI)).rejects.toMatchObject({ code: "invalid" });
    const role = await first("simple-spa", "role");
    await expect(store.apply("simple-spa", { put: [{ document: role, path: "../escape.json" }] }, CLI)).rejects.toMatchObject({ code: "invalid" });
  });

  it("deletes documents and counts revisions on when one returns", async () => {
    const role = await first("simple-spa", "role");
    await store.apply("simple-spa", { delete: [role.id] }, CLI);
    expect(await store.getDocument("simple-spa", role.id)).toBeUndefined();
    expect(await store.apply("simple-spa", { delete: [role.id] }, CLI)).toEqual({ unchanged: 1 });
    await store.apply("simple-spa", { put: [role] }, CLI);
    expect((await store.getDocument("simple-spa", role.id))?.revision).toBe(3);
    expect((await store.history("simple-spa", role.id)).map((r) => r.document === undefined)).toEqual([false, true, false]);
  });

  it("holds a pending changeset until it is accepted", async () => {
    const role = await first("simple-spa", "role");
    const { changeset } = await store.apply(
      "simple-spa",
      // A language model's write leaves what it changes unverified (the provenance write rules).
      { put: [{ ...role, name: "Proposed", provenance: { ...role.provenance!, verified: false } } as WasmsDocument] },
      { source: "llm", actor: "model" },
      { pending: true },
    );
    expect(changeset?.status).toBe("pending");
    expect((await store.getDocument("simple-spa", role.id))?.document).toEqual(role);
    expect((await store.getApp("simple-spa"))?.counts.pending).toBe(1);
    const accepted = await store.acceptChangeset(changeset!.id);
    expect(accepted.conflicts).toEqual([]);
    expect(accepted.changeset?.status).toBe("applied");
    expect(((await store.getDocument("simple-spa", role.id))?.document as { name: string }).name).toBe("Proposed");
    await expect(store.acceptChangeset(changeset!.id)).rejects.toMatchObject({ code: "state" });
  });

  it("reports conflicts when a pending change's document changed since", async () => {
    const role = await first("simple-spa", "role");
    const { changeset } = await store.apply("simple-spa", { put: [{ ...role, name: "Proposed" }] }, { source: "import" }, { pending: true });
    await store.apply("simple-spa", { put: [{ ...role, name: "Edited meanwhile" }] }, CLI);
    const refused = await store.acceptChangeset(changeset!.id);
    expect(refused).toEqual({ conflicts: [{ id: role.id, expected: 1, current: 2 }] });
    expect((await store.getChangeset(changeset!.id))?.changeset.status).toBe("pending");
    const forced = await store.acceptChangeset(changeset!.id, { force: true });
    expect(forced.changeset?.status).toBe("applied");
    expect((await store.getDocument("simple-spa", role.id))?.revision).toBe(3);
  });

  it("rejects a pending changeset", async () => {
    const role = await first("simple-spa", "role");
    const { changeset } = await store.apply(
      "simple-spa",
      // A language model's write leaves what it changes unverified (the provenance write rules).
      { put: [{ ...role, name: "Proposed", provenance: { ...role.provenance!, verified: false } } as WasmsDocument] },
      { source: "llm" },
      { pending: true },
    );
    expect((await store.rejectChangeset(changeset!.id)).status).toBe("rejected");
    expect((await store.getDocument("simple-spa", role.id))?.revision).toBe(1);
    expect(await store.listChangesets("simple-spa", { status: "pending" })).toEqual([]);
  });

  it("reverts an applied changeset, and reverts the revert", async () => {
    const role = await first("simple-spa", "role");
    const added = { ...role, id: "rol_01M8Z5KH0P0000000000000ZZZ", name: "Auditor" } as WasmsDocument;
    const { changeset } = await store.apply("simple-spa", { put: [{ ...role, name: "Shopper" }, added] }, CLI);
    const { changeset: revert, conflicts } = await store.revertChangeset(changeset!.id, CLI);
    expect(conflicts).toEqual([]);
    expect(revert?.revertOf).toBe(changeset!.id);
    expect(revert?.counts).toEqual({ put: 1, deleted: 1 });
    expect((await store.getDocument("simple-spa", role.id))?.document).toEqual(role);
    expect(await store.getDocument("simple-spa", added.id)).toBeUndefined();
    const original = await store.getChangeset(changeset!.id);
    expect(original?.changeset).toMatchObject({ status: "reverted", revertedBy: revert!.id });

    await store.revertChangeset(revert!.id, CLI);
    expect(((await store.getDocument("simple-spa", role.id))?.document as { name: string }).name).toBe("Shopper");
    expect(await store.getDocument("simple-spa", added.id)).toBeDefined();
  });

  it("refuses to revert over later changes unless forced", async () => {
    const role = await first("simple-spa", "role");
    const { changeset } = await store.apply("simple-spa", { put: [{ ...role, name: "Shopper" }] }, CLI);
    await store.apply("simple-spa", { put: [{ ...role, name: "Later" }] }, CLI);
    expect(await store.revertChangeset(changeset!.id, CLI)).toEqual({ conflicts: [{ id: role.id, expected: 2, current: 3 }] });
    const forced = await store.revertChangeset(changeset!.id, CLI, { force: true });
    expect(forced.changeset).toBeDefined();
    expect((await store.getDocument("simple-spa", role.id))?.document).toEqual(role);
  });

  it("lists changesets newest first", async () => {
    const role = await first("simple-spa", "role");
    await store.apply("simple-spa", { put: [{ ...role, name: "One" }] }, { ...CLI, message: "one" });
    await store.apply("simple-spa", { put: [{ ...role, name: "Two" }] }, { ...CLI, message: "two" });
    expect((await store.listChangesets("simple-spa")).map((c) => c.message)).toEqual(["two", "one", "Import " + join(EXAMPLES, "simple-spa")]);
    expect(await store.listChangesets("simple-spa", { limit: 1 })).toHaveLength(1);
  });
});

describe("evidence and applications", () => {
  it("serves stored exchanges and refuses one whose hash does not match", async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"));
    const [hash] = await store.listEvidence("simple-spa");
    const exchange = await store.getExchange("simple-spa", hash!);
    expect(exchange?.hash).toBe(hash);
    await expect(store.putExchange("simple-spa", { ...exchange!, hash: `sha256:${"0".repeat(64)}` })).rejects.toMatchObject({ code: "invalid" });
    expect(await store.getExchange("simple-spa", `sha256:${"0".repeat(64)}`)).toBeUndefined();
  });

  it("keeps everything after the store is closed and opened again", async () => {
    await importFolder(store, join(EXAMPLES, "graphql-api"));
    await store.close();
    store = await SqliteStore.open(join(dir, "store"), { create: false });
    expect((await store.listApps()).map((a) => a.slug)).toEqual(["graphql-api"]);
    expect(await readFile(join(dir, "store", ".gitignore"), "utf8")).toMatch(/^\*$/m);
    await expect(SqliteStore.open(join(dir, "missing"), { create: false })).rejects.toMatchObject({ code: "not-found" });
  });

  it("deletes an application with its history", async () => {
    const { changeset } = await importFolder(store, join(EXAMPLES, "soap-service"));
    await store.deleteApp("soap-service");
    expect(await store.listApps()).toEqual([]);
    expect(await store.getChangeset(changeset!.id)).toBeUndefined();
    await expect(store.listDocuments("soap-service")).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("reverts that would break an application", () => {
  it("refuses to revert the changeset that created the application", async () => {
    const { changeset } = await importFolder(store, join(EXAMPLES, "soap-service"));
    await expect(store.revertChangeset(changeset!.id, CLI)).rejects.toMatchObject({ code: "invalid", message: expect.stringMatching(/created the application/) });
    // Nor when later changes make it a forced revert.
    const app = await first("soap-service", "application");
    await store.apply("soap-service", { put: [{ ...app, name: "Renamed" }] }, CLI);
    await expect(store.revertChangeset(changeset!.id, CLI, { force: true })).rejects.toMatchObject({ code: "invalid" });
    expect((await store.getChangeset(changeset!.id))!.changeset.status).toBe("applied");
    expect((await first("soap-service", "application")).name).toBe("Renamed");
  });
});

describe("keeping a folder and the store in line", () => {
  it("a clean export removes the folders of types the application no longer has, and stale suppressions", async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"));
    await store.setSuppressions("simple-spa", [{ key: "k", rule: "WASMS-A006", reason: "accepted" }]);
    const out = join(dir, "out");
    await exportFolder(store, "simple-spa", out);
    await writeFile(join(out, "README.md"), "mine\n");
    const findings = (await store.listDocuments("simple-spa")).filter((d) => typeOfId(d.document.id) === "finding").map((d) => d.document.id);
    expect(findings.length).toBeGreaterThan(0);
    await store.apply("simple-spa", { delete: findings }, CLI);
    await store.setSuppressions("simple-spa", []);
    await exportFolder(store, "simple-spa", out, { clean: true });
    const files = await filesUnder(out);
    expect(files.filter((f) => f.startsWith("findings/") || f.startsWith(".wasms/"))).toEqual([]);
    expect(files).toContain("README.md");
  });

  it("an update takes suppressions away with the folder's file, and leaves them alone when it is refused", async () => {
    const src = join(dir, "src");
    await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
    await importFolder(store, src);
    const suppressions = [{ key: "k", rule: "WASMS-A006", reason: "accepted" }];
    await store.setSuppressions("src", suppressions);
    const roleFile = join(src, "roles", (await readdir(join(src, "roles")))[0]!);
    const role = await readFile(roleFile, "utf8");
    await writeFile(roleFile, JSON.stringify({ ...JSON.parse(role), name: 5 }));
    await expect(importFolder(store, src, { update: true })).rejects.toMatchObject({ code: "invalid" });
    expect(await store.getSuppressions("src")).toEqual(suppressions);
    await writeFile(roleFile, role);
    await importFolder(store, src, { update: true });
    expect(await store.getSuppressions("src")).toEqual([]);
  });
});
