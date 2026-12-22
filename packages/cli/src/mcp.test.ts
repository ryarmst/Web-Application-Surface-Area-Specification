import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, beforeEach, expect, it } from "vitest";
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

it("refuses what it cannot serve, on standard error", async () => {
  const out: string[] = [];
  const run = (...args: string[]) => mcpCommand(args, (s) => out.push(s));
  expect(await run("--nope")).toBe(2);
  expect(out.at(-1)).toContain("Unknown option --nope");
  expect(await run("--store")).toBe(2);
  expect(out.at(-1)).toContain("--store needs a value");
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
