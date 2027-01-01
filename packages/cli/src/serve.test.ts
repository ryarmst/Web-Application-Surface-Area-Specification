import { toExchange, type HarEntry } from "@wasms/core";
import { cp, mkdtemp, readFile, readdir, rename, symlink, writeFile, mkdir, stat } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "./serve.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const LOGIN = "int_01M8QEDC0S000000000000000S";
const TOKEN = "test-token-0123456789";

let root: string;
let server: RunningServer;
let cookie = "";
let edited: string;

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json(): unknown;
}

/** A request with full control over Host and Origin, which fetch does not allow. */
function call(path: string, options: { method?: string; body?: unknown; host?: string; origin?: string | null; cookie?: string } = {}): Promise<Reply> {
  const method = options.method ?? "GET";
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = { Host: options.host ?? `127.0.0.1:${server.port}` };
  const origin = options.origin === undefined ? (method === "GET" ? null : `http://127.0.0.1:${server.port}`) : options.origin;
  if (origin) headers.Origin = origin;
  if (options.cookie ?? cookie) headers.Cookie = options.cookie ?? cookie;
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: server.port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) as unknown });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "wasms-serve-"));
  await cp(EXAMPLES, join(root, "ws"), { recursive: true });
  const ui = join(root, "ui");
  await mkdir(ui);
  await writeFile(join(ui, "index.html"), "<!doctype html><html><head><title>x</title></head><body></body></html>");
  edited = join(root, "edited.txt");
  // The editor records the file it was asked to open.
  const script = join(root, "editor.mjs");
  await writeFile(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(edited)}, process.argv[2]);`);
  server = await startServer({ root: join(root, "ws"), port: 0, ui, token: TOKEN, editor: `"${process.execPath}" "${script}"` });
});

afterAll(async () => {
  await server?.close();
});

describe("wasms serve: access control (plan F4)", () => {
  it("prints an address on 127.0.0.1 with the token in the fragment", () => {
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/#auth=${TOKEN}`);
  });

  it("refuses other Host headers, so DNS rebinding cannot reach it", async () => {
    expect((await call("/", { host: "evil.test" })).status).toBe(403);
    expect((await call("/api/apps", { host: `evil.test:${server.port}` })).status).toBe(403);
    expect((await call("/", { host: `localhost:${server.port}` })).status).toBe(200);
  });

  it("answers a token of a different byte length with 403, not a crash (review M1)", async () => {
    expect((await call("/api/session", { method: "POST", body: { token: "é".repeat(TOKEN.length) } })).status).toBe(403);
  });

  it("answers malformed escapes in the URL with 400 (review M2)", async () => {
    expect((await call("/api/apps/%E0%A4%A")).status).toBe(400);
    expect((await call("/%E0%A4%A")).status).toBe(400);
  });

  it("needs a session for the API, and the token works once", async () => {
    expect((await call("/api/apps")).status).toBe(401);
    expect((await call("/api/session", { method: "POST", body: { token: "wrong" } })).status).toBe(403);
    const ok = await call("/api/session", { method: "POST", body: { token: TOKEN } });
    expect(ok.status).toBe(200);
    const setCookie = String(ok.headers["set-cookie"]);
    expect(setCookie).toMatch(/^wasms_session=[\w-]+; HttpOnly; SameSite=Strict; Path=\//);
    cookie = setCookie.split(";")[0]!;
    expect((await call("/api/session", { method: "POST", body: { token: TOKEN }, cookie: "x=y" })).status).toBe(403);
    expect((await call("/api/session")).status).toBe(200);
    expect((await call("/api/apps")).status).toBe(200);
  });

  it("refuses writes without this server's Origin", async () => {
    expect((await call(`/api/apps/simple-spa`, { method: "PATCH", body: { name: "x" }, origin: null })).status).toBe(403);
    expect((await call(`/api/apps/simple-spa`, { method: "PATCH", body: { name: "x" }, origin: "https://evil.test" })).status).toBe(403);
  });

  it("marks the explorer page as served and keeps paths inside their folders", async () => {
    const page = await call("/");
    expect(page.text).toContain('<meta name="wasms-server" content="1" />');
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect((await call("/%2e%2e/%2e%2e/etc/passwd")).text).not.toContain("root:");
    expect((await call("/api/apps/..%2F..%2Fetc")).status).toBe(400);
    expect((await call(`/api/apps/simple-spa/open`, { method: "POST", body: { path: "../../../etc/passwd" } })).status).toBe(400);
  });
});

