// `wasms import openapi`, `wasms export openapi` and `wasms verify` (M5 phase S5).
import { cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";
import { exportCommand } from "./export.js";
import { importCommand } from "./import.js";
import { storeCommand } from "./store.js";
import { verifyCommand } from "./verify.js";

const FIXTURES = fileURLToPath(new URL("../../import/test/fixtures/", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));

let dir: string;
let out: string[];
const log = (s: string) => out.push(s);
const run = async (command: (args: string[], log: (s: string) => void) => Promise<number>, ...args: string[]) => {
  out = [];
  return command(args, log);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-s5-cli-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("imports a spec over imported traffic, verifies, and exports", async () => {
  const store = join(dir, "store");
  expect(await run(importCommand, "har", join(FIXTURES, "shopfront-session.har"), "--app", "shop", "--store", store)).toBe(0);
  expect(await run(importCommand, "openapi", join(FIXTURES, "shopfront.openapi.json"), "--app", "shop", "--store", store, "--actor", "tester")).toBe(0);
  expect(out[0]).toBe("read 18 operations; 17 matched Interactions already in the model");
  expect(out).toContain("created: 1 interaction");
  expect(out.at(-1)).toMatch(/^changed shop: changeset \S+ applied, 20 written$/);
  expect(await run(importCommand, "openapi", join(FIXTURES, "shopfront.openapi.json"), "--app", "shop", "--store", store)).toBe(0);
  expect(out.at(-1)).toMatch(/already holds everything/);

  expect(await run(verifyCommand, "--app", "shop", "--store", store, "--dry-run")).toBe(0);
  const dry = out[0]!;
  // The Observations the HAR import recorded pass their exchanges, but those exchanges cannot verify them.
  expect(out.at(-1)).toMatch(/^\d+ Observations were recorded from their own exchanges, which cannot verify them/);
  expect(dry).toMatch(/^would mark \d+ verified; 0 already verified and supported; 0 evidence-backed not verifiable$/);
  expect(await run(verifyCommand, "--app", "shop", "--store", store, "--actor", "tester")).toBe(0);
  expect(out[0]).toBe(dry.replace("would mark", "marked"));
  expect(out.at(-1)).toMatch(/^changeset \S+ applied, \d+ written$/);
  expect(await run(verifyCommand, "--app", "shop", "--store", store)).toBe(0);
  expect(out[0]).toMatch(/^marked 0 verified; \d+ already verified and supported/);
  out = [];
  await storeCommand(["log", "shop", "--store", store], log);
  expect(out[0]).toMatch(/ cli tester +\d+ written +Verify \d+ facts from evidence and corroboration$/);

  const file = join(dir, "shop.yaml");
  expect(await run(exportCommand, "openapi", "--app", "shop", "--store", store, "--out", file)).toBe(0);
  expect(out[0]).toBe(`25 operations written to ${file}`);
  expect(out.filter((l) => /document Interactions have no OpenAPI form/.test(l))).toHaveLength(8);
  expect(out.some((l) => /^left out: GET \/ \(int_\w+\): document Interactions have no OpenAPI form/.test(l))).toBe(true);
  const doc = parse(await readFile(file, "utf8")) as { openapi: string; servers: Array<{ url: string }>; paths: Record<string, unknown> };
  expect(doc.openapi).toBe("3.1.0");
  expect(doc.servers).toEqual([{ url: "http://127.0.0.1:8081/api" }]);
  expect(Object.keys(doc.paths)).toContain("/cart/items/{sku}");
});

it("verifies an application folder and exports one to stdout", async () => {
  const app = join(dir, "simple-spa");
  await cp(join(EXAMPLES, "simple-spa"), app, { recursive: true });
  expect(await run(verifyCommand, app)).toBe(0);
  expect(out[0]).toBe("marked 1 verified; 0 already verified and supported; 0 evidence-backed not verifiable");
  expect(out.at(-1)).toBe(`wrote 1 document to ${app}`);
  expect(await run(verifyCommand, app)).toBe(0);
  expect(out[0]).toBe("marked 0 verified; 1 already verified and supported; 0 evidence-backed not verifiable");

  // Files with other names do not become second copies.
  const named = join(dir, "named");
  await cp(join(EXAMPLES, "simple-spa"), named, { recursive: true });
  const names = await readdir(join(named, "interactions"));
  await rename(join(named, "interactions", names[0]!), join(named, "interactions", "first.json"));
  expect(await run(verifyCommand, named)).toBe(0);
  expect(out.at(-1)).toBe(`wrote 1 document to ${named}`);
  expect(await readdir(join(named, "interactions"))).toEqual(names);

  await writeFile(join(app, "evidence", "broken.json"), "{ not json");
  expect(await run(verifyCommand, app)).toBe(1);
  expect(out[0]).toMatch(/evidence\/broken\.json/);

  let stdout = "";
  out = [];
  expect(await exportCommand(["openapi", join(EXAMPLES, "simple-spa")], log, (s) => (stdout += s))).toBe(0);
  expect(JSON.parse(stdout)).toMatchObject({ openapi: "3.1.0", info: { title: "Acme Store" } });
  expect(out[0]).toBe("7 operations");
});

it("imports a spec into a folder and refuses bad usage", async () => {
  expect(await run(importCommand, "openapi", join(FIXTURES, "bookshop.openapi.yaml"), "--out", join(dir, "books"))).toBe(0);
  expect(out.at(-1)).toMatch(/^wrote \d+ files to /);
  expect(await run(importCommand, "openapi", join(FIXTURES, "bookshop.openapi.yaml"), "--out", join(dir, "books"), "--keep-static")).toBe(2);
  expect(await run(importCommand, "har", join(FIXTURES, "shopfront-session.har"), "--out", join(dir, "x"), "--base-url", "http://a.test")).toBe(2);
  expect(await run(importCommand, "openapi", join(FIXTURES, "shopfront-session.har"), "--out", join(dir, "y"))).toBe(1);
  expect(out[0]).toMatch(/not an OpenAPI 3.0 or 3.1 document/);
  expect(await run(exportCommand, "swagger", "x")).toBe(2);
  expect(await run(exportCommand, "openapi")).toBe(2);
  expect(await run(exportCommand, "openapi", "x", "--app", "y")).toBe(2);
  expect(await run(verifyCommand)).toBe(2);
  expect(await run(verifyCommand, join(dir, "books"), "--pending")).toBe(2);
  expect(await run(verifyCommand, "--app", "nope", "--store", join(dir, "nostore"))).toBe(1);
});
