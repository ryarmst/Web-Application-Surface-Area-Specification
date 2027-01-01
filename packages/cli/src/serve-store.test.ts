// `wasms serve --store` (M5 S2): the store API under /api/store/.
import { cp, mkdtemp, readFile, readdir } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { typeOfId, type WasmsDocument } from "@wasms/core";
import { SqliteStore, importFolder } from "@wasms/store";
import { serveCommand, startServer, type RunningServer } from "./serve.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const TOKEN = "store-token-0123456789";

interface Reply {
  status: number;
  json(): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Signs in to a server and returns a caller that sends its cookie and Origin. */
async function client(server: RunningServer) {
  let cookie = "";
  const call = (path: string, options: { method?: string; body?: unknown } = {}): Promise<Reply> => {
    const method = options.method ?? "GET";
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers: Record<string, string> = { Host: `127.0.0.1:${server.port}` };
    if (method !== "GET") headers.Origin = `http://127.0.0.1:${server.port}`;
    if (cookie) headers.Cookie = cookie;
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
          const status = res.statusCode ?? 0;
          if (status === 401 && !path.endsWith("/session")) reject(new Error("not signed in"));
          resolve({ status, json: () => JSON.parse(text) as unknown });
        });
        if (res.headers["set-cookie"]) cookie = String(res.headers["set-cookie"]).split(";")[0]!;
      });
      req.on("error", reject);
      req.end(body);
    });
  };
  expect((await call("/api/session", { method: "POST", body: { token: TOKEN } })).status).toBe(200);
  return { call, cookie: () => cookie };
}

const until = async (check: () => boolean, ms = 5000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

let root: string;
let storeDir: string;
let server: RunningServer;
let call: Awaited<ReturnType<typeof client>>["call"];
let cookie: () => string;

async function documents(slug: string): Promise<WasmsDocument[]> {
  return ((await call(`/api/store/apps/${slug}`)).json().documents as Array<{ doc: WasmsDocument }>).map((d) => d.doc);
}
const ofType = (docs: WasmsDocument[], type: string) => docs.find((d) => typeOfId(d.id) === type) as WasmsDocument & { name: string };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "wasms-serve-store-"));
  storeDir = join(root, "store");
  const store = await SqliteStore.open(storeDir);
  await importFolder(store, join(EXAMPLES, "simple-spa"));
  await importFolder(store, join(EXAMPLES, "oauth-flow"));
  await store.close();
  server = await startServer({ store: storeDir, port: 0, token: TOKEN, actor: "tester" });
  ({ call, cookie } = await client(server));
});

afterAll(async () => {
  await server?.close();
});