describe("wasms serve: applications", () => {
  it("lists the application folders with counts", async () => {
    const apps = (await call("/api/apps")).json() as Array<{ slug: string; counts: { interactions: number; evidence: number }; backend: string }>;
    expect(apps.map((a) => a.slug)).toEqual(["graphql-api", "oauth-flow", "simple-spa", "soap-service"]);
    expect(apps.find((a) => a.slug === "simple-spa")).toMatchObject({ backend: "server", counts: { interactions: 8, evidence: 5 } });
  });

  it("loads an application's documents with their paths, and lists and reads evidence", async () => {
    const app = (await call("/api/apps/simple-spa")).json() as { documents: Array<{ doc: { id: string }; source: string }>; evidence: string[] };
    expect(app.documents.find((d) => d.doc.id === LOGIN)?.source).toBe(`interactions/${LOGIN}.json`);
    expect(app.evidence).toHaveLength(5);
    const exchange = (await call(`/api/apps/simple-spa/evidence/${app.evidence[0]}`)).json() as { hash: string };
    expect(exchange.hash).toBe(app.evidence[0]);
    expect((await call("/api/apps/simple-spa/evidence/sha256:zz")).status).toBe(400);
  });

  it("rejects schema-invalid documents and writes valid ones atomically", async () => {
    const file = join(root, "ws", "simple-spa", "interactions", `${LOGIN}.json`);
    const before = await readFile(file, "utf8");
    const doc = JSON.parse(before) as Record<string, unknown>;
    const bad = await call("/api/apps/simple-spa/changes", { method: "POST", body: { put: [{ ...doc, safety: "sometimes" }] } });
    expect(bad.status).toBe(422);
    expect((bad.json() as { error: string }).error).toMatch(/safety/);
    expect(await readFile(file, "utf8")).toBe(before);
    const good = await call("/api/apps/simple-spa/changes", { method: "POST", body: { put: [{ name: "Sign in", ...doc, safety: "safe" }] } });
    expect(good.status).toBe(200);
    const after = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(after).toMatchObject({ safety: "safe" });
    expect(Object.keys(after).slice(0, 2)).toEqual(["$schema", "id"]);
    expect((await readdir(join(root, "ws", "simple-spa", "interactions"))).some((f) => f.endsWith(".tmp"))).toBe(false);
  });

  it("deletes documents but never the Application", async () => {
    const finding = (await readdir(join(root, "ws", "simple-spa", "findings")))[0]!.replace(/\.json$/, "");
    expect((await call("/api/apps/simple-spa/changes", { method: "POST", body: { delete: [finding] } })).status).toBe(200);
    await expect(stat(join(root, "ws", "simple-spa", "findings", `${finding}.json`))).rejects.toThrow();
    expect((await call("/api/apps/simple-spa/changes", { method: "POST", body: { delete: ["app_01M8QEDC1N000000000000001N"] } })).status).toBe(422);
  });

  it("refuses a save over a file that changed since the edit began, and then writes none of it", async () => {
    const dir = join(root, "ws", "simple-spa");
    const read = async (file: string) => JSON.parse(await readFile(join(dir, file), "utf8")) as Record<string, unknown> & { id: string };
    const file = `interactions/${LOGIN}.json`;
    const role = `roles/${(await readdir(join(dir, "roles")))[0]!}`;
    const [base, otherBase] = [await read(file), await read(role)];
    const save = (change: object) => call("/api/apps/simple-spa/changes", { method: "POST", body: change });
    // This server's own write, from another tab: the watcher reports it to nobody.
    expect((await save({ put: [{ ...base, description: "Theirs" }], base: { [LOGIN]: base } })).status).toBe(200);
    const mine = { put: [{ ...otherBase, description: "Mine" }, { ...base, description: "Mine" }], base: { [LOGIN]: base, [otherBase.id]: otherBase } };
    const stale = await save(mine);
    expect(stale.status).toBe(409);
    expect((stale.json() as { details: string[] }).details).toEqual([LOGIN]);
    expect(await read(role)).toEqual(otherBase);
    expect((await save({ delete: [LOGIN], base: { [LOGIN]: base } })).status).toBe(409);
    expect((await read(file)).description).toBe("Theirs");
    // Deleted meanwhile, or half written by an editor.
    await rename(join(dir, file), join(root, "aside.json"));
    expect((await save(mine)).status).toBe(409);
    await writeFile(join(dir, file), "{ half");
    const broken = await save(mine);
    expect(broken.status).toBe(422);
    expect((broken.json() as { error: string }).error).toContain("not valid JSON");
    await rename(join(root, "aside.json"), join(dir, file));
    // Over the version that is there, it is written. A new document has no version yet.
    expect((await save({ ...mine, base: { ...mine.base, [LOGIN]: { ...base, description: "Theirs" } } })).status).toBe(200);
    expect((await read(file)).description).toBe("Mine");
    expect((await save({ put: [base, otherBase], base: [base] })).status).toBe(400);
    expect((await save({ put: [base, otherBase] })).status).toBe(200);
  });

  it("stores exchanges only when their hash matches their entry", async () => {
    const entry: HarEntry = { startedDateTime: new Date().toISOString(), time: 1, request: { method: "GET", url: "https://h.test/x", httpVersion: "HTTP/1.1", headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: 0 }, response: { status: 200, statusText: "OK", httpVersion: "HTTP/1.1", headers: [], cookies: [], content: { size: 0, mimeType: "text/plain" }, redirectURL: "", headersSize: -1, bodySize: 0 }, cache: {}, timings: { send: 0, wait: 0, receive: 0 } } as unknown as HarEntry;
    const exchange = await toExchange(entry);
    const forged = { ...exchange, hash: `sha256:${"0".repeat(64)}` };
    expect((await call("/api/apps/simple-spa/evidence", { method: "POST", body: forged })).status).toBe(422);
    expect((await call("/api/apps/simple-spa/evidence", { method: "POST", body: exchange })).status).toBe(201);
    expect(((await call("/api/apps/simple-spa/evidence")).json() as string[]).includes(exchange.hash)).toBe(true);
  });

  it("creates, renames and moves an application to the trash", async () => {
    const app = JSON.parse(await readFile(join(root, "ws", "oauth-flow", "application.json"), "utf8")) as Record<string, unknown>;
    const created = await call("/api/apps", { method: "POST", body: { name: "New app", documents: [app] } });
    expect(created.status).toBe(201);
    expect(created.json()).toMatchObject({ slug: "new-app", name: "New app" });
    expect(JSON.parse(await readFile(join(root, "ws", "new-app", "application.json"), "utf8"))).toMatchObject({ name: "New app" });
    expect((await call("/api/apps/new-app", { method: "PATCH", body: { name: "Renamed" } })).json()).toMatchObject({ slug: "new-app", name: "Renamed" });
    const removed = (await call("/api/apps/new-app", { method: "DELETE" })).json() as { trash: string };
    expect(removed.trash).toContain(join(".wasms", "trash", "new-app-"));
    expect(JSON.parse(await readFile(join(removed.trash, "application.json"), "utf8"))).toMatchObject({ name: "Renamed" });
    expect((await call("/api/apps/new-app")).status).toBe(404);
  });

  it("validates every exchange before creating an application, leaving no folder on failure (review B7)", async () => {
    const app = JSON.parse(await readFile(join(root, "ws", "oauth-flow", "application.json"), "utf8")) as Record<string, unknown>;
    const bad = await call("/api/apps", { method: "POST", body: { name: "Half made", documents: [app], exchanges: [{ hash: "sha256:00" }] } });
    expect(bad.status).toBe(422);
    await expect(stat(join(root, "ws", "half-made"))).rejects.toThrow();
  });

  it("refuses writes through a symbolic link that leaves the workspace (review B1)", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    const findings = join(root, "ws", "graphql-api", "findings");
    await rename(findings, join(root, "findings-moved"));
    await symlink(outside, findings);
    const app = (await call("/api/apps/graphql-api")).json() as { documents: Array<{ doc: { id: string } }> };
    const finding = JSON.parse(await readFile(join(root, "findings-moved", (await readdir(join(root, "findings-moved")))[0]!), "utf8")) as { id: string };
    expect(app.documents.length).toBeGreaterThan(0);
    const put = await call("/api/apps/graphql-api/changes", { method: "POST", body: { put: [{ ...finding, id: finding.id.replace(/.$/, "Z") }] } });
    expect(put.status).toBe(400);
    expect(await readdir(outside)).toEqual([]);
  });

  it("returns only the files asked for, with parse errors, for partial reloads (review P1)", async () => {
    const dir = join(root, "ws", "simple-spa", "interactions");
    await writeFile(join(dir, "broken.json"), "{ not json");
    const reply = (await call(`/api/apps/simple-spa/files?path=interactions/${LOGIN}.json&path=interactions/broken.json&path=interactions/gone.json`)).json() as { files: Array<{ path: string; json?: { id: string }; error?: string }> };
    expect(reply.files[0]!.json?.id).toBe(LOGIN);
    expect(reply.files[1]!.error).toMatch(/JSON/);
    expect(reply.files[2]).toEqual({ path: "interactions/gone.json" });
    const apps = (await call("/api/apps/simple-spa")).json() as { problems: Array<{ code: string; source: string }> };
    expect(apps.problems).toContainEqual(expect.objectContaining({ code: "parse-error", source: "interactions/broken.json" }));
    await rename(join(dir, "broken.json"), join(root, "broken.json"));
    expect((await call("/api/apps/simple-spa/files?path=../../x")).status).toBe(400);
  });

  it("lists the other applications when one application.json is broken (review B5)", async () => {
    const file = join(root, "ws", "soap-service", "application.json");
    const text = await readFile(file, "utf8");
    await writeFile(file, "<<<<<<< conflict");
    const apps = await call("/api/apps");
    expect(apps.status).toBe(200);
    expect((apps.json() as Array<{ slug: string; name: string }>).find((a) => a.slug === "soap-service")?.name).toMatch(/cannot be read/);
    await writeFile(file, text);
  });

  it("keeps explorer settings under .wasms/settings", async () => {
    expect((await call("/api/settings/explorer-layout")).status).toBe(204);
    expect((await call("/api/settings/explorer-layout", { method: "PUT", body: { state: { views: {} } } })).status).toBe(204);
    expect((await call("/api/settings/explorer-layout")).json()).toEqual({ state: { views: {} } });
    expect(JSON.parse(await readFile(join(root, "ws", ".wasms", "settings", "explorer-layout.json"), "utf8"))).toEqual({ state: { views: {} } });
    expect((await call("/api/settings/..%2Fx", { method: "PUT", body: {} })).status).toBe(400);
    // An empty body is refused rather than written as "undefined" (review B7).
    expect((await call("/api/settings/explorer-layout", { method: "PUT" })).status).toBe(400);
    // The folders the server makes for itself are kept out of git (review S1).
    expect(await readFile(join(root, "ws", ".wasms", "settings", ".gitignore"), "utf8")).toMatch(/^\*$/m);
    expect(await readFile(join(root, "ws", ".wasms", "trash", ".gitignore"), "utf8")).toMatch(/^\*$/m);
  });

  it("keeps an application's suppressions in its own .wasms folder, where they can be committed", async () => {
    expect((await call("/api/apps/simple-spa/suppressions")).json()).toEqual({ suppressions: [] });
    const list = [{ key: "WASMS-A006:int_01M8QEDC0X000000000000000X", rule: "WASMS-A006", reason: "Tested by hand" }];
    expect((await call("/api/apps/simple-spa/suppressions", { method: "PUT", body: { suppressions: list } })).status).toBe(200);
    expect((await call("/api/apps/simple-spa/suppressions")).json()).toEqual({ suppressions: list });
    expect(JSON.parse(await readFile(join(root, "ws", "simple-spa", ".wasms", "suppressions.json"), "utf8"))).toEqual({ suppressions: list });
    expect((await call("/api/apps/simple-spa/suppressions", { method: "PUT", body: { suppressions: [{ rule: "x" }] } })).status).toBe(400);
    expect((await call("/api/apps/simple-spa/suppressions", { method: "PUT", body: {} })).status).toBe(400);
  });

  it("opens a saved file in the configured editor", async () => {
    expect((await call("/api/apps/simple-spa/open", { method: "POST", body: { path: `interactions/${LOGIN}.json` } })).json()).toEqual({ opened: true });
    await until(async () => (await readFile(edited, "utf8").catch(() => "")).endsWith(`${LOGIN}.json`));
    expect((await call("/api/apps/simple-spa/open", { method: "POST", body: { path: "interactions/missing.json" } })).status).toBe(404);
  });
});

