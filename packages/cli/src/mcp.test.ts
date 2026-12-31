import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SqliteStore } from "@wasms/store";
import { mcpCommand } from "./mcp.js";
import { storeCommand } from "./store.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
// The built command, as a client starts it: npm run build comes before npm test.
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-mcp-cli-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function ask(args: string[], tool: string, input: Record<string, unknown>, env: Record<string, string> = {}) {
  const client = new Client({ name: "test", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", ...args], env: { PATH: process.env.PATH ?? "", ...env }, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (d) => (stderr += String(d)));
  await client.connect(transport);
  const r = await client.callTool({ name: tool, arguments: input });
  await client.close();
  return { text: (r.content as Array<{ text: string }>)[0]!.text, stderr };
}

it("serves folders and a store over standard input and output", async () => {
  const folders = await ask([join(EXAMPLES, "simple-spa"), join(EXAMPLES, "graphql-api")], "list_apps", {});
  expect(folders.text).toBe("simple-spa  Acme Store  (folder)\ngraphql-api  Bookshelf  (folder)");
  expect(folders.stderr).toContain("serving simple-spa, graphql-api");

  const store = join(dir, "store");
  await storeCommand(["import", join(EXAMPLES, "simple-spa"), join(EXAMPLES, "soap-service"), "--store", store], () => {});
  expect((await ask(["--store", store, "--app", "soap-service"], "list_apps", {})).text).toBe("soap-service  Acme Billing  (store)");
  expect((await ask([], "list_apps", {}, { WASMS_STORE: store })).text).toContain("simple-spa");
});

it("changes a store, holds what a person has to agree to, and leaves the tool out with --read-only", async () => {
  const store = join(dir, "store");
  await storeCommand(["import", join(EXAMPLES, "simple-spa"), "--store", store], () => {});
  const add = { message: "Add a role", changes: [{ action: "create", type: "role", document: { name: "Auditor" } }] };
  const added = await ask(["--store", store], "propose_changes", add);
  expect(added.text).toMatch(/^Applied as chg_/);
  expect(added.stderr).toContain("changes to the store are allowed");
  const rename = { message: "Rename", changes: [{ action: "edit", id: "int_01M8QEDC0S000000000000000S", set: [{ path: "/name", value: "Sign in" }] }] };
  expect((await ask(["--store", store], "propose_changes", rename)).text).toMatch(/^Waiting for review as chg_/);
  expect((await ask(["--store", store, "--review", "all"], "propose_changes", { ...add, dryRun: true })).text).toMatch(/^Dry run: this would wait for review/);
  await expect(ask(["--store", store, "--read-only"], "propose_changes", add)).rejects.toThrow(/propose_changes/);

  const db = await SqliteStore.open(store);
  const [waiting, applied] = await db.listChangesets("simple-spa");
  await db.close();
  expect(waiting).toMatchObject({ status: "pending", source: "llm", tool: "wasms mcp", actor: "test 1", message: "Rename" });
  expect(applied).toMatchObject({ status: "applied", source: "llm", actor: "test 1", message: "Add a role" });
});

it("refuses what it cannot serve, on standard error", async () => {
  const out: string[] = [];
  const run = (...args: string[]) => mcpCommand(args, (s) => out.push(s));
  expect(await run("--nope")).toBe(2);
  expect(out.at(-1)).toContain("Unknown option --nope");
  expect(await run("--store")).toBe(2);
  expect(out.at(-1)).toContain("--store needs a value");
  expect(await run("--review", "some")).toBe(2);
  expect(out.at(-1)).toContain('--review takes "all"');
  expect(await run(dir)).toBe(2);
  expect(out.at(-1)).toContain("is not an application folder");
  expect(await run("--store", join(dir, "none"))).toBe(2);
  expect(out.at(-1)).toContain("No store in");
  expect(await run(join(EXAMPLES, "simple-spa"), "--app", "simple-spa")).toBe(2);
  expect(out.at(-1)).toContain("give --store too");
  const store = join(dir, "store");
  await storeCommand(["import", join(EXAMPLES, "simple-spa"), "--store", store], () => {});
  expect(await run("--store", store, "--app", "nope")).toBe(2);
  expect(out.at(-1)).toContain("has no application nope");
  expect(await run("--store", store, join(EXAMPLES, "simple-spa"))).toBe(1);
  expect(out.at(-1)).toContain("Two applications are named simple-spa");
});

it("imports captures from one folder and maps them, only with --captures", async () => {
  const store = join(dir, "store");
  await storeCommand(["init", "--store", store], () => {});
  const captures = fileURLToPath(new URL("../../import/test/fixtures", import.meta.url));
  const input = { app: "shopfront", file: "shopfront-session.har" };
  await expect(ask(["--store", store], "ingest_capture", input)).rejects.toThrow(/ingest_capture/);
  expect((await ask(["--store", store, "--captures", captures], "ingest_capture", input)).text).toMatch(/mapping: 59 of 59 exchanges pass/);
  expect((await ask(["--store", store], "map_traffic", { decisions: [{ kind: "skip", path: "/api/debug/*", reason: "Test only" }] })).text).toMatch(/^Applied as chg_[\s\S]*Test only/);
  const said: string[] = [];
  const fails = async (args: string[]) => [await mcpCommand(args, (s) => said.push(s)), said.at(-1)];
  expect(await fails(["--store", store, "--captures", captures, "--read-only"])).toEqual([2, expect.stringContaining("does not go with --read-only")]);
  expect(await fails([join(EXAMPLES, "simple-spa"), "--captures", captures])).toEqual([2, expect.stringContaining("give --store too")]);
  expect(await fails(["--store", store, "--captures", join(dir, "none")])).toEqual([2, expect.stringContaining("is not a folder")]);
});
