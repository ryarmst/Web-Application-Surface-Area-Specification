import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { toExchange, type HarEntry, type WasmsDocument } from "@wasms/core";
import { SqliteStore } from "@wasms/store";
import { evidenceCommand } from "./evidence.js";
import { storeCommand } from "./store.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const INTERACTION = "int_01M8QEDC0S000000000000000S";

let dir: string;
let out: string[];
const run = async (...args: string[]) => {
  out = [];
  return evidenceCommand([...args, "--store", join(dir, "store"), "--actor", "tester"], (s) => out.push(s));
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-evidence-cli-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Three identical responses on three days in one Observation: the middle one is a duplicate. */
async function seed(): Promise<string[]> {
  expect(await storeCommand(["import", join(EXAMPLES, "simple-spa"), "--store", join(dir, "store")], () => {})).toBe(0);
  const store = await SqliteStore.open(join(dir, "store"));
  const hashes: string[] = [];
  for (const day of [1, 2, 3]) {
    const entry = {
      startedDateTime: `2026-12-0${day}T10:00:00.000Z`,
      request: { method: "GET", url: "https://api.acme-store.test/orders/1", headers: [] },
      response: { status: 200, headers: [{ name: "Date", value: `day ${day}` }], content: { size: 2, mimeType: "application/json", text: "{}" } },
    } as unknown as HarEntry;
    const exchange = await toExchange(entry);
    await store.putExchange("simple-spa", exchange);
    hashes.push(exchange.hash);
  }
  const interaction = (await store.getDocument("simple-spa", INTERACTION))!.document as WasmsDocument & { observations: Array<{ evidence: Array<{ ref: string }> }> };
  interaction.observations[0]!.evidence = hashes.map((ref) => ({ ref }));
  await store.apply("simple-spa", { put: [interaction] }, { source: "cli" });
  await store.close();
  return hashes;
}

it("reports on a dry run, then purges", async () => {
  const [, middle] = await seed();
  const files = await readdir(join(dir, "store", "evidence"));
  expect(await run("purge", "--dry-run")).toBe(0);
  expect(out[0]).toBe("simple-spa: would remove 1 duplicate reference from Observations, 1 exchange");
  expect(out[1]).toMatch(new RegExp(`^ {2}${INTERACTION} obs_\\w+ {2}${middle!.slice(0, 19)}… {2}duplicates sha256:`));
  expect(out[2]).toBe(`  exchange  ${middle}`);
  expect(out.at(-1)).toBe("files: would remove 1 evidence file, 0 wire files no application holds");
  expect(await readdir(join(dir, "store", "evidence"))).toEqual(files);

  expect(await run("purge", "--app", "simple-spa")).toBe(0);
  expect(out[0]).toMatch(/^simple-spa: removed 1 duplicate reference from Observations, 1 exchange \(chg_\w+\)$/);
  expect(await readdir(join(dir, "store", "evidence"))).not.toContain(`${middle!.slice(7)}.json`);

  expect(await run("purge")).toBe(0);
  expect(out).toEqual(["simple-spa: nothing to remove", "files: none to remove"]);
});

it("reports usage errors, a missing store and an unknown application", async () => {
  expect(await run("prune")).toBe(2);
  expect(await run("purge", "--bogus")).toBe(2);
  expect(await run("purge")).toBe(1);
  expect(out[0]).toMatch(/No store/);
  await seed();
  expect(await run("purge", "--app", "missing")).toBe(1);
  expect(out[0]).toBe('No application "missing".');
});