describe("wasms serve: outside changes", () => {
  it("reports files changed by other programs, but not its own writes", async () => {
    const events: string[] = [];
    const req = request({ host: "127.0.0.1", port: server.port, path: "/api/apps/simple-spa/events", headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => events.push(chunk));
    });
    req.end();
    await until(() => events.join("").includes(": watching")).catch(() => { throw new Error(`no stream: ${JSON.stringify(events)}`); });
    const file = join(root, "ws", "simple-spa", "interactions", `${LOGIN}.json`);
    const doc = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await call("/api/apps/simple-spa/changes", { method: "POST", body: { put: [{ ...doc, name: "Own write" }] } });
    await new Promise((r) => setTimeout(r, 700));
    expect(events.join("")).not.toContain("event: change");
    await writeFile(file, JSON.stringify({ ...doc, name: "Edited in an IDE" }, null, 2));
    await until(() => events.join("").includes("event: change"));
    expect(events.join("")).toContain(`interactions/${LOGIN}.json`);

    // A subfolder of a type folder is watched too, including one made after watching began (review M4).
    await mkdir(join(root, "ws", "simple-spa", "interactions", "orders"));
    await new Promise((r) => setTimeout(r, 300));
    await writeFile(join(root, "ws", "simple-spa", "interactions", "orders", "nested.json"), "{}");
    await until(() => events.join("").includes("interactions/orders/nested.json"));

    // Suppressions changed by another program (a git pull, say) are reported; the server's own write is not.
    await call("/api/apps/simple-spa/suppressions", { method: "PUT", body: { suppressions: [{ key: "WASMS-A006:x", rule: "WASMS-A006" }] } });
    await new Promise((r) => setTimeout(r, 700));
    expect(events.join("")).not.toContain(".wasms/suppressions.json");
    await writeFile(join(root, "ws", "simple-spa", ".wasms", "suppressions.json"), JSON.stringify({ suppressions: [] }));
    await until(() => events.join("").includes(".wasms/suppressions.json"));
    req.destroy();
  });

  it("deleting an application cancels its pending index.md, which would recreate the folder (review B4)", async () => {
    const app = JSON.parse(await readFile(join(root, "ws", "oauth-flow", "application.json"), "utf8")) as Record<string, unknown>;
    const { slug } = (await call("/api/apps", { method: "POST", body: { name: "Short lived", documents: [app] } })).json() as { slug: string };
    await call(`/api/apps/${slug}`, { method: "PATCH", body: { name: "Renamed" } });
    expect((await call(`/api/apps/${slug}`, { method: "DELETE" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 2300));
    await expect(stat(join(root, "ws", slug))).rejects.toThrow();
  });
});

describe("wasms serve: editors (review B9, M2)", () => {
  async function signedIn(options: { editor?: string }) {
    const saved = { WASMS_EDITOR: process.env.WASMS_EDITOR, EDITOR: process.env.EDITOR };
    delete process.env.WASMS_EDITOR;
    delete process.env.EDITOR;
    const dir = await mkdtemp(join(tmpdir(), "wasms serve "));
    await cp(join(EXAMPLES, "simple-spa"), join(dir, "my app #1"), { recursive: true });
    const other = await startServer({ root: join(dir, "my app #1"), port: 0, token: TOKEN, ...options });
    Object.assign(process.env, Object.fromEntries(Object.entries(saved).filter(([, v]) => v !== undefined)));
    const res = await fetch(`http://127.0.0.1:${other.port}/api/session`, { method: "POST", headers: { Origin: `http://127.0.0.1:${other.port}`, "Content-Type": "application/json" }, body: JSON.stringify({ token: TOKEN }) });
    const session = res.headers.get("set-cookie")!.split(";")[0]!;
    const open = (path: string) =>
      fetch(`http://127.0.0.1:${other.port}/api/apps/my-app-1/open`, { method: "POST", headers: { Origin: `http://127.0.0.1:${other.port}`, Cookie: session, "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
    return { other, dir, open };
  }

  it("escapes the vscode:// link's path when no editor is set", async () => {
    const { other, dir, open } = await signedIn({ editor: "   " });
    const reply = (await (await open(`interactions/${LOGIN}.json`)).json()) as { url: string };
    expect(reply.url).toBe(`vscode://file${join(dir, "my app #1", "interactions", `${LOGIN}.json`).split("/").map(encodeURIComponent).join("/")}`);
    expect(reply.url).toContain("my%20app%20%231");
    await other.close();
  });

  it("reports an editor that cannot be started", async () => {
    const { other, open } = await signedIn({ editor: "/no/such/editor --wait" });
    const reply = await open(`interactions/${LOGIN}.json`);
    expect(reply.status).toBe(500);
    expect(((await reply.json()) as { error: string }).error).toMatch(/Could not run the editor/);
    await other.close();
  });
});