describe("wasms serve --store", () => {
  it("tells the explorer it holds a store and no folder", async () => {
    expect((await call("/api/session")).json()).toEqual({ single: false, editor: expect.any(Boolean), store: { location: storeDir } });
    expect((await call("/api/apps")).json()).toEqual([]);
  });

  it("lists and loads the store's applications", async () => {
    const apps = (await call("/api/store/apps")).json() as Array<{ slug: string; backend: string; counts: { pending: number } }>;
    expect(apps.map((a) => [a.slug, a.backend])).toEqual([
      ["oauth-flow", "store"],
      ["simple-spa", "store"],
    ]);
    expect(apps[1]!.counts.pending).toBe(0);
    const loaded = (await call("/api/store/apps/simple-spa")).json();
    expect(loaded.summary.name).toBe("Acme Store");
    expect(loaded.documents.find((d: { doc: WasmsDocument }) => d.doc.id.startsWith("app_")).source).toBe("application.json");
    expect(loaded.evidence).toHaveLength(5);
    const exchange = (await call(`/api/store/apps/simple-spa/evidence/${loaded.evidence[0]}`)).json();
    expect(exchange.hash).toBe(loaded.evidence[0]);
    expect((await call("/api/store/apps/nope")).status).toBe(404);
  });

  it("records each save as one explorer changeset, and refuses invalid documents as a whole", async () => {
    const docs = await documents("simple-spa");
    const role = ofType(docs, "role");
    const state = ofType(docs, "state");
    const bad = await call("/api/store/apps/simple-spa/changes", { method: "POST", body: { put: [{ ...role, name: "Shopper" }, { ...state, provenance: "nope" }] } });
    expect(bad.status).toBe(422);
    expect(bad.json().details).toEqual([expect.objectContaining({ id: state.id })]);
    expect(ofType(await documents("simple-spa"), "role").name).toBe(role.name);

    const ok = await call("/api/store/apps/simple-spa/changes", { method: "POST", body: { put: [{ ...role, name: "Shopper" }], delete: [state.id], message: "Rename; Delete" } });
    expect(ok.status).toBe(200);
    expect(ok.json().changeset).toMatchObject({ source: "explorer", actor: "tester", tool: "wasms serve", message: "Rename; Delete", counts: { put: 1, deleted: 1 } });
    const after = await documents("simple-spa");
    expect(ofType(after, "role").name).toBe("Shopper");
    expect(after.some((d) => d.id === state.id)).toBe(false);
    const app = ofType(after, "application");
    expect((await call("/api/store/apps/simple-spa/changes", { method: "POST", body: { delete: [app.id] } })).status).toBe(422);
  });

  it("shows a document's history and reverts a changeset, refusing over later changes unless forced", async () => {
    const role = ofType(await documents("simple-spa"), "role");
    const history = (await call(`/api/store/apps/simple-spa/history/${role.id}`)).json() as Array<{ revision: number; source: string; status: string; changeset: string; document: { name: string } }>;
    expect(history.map((h) => [h.revision, h.source, h.status, h.document.name])).toEqual([
      [2, "explorer", "applied", "Shopper"],
      [1, "import", "applied", "Customer"],
    ]);
    await call("/api/store/apps/simple-spa/changes", { method: "POST", body: { put: [{ ...role, name: "Later" }] } });
    const refused = (await call(`/api/store/apps/simple-spa/changesets/${history[0]!.changeset}/revert`, { method: "POST", body: {} })).json();
    expect(refused).toEqual({ conflicts: [{ id: role.id, expected: 2, current: 3 }] });
    const forced = (await call(`/api/store/apps/simple-spa/changesets/${history[0]!.changeset}/revert`, { method: "POST", body: { force: true } })).json();
    expect(forced.changeset).toMatchObject({ source: "explorer", revertOf: history[0]!.changeset });
    expect(ofType(await documents("simple-spa"), "role").name).toBe("Customer");
    expect((await call(`/api/store/apps/simple-spa/history/${role.id}`)).json()[2]).toMatchObject({ revision: 2, status: "reverted" });
  });

  it("lists pending changesets with diffs and conflicts, and accepts or rejects them", async () => {
    // Another program (wasms import --pending, say) queues two changesets.
    const other = await SqliteStore.open(storeDir);
    const docs = (await other.listDocuments("oauth-flow")).map((d) => d.document);
    const role = ofType(docs, "role");
    const principal = ofType(docs, "principal");
    const first = (await other.apply("oauth-flow", { put: [{ ...role, name: "Queued" }] }, { source: "import", tool: "wasms import har" }, { pending: true })).changeset!;
    // An llm write may not leave what it changes verified (ADR 0026).
    const second = (await other.apply("oauth-flow", { put: [{ ...principal, name: "Queued too", provenance: { ...(principal as { provenance?: object }).provenance, verified: false } }] }, { source: "llm" }, { pending: true })).changeset!;
    await other.close();

    const pending = (await call("/api/store/apps/oauth-flow/changesets?status=pending")).json() as Array<{ id: string }>;
    expect(pending.map((c) => c.id)).toEqual([second.id, first.id]);
    expect((await call("/api/store/apps")).json().find((a: { slug: string }) => a.slug === "oauth-flow").counts.pending).toBe(2);
    const detail = (await call(`/api/store/apps/oauth-flow/changesets/${first.id}`)).json();
    expect(detail.changeset).toMatchObject({ status: "pending", source: "import" });
    expect(detail.changes).toEqual([expect.objectContaining({ id: role.id, baseRevision: 1, currentRevision: 1, before: expect.objectContaining({ name: role.name }), document: expect.objectContaining({ name: "Queued" }) })]);
    expect((await call(`/api/store/apps/simple-spa/changesets/${first.id}`)).status).toBe(404);

    // The role changes in between: accepting reports the conflict until forced.
    await call("/api/store/apps/oauth-flow/changes", { method: "POST", body: { put: [{ ...role, name: "Edited meanwhile" }] } });
    expect((await call(`/api/store/apps/oauth-flow/changesets/${first.id}`)).json().changes[0]).toMatchObject({ currentRevision: 2, conflict: true });
    expect((await call(`/api/store/apps/oauth-flow/changesets/${first.id}/accept`, { method: "POST", body: {} })).json()).toEqual({ conflicts: [{ id: role.id, expected: 1, current: 2 }] });
    const accepted = (await call(`/api/store/apps/oauth-flow/changesets/${first.id}/accept`, { method: "POST", body: { force: true } })).json();
    expect(accepted.changeset.status).toBe("applied");
    expect(ofType(await documents("oauth-flow"), "role").name).toBe("Queued");

    expect((await call(`/api/store/apps/oauth-flow/changesets/${second.id}/reject`, { method: "POST" })).json().changeset.status).toBe("rejected");
    expect(ofType(await documents("oauth-flow"), "principal").name).toBe(principal.name);
    expect((await call(`/api/store/apps/oauth-flow/changesets/${second.id}/accept`, { method: "POST" })).status).toBe(409);
    expect((await call("/api/store/apps/oauth-flow/changesets?status=pending")).json()).toEqual([]);
  });

  it("decides about parts of a pending changeset, with an edit as the person's", async () => {
    const other = await SqliteStore.open(storeDir);
    const role = ofType((await other.listDocuments("oauth-flow")).map((d) => d.document), "role");
    const fresh = ["A", "B"].map((c) => ({ ...role, id: `${role.id.slice(0, -1)}${c}`, name: `Role ${c}`, provenance: { origin: "inferred", verified: false, confidence: 0.5, source: "llm" } })) as [typeof role, typeof role];
    const pending = (await other.apply("oauth-flow", { put: fresh }, { source: "llm" }, { pending: true })).changeset!;
    await other.close();
    expect((await call(`/api/store/apps/oauth-flow/changesets/${pending.id}`)).json().changes).toMatchObject(fresh.map((d) => ({ id: d.id, facts: [d.id] })));
    const decide = (body: unknown) => call(`/api/store/apps/oauth-flow/changesets/${pending.id}/decide`, { method: "POST", body });
    for (const body of [{}, { decisions: { [fresh[0].id]: "maybe" } }, { decisions: {}, edits: [{}] }]) expect((await decide(body)).status).toBe(400);
    expect((await decide({ decisions: { [role.id]: "accept" } })).status).toBe(422);
    const result = (await decide({ decisions: { [fresh[0].id]: "accept" }, edits: [{ ...fresh[0], name: "Support" }] })).json();
    expect(result).toMatchObject({ changeset: { source: "llm", status: "applied" }, edited: { source: "explorer", tool: "wasms serve" }, waiting: { id: pending.id, counts: { put: 1 } }, conflicts: [] });
    expect((await documents("oauth-flow")).find((d) => d.id === fresh[0].id)).toMatchObject({ name: "Support" });
  });

  it("reports writes by other programs, but not its own", async () => {
    const events: string[] = [];
    const req = request({ host: "127.0.0.1", port: server.port, path: "/api/store/apps/oauth-flow/events", headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie() } }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => events.push(chunk));
    });
    req.end();
    await until(() => events.join("").includes(": watching"));
    const role = ofType(await documents("oauth-flow"), "role");
    await call("/api/store/apps/oauth-flow/changes", { method: "POST", body: { put: [{ ...role, name: "Own write" }] } });
    await new Promise((r) => setTimeout(r, 1500));
    expect(events.join("")).not.toContain("event: change");
    const other = await SqliteStore.open(storeDir);
    await other.apply("oauth-flow", { put: [{ ...role, name: "From the CLI" }] }, { source: "cli" }, { pending: true });
    await other.close();
    await until(() => events.join("").includes("event: change"));

    // Written by another program just before one of our own: still reported.
    events.length = 0;
    const again = await SqliteStore.open(storeDir);
    await again.apply("oauth-flow", { put: [{ ...role, name: "Just before" }] }, { source: "cli" });
    await call("/api/store/apps/oauth-flow/changes", { method: "POST", body: { put: [{ ...ofType(await documents("oauth-flow"), "principal"), name: "Own write" }] } });
    await again.close();
    await until(() => events.join("").includes("event: change"));
    req.destroy();
  });

  it("keeps explorer settings in the store", async () => {
    expect((await call("/api/settings/explorer-layout")).status).toBe(404);
    expect((await call("/api/settings/explorer-layout", { method: "PUT", body: { theme: "dark" } })).status).toBe(204);
    expect((await call("/api/settings/explorer-layout")).json()).toEqual({ theme: "dark" });
    const other = await SqliteStore.open(storeDir);
    expect(await other.getSetting("explorer-layout")).toEqual({ theme: "dark" });
    await other.close();
  });

  it("refuses a save that would overwrite a newer version", async () => {
    const other = await SqliteStore.open(storeDir);
    await importFolder(other, join(EXAMPLES, "soap-service"));
    const state = ofType(await documents("soap-service"), "state");
    const theirs = { ...state, description: "Theirs" };
    await other.apply("soap-service", { put: [theirs as WasmsDocument] }, { source: "cli" });
    const save = (base: unknown) => call("/api/store/apps/soap-service/changes", { method: "POST", body: { put: [{ ...state, description: "Mine" }], base } });
    const stale = await save({ [state.id]: state });
    expect(stale.status).toBe(409);
    expect(stale.json().details).toEqual([state.id]);
    expect(ofType(await documents("soap-service"), "state")).toEqual(theirs);
    expect((await save([state])).status).toBe(400);
    expect((await save({ [state.id]: theirs })).status).toBe(200);
    await other.deleteApp("soap-service");
    await other.close();
  });

  it("creates, renames and deletes an application, exporting it to trash first", async () => {
    const app = JSON.parse(await readFile(join(EXAMPLES, "graphql-api", "application.json"), "utf8")) as WasmsDocument;
    const created = await call("/api/store/apps", { method: "POST", body: { name: "Simple SPA", documents: [app], reserved: ["simple-spa-2"] } });
    expect(created.status).toBe(201);
    expect(created.json()).toMatchObject({ slug: "simple-spa-3", name: "Simple SPA", backend: "store" });
    const renamed = (await call("/api/store/apps/simple-spa-3", { method: "PATCH", body: { name: "Renamed" } })).json();
    expect(renamed.name).toBe("Renamed");
    expect((await call("/api/store/apps/simple-spa-3/changesets")).json().map((c: { message: string }) => c.message)).toEqual(["Rename to Renamed", "Create Simple SPA"]);
    const { trash } = (await call("/api/store/apps/simple-spa-3", { method: "DELETE" })).json();
    expect(await readdir(trash)).toContain("application.json");
    expect((await call("/api/store/apps/simple-spa-3")).status).toBe(404);
  });
});

