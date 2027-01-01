import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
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

it("takes States from the context file beside a HAR, or from --state", async () => {
  const har = join(dir, "001-alice.har");
  await copyFile(join(FIXTURES, "shopfront-revisit.har"), har);
  expect(await run("har", har, "--app", "a", "--store", join(dir, "s1"), "--state", "Buyer")).toBe(0);
  expect(out.join("\n")).toMatch(/requests by state: .*Buyer/);
  await writeFile(join(dir, "001-alice.context.jsonl"), Array.from({ length: 200 }, (_, entry) => JSON.stringify({ entry, state: "Alice", how: "crawl" })).join("\n"));
  expect(await run("har", har, "--app", "a", "--store", join(dir, "s2"))).toBe(0);
  expect(out[0]).toBe("States: from the context file beside the capture");
  expect(out.join("\n")).toMatch(/requests by state: .*Alice/);
  await writeFile(join(dir, "001-alice.context.jsonl"), '{"entry":0,"state":"A"}\n{"entry":"x"}');
  expect(await run("har", har, "--app", "a", "--store", join(dir, "s3"))).toBe(1);
  expect(out[0]).toMatch(/line 2: entry is not an index/);
});

it("imports the files of several States together", async () => {
  const write = async (state: string, status: number) => {
    const response = { status, headers: [{ name: "Content-Type", value: "application/json" }], content: { mimeType: "application/json", text: "{}" } };
    await writeFile(join(dir, `${state}.har`), JSON.stringify({ log: { entries: [{ startedDateTime: "2026-12-31T10:00:00Z", request: { method: "GET", url: "http://shop.test/api/reports", headers: [] }, response }] } }));
    await writeFile(join(dir, `${state}.context.jsonl`), JSON.stringify({ entry: 0, state }));
    return join(dir, `${state}.har`);
  };
  const [bob, ada] = [await write("bob", 404), await write("ada", 200)];
  expect(await run("har", bob, ada, "--out", join(dir, "both"))).toBe(0);
  expect(out[0]).toBe("States: from the context files beside 2 of 2 captures");
  expect(out).toContain("requests by state: 1 ada, 1 bob");
  expect(out).toContain("observations: 2 created, 0 given new evidence, 0 unchanged");
  expect(await run("har", bob, "--out", join(dir, "one"))).toBe(0);
  expect(out.join()).toContain("Left out 1 address that answered only 404 or 410: GET /api/reports");
  expect(await run("har", bob, "--out", join(dir, "kept"), "--keep-not-found")).toBe(0);
  expect(out).toContain("observations: 1 created, 0 given new evidence, 0 unchanged");
  expect(await run("har", bob, join(dir, "gone.har"), "--out", join(dir, "x"))).toBe(1);
  expect(out[0]).toMatch(/^No such file: .*gone\.har$/);
  expect(await run("openapi", "a.yaml", "b.yaml", "--app", "a")).toBe(2);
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
