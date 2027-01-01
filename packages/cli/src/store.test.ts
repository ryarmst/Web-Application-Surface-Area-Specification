import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteStore } from "@wasms/store";
import { afterEach, beforeEach, expect, it } from "vitest";
import { storeCommand } from "./store.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));

let dir: string;
let out: string[];
const run = async (...args: string[]) => {
  out = [];
  return storeCommand([...args, "--store", join(dir, "store"), "--actor", "tester"], (s) => out.push(s));
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-store-cli-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("imports, lists, exports, logs and reverts", async () => {
  const src = join(dir, "acme");
  await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
  expect(await run("list")).toBe(1);
  expect(out[0]).toMatch(/No store/);

  expect(await run("import", src)).toBe(0);
  expect(out[0]).toMatch(/^imported .* as acme: \d+ documents, 5 exchanges$/);
  expect(await run("list")).toBe(0);
  expect(out[0]).toMatch(/^acme {2}Acme Store {2}\d+ documents/);

  const stateFile = join(src, "states", (await readdir(join(src, "states")))[0]!);
  const original = await readFile(stateFile, "utf8");
  await writeFile(stateFile, original.replace(/"name": "[^"]*"/, '"name": "Renamed"'));
  expect(await run("import", src, "--update", "--message", "rename a State")).toBe(0);
  expect(out[0]).toMatch(/^updated acme from .*: chg_\w+ {2}\S+ {2}import tester {2}1 written {2}rename a State$/);

  expect(await run("log", "acme")).toBe(0);
  expect(out).toHaveLength(2);
  const changeset = out[0]!.split(" ")[0]!;
  expect(await run("show", changeset)).toBe(0);
  expect(out[1]).toMatch(/^ {2}changed {2}st_\w+ {2}r2 {2}Renamed$/);

  expect(await run("revert", changeset)).toBe(0);
  expect(out[0]).toMatch(new RegExp(`^reverted ${changeset}: chg_`));
  const id = JSON.parse(original).id as string;
  expect(await run("log", "acme", "--doc", id)).toBe(0);
  expect(out).toHaveLength(3);
  expect(out[0]).toMatch(/^r3 .* manual tester /);

  const exported = join(dir, "exported");
  expect(await run("export", "acme", exported)).toBe(0);
  expect(await readFile(join(exported, "states", stateFile.split("/").pop()!), "utf8")).toBe(original);
});

it("reports schema errors and unknown applications", async () => {
  const src = join(dir, "acme");
  await cp(join(EXAMPLES, "simple-spa"), src, { recursive: true });
  const stateFile = join(src, "states", (await readdir(join(src, "states")))[0]!);
  const doc = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, unknown>;
  await writeFile(stateFile, JSON.stringify({ ...doc, provenance: "nope" }));
  expect(await run("import", src)).toBe(1);
  expect(out[0]).toMatch(/does not match the schema/);
  expect(out[1]).toMatch(/^ {2}st_\w+\/provenance: /);
  expect(await run("log", "missing")).toBe(1);
  expect(out[0]).toBe('No application "missing".');
  expect(await run("bogus")).toBe(2);
  expect(await run("import", src, "--updates")).toBe(2);
  expect(out[0]).toMatch(/^Unknown option --updates/);
  expect(await run("log", "missing", "--limit", "ten")).toBe(2);
});

it("protects what a person reverted from a language model's next change", async () => {
  expect(await run("import", join(EXAMPLES, "simple-spa"))).toBe(0);
  const open = () => SqliteStore.open(join(dir, "store"));
  let store = await open();
  // A State that nobody verified or wrote.
  const state = (await store.listDocuments("simple-spa")).map((d) => d.document).find((d) => d.id.startsWith("st_"))!;
  await store.apply("simple-spa", { put: [{ ...state, provenance: { origin: "observed", verified: false, confidence: 0.9 } } as typeof state] }, { source: "import" });
  const rename = async () => {
    const now = (await store.getDocument("simple-spa", state.id))!.document;
    return store.apply("simple-spa", { put: [{ ...now, name: "Renamed" } as typeof state] }, { source: "llm" });
  };
  const { changeset } = await rename();
  expect(changeset!.status).toBe("applied");
  await store.close();

  expect(await run("revert", changeset!.id)).toBe(0);
  store = await open();
  expect((await rename()).changeset!.status).toBe("pending");
  await store.close();
});