describe("wasms serve --store --app, and with a workspace folder", () => {
  it("serves only the chosen applications, and cannot create or delete", async () => {
    const limited = await startServer({ store: storeDir, apps: ["oauth-flow"], port: 0, token: TOKEN });
    try {
      const { call: c } = await client(limited);
      expect((await c("/api/session")).json().store).toEqual({ location: storeDir, apps: ["oauth-flow"] });
      expect((await c("/api/store/apps")).json().map((a: { slug: string }) => a.slug)).toEqual(["oauth-flow"]);
      expect((await c("/api/store/apps/simple-spa")).status).toBe(404);
      expect((await c("/api/store/apps", { method: "POST", body: { documents: [] } })).status).toBe(409);
      expect((await c("/api/store/apps/oauth-flow", { method: "DELETE" })).status).toBe(409);
    } finally {
      await limited.close();
    }
    await expect(startServer({ store: storeDir, apps: ["missing"], port: 0 })).rejects.toThrow("no application missing");
  });

  it("serves folders and a store side by side, with settings in the folder", async () => {
    const ws = join(root, "ws");
    await cp(join(EXAMPLES, "graphql-api"), join(ws, "graphql-api"), { recursive: true });
    const both = await startServer({ root: ws, store: storeDir, port: 0, token: TOKEN });
    try {
      const { call: c } = await client(both);
      expect((await c("/api/session")).json()).toMatchObject({ root: ws, store: { location: storeDir } });
      expect((await c("/api/apps")).json().map((a: { slug: string }) => a.slug)).toEqual(["graphql-api"]);
      expect((await c("/api/store/apps")).json().map((a: { slug: string }) => a.slug)).toEqual(["oauth-flow", "simple-spa"]);
      await c("/api/settings/both", { method: "PUT", body: { x: 1 } });
      expect(JSON.parse(await readFile(join(ws, ".wasms", "settings", "both.json"), "utf8"))).toEqual({ x: 1 });
    } finally {
      await both.close();
    }
  });

  it("refuses --app without a store, and a folder that holds no store", async () => {
    expect(await serveCommand(["ws", "--app", "x"])).toBe(2);
    expect(await serveCommand(["--store", join(root, "nowhere")])).toBe(2);
  });
});
