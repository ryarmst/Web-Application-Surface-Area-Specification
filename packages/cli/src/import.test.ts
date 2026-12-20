import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { importCommand } from "./import.js";
import { storeCommand } from "./store.js";

const FIXTURES = fileURLToPath(new URL("../../import/test/fixtures/", import.meta.url));

let dir: string;
let out: string[];
const log = (s: string) => out.push(s);
const run = async (...args: string[]) => {
  out = [];
  return importCommand(args, log);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-import-cli-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("imports HAR and Burp captures into a store, once", async () => {
  const store = join(dir, "store");
  expect(await run("har", join(FIXTURES, "shopfront-session.har"), "--app", "shopfront", "--store", store, "--actor", "tester")).toBe(0);
  expect(out[0]).toBe("read 66 entries: 59 imported, 7 static skipped, 0 other skipped; 59 exchanges");
  expect(out.at(-1)).toMatch(/^created shopfront: changeset \S+ applied, 43 written$/);
  expect(await run("har", join(FIXTURES, "shopfront-session.har"), "--app", "shopfront", "--store", store)).toBe(0);
  expect(out.at(-1)).toMatch(/already holds everything/);
  expect(await run("burp", join(FIXTURES, "shopfront-burp.xml"), "--app", "shopfront", "--store", store, "--pending")).toBe(0);
  expect(out).toContain("requests by state: 6 bob@shop.test");
  expect(out.at(-1)).toMatch(/changeset \S+ pending/);
  out = [];
  await storeCommand(["list", "--store", store], log);
  expect(out[0]).toMatch(/^shopfront .*32 interactions, 3 states, .*65 exchanges, 1 pending$/);
});

it("writes a folder with --out and refuses bad usage", async () => {
  expect(await run("har", join(FIXTURES, "shopfront-revisit.har"), "--out", join(dir, "app"))).toBe(0);
  expect(out.at(-1)).toMatch(/^wrote \d+ files to /);
  expect(await run("zip", "x")).toBe(2);
  expect(await run("har", "x.har")).toBe(2);
  expect(await run("har", "x.har", "--app", "a", "--out", "o", "--store", "s")).toBe(2);
  expect(await run("har", "x.har", "--out", "o", "--pending")).toBe(2);
  expect(await run("har", join(dir, "missing.har"), "--out", join(dir, "o"))).toBe(1);
  expect(out[0]).toMatch(/No such file/);
});
