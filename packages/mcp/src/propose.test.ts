import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Graph, lintGraph, type Interaction, type WasmsDocument } from "@wasms/core";
import { SqliteStore, importFolder, type Store } from "@wasms/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { combineSources, createServer, folderSource, storeSource, type ModelSource } from "./index.js";
import { CREATABLE, type ChangeRequest } from "./propose.js";
import { TEMPLATES } from "./templates.js";

const example = (name: string) => fileURLToPath(new URL(`../../../examples/${name}`, import.meta.url));
const LOGIN = "int_01M8QEDC0S000000000000000S";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";
const CUSTOMER_A = "st_01M8QEDC0C000000000000000C";
const APP = "app_01M8QEDC0000000000000000A0";

let dir: string;
let store: Store;
const closers: Array<() => Promise<void>> = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-propose-"));
  store = await SqliteStore.open(join(dir, "store"));
  await importFolder(store, example("simple-spa"));
});
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

async function connect(source: ModelSource = storeSource(store, [], { write: true })) {
  const handler = createMcpHandler(() => createServer(source));
  const client = new Client({ name: "test-client", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
  closers.push(async () => {
    await client.close();
    await handler.close();
  });
  const propose = async (changes: ChangeRequest[], more: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name: "propose_changes", arguments: { message: "Test", changes, ...more } });
    return { text: (r.content as Array<{ text: string }>)[0]!.text, error: r.isError === true };
  };
  return { client, propose };
}
const doc = async <T = WasmsDocument & { name: string; description?: string }>(id: string, app = "simple-spa") => (await store.getDocument(app, id))!.document as unknown as T;
const latest = async (app = "simple-spa") => (await store.listChangesets(app, { limit: 1 }))[0]!;
/** Marks an Interaction and its Observations as unverified findings of a tool, so that nobody has to be asked. */
const unverify = async (id: string) => {
  const d = structuredClone(await doc<Interaction>(id));
  const provenance = { origin: "observed" as const, verified: false, confidence: 0.5, source: "wasms import har" };
  await store.apply("simple-spa", { put: [{ ...d, provenance, observations: d.observations!.map((o) => ({ ...o, provenance })) } as unknown as WasmsDocument] }, { source: "import" });
};

describe("propose_changes", () => {
  it("writes the templates that describe_type shows, one of every type and protocol, without a lint error", async () => {
    expect(Object.keys(TEMPLATES)).toEqual(expect.arrayContaining([...CREATABLE, "document", "graphql", "soap", "websocket"]));
    await store.createApp("empty", { documents: [{ $schema: "https://wasms.dev/schemas/0.6/core/application.json", id: APP, name: "Empty", provenance: { origin: "manual", verified: false, confidence: 1 } } as WasmsDocument] }, { source: "manual" });
    const { propose } = await connect();
    const extra = [
      ["site", "document"],
      ["graphql-api", "graphql"],
      ["soap-api", "soap"],
      ["socket", "websocket"],
    ].map(([id, protocol]): ChangeRequest => ({ action: "create", type: "interface", id: `new:${id}`, document: { name: id, targetScopeRef: "new:host", protocol } }));
    // In any order: the last one creates what the first refers to.
    const r = await propose([...Object.values(TEMPLATES), ...extra].reverse(), { app: "empty" });
    expect(r.text).toMatch(/^Applied as chg_/);
    const graph = new Graph((await store.listDocuments("empty")).map((d) => d.document));
    expect(lintGraph(graph, { level: "error" })).toEqual([]);
    expect(graph.observations.size).toBe(1);
    for (const d of graph.all()) if (d.id !== APP) expect((d as { provenance: unknown }).provenance).toEqual({ origin: "inferred", verified: false, confidence: 0.5, source: "llm" });
    expect(await latest("empty")).toMatchObject({ source: "llm", tool: "wasms mcp", message: "Test", status: "applied" });
  });

  it("writes an Interface and Interactions of a custom protocol, and reports a signature that names no member", async () => {
    const { propose } = await connect();
    const iface: ChangeRequest = { action: "create", type: "interface", id: "new:rpc", document: { name: "Orders RPC", targetScopeRef: "tgt_01M8QEDC010000000000000001", protocol: "x-grpc" } };
    const call = (method: string, signature: string[]): ChangeRequest => ({ action: "create", type: "interaction", document: { interfaceRef: "new:rpc", name: method, protocol: "x-grpc", safety: "safe", representation: { service: "shop.Orders", method, signature } } });
    const bad = await propose([iface, call("Get", ["service", "rpc"])]);
    expect(bad.text).toContain("WASMS-L021");
    const r = await propose([iface, call("Get", ["service", "method"]), call("List", ["service", "method"])]);
    expect(r.text).toMatch(/^Applied as chg_/);
  });

  it("adds an Observation to a verified Interaction at once, and leaves the rest of it alone", async () => {
    const { propose } = await connect();
    const before = await doc<Interaction>(GET_ORDER);
    const r = await propose([{ action: "create", type: "observation", in: "Get order", document: { name: "Deleted order", stateRef: CUSTOMER_A, disposition: "not-found", response: { status: 404 } } }]);
    expect(r.text).toMatch(/^Applied as chg_.*\nadd observation obs_\w{26} Deleted order/s);
    const after = await doc<Interaction>(GET_ORDER);
    expect(after.observations!.slice(0, -1)).toEqual(before.observations);
    expect({ ...after, observations: 0 }).toEqual({ ...before, observations: 0 });
    expect(after.observations!.at(-1)).toMatchObject({ name: "Deleted order", provenance: { origin: "inferred", verified: false } });
  });

  it("adds the first Observation to a verified Interaction at once", async () => {
    const { observations: _observations, ...bare } = await doc<Interaction>(GET_ORDER);
    await store.apply("simple-spa", { put: [bare as unknown as WasmsDocument] }, { source: "cli" });
    const { propose } = await connect();
    const r = await propose([{ action: "create", type: "observation", in: GET_ORDER, document: { stateRef: CUSTOMER_A, disposition: "allowed", response: { status: 200 } } }]);
    expect(r.text).toMatch(/^Applied/);
    expect((await doc<Interaction>(GET_ORDER)).provenance.verified).toBe(true);
  });

  it("holds a change to a verified fact, and accepting it keeps the Observations verified", async () => {
    const { propose } = await connect();
    const before = await doc<Interaction>(LOGIN);
    const r = await propose([{ action: "edit", id: LOGIN, set: [{ path: "/description", value: "Signs a customer in." }] }]);
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/^Waiting for review as chg_/);
    expect(r.text).toContain(`Log in (${LOGIN}) is verified`);
    expect(await doc(LOGIN)).toEqual(before);
    const waiting = await latest();
    expect(waiting.status).toBe("pending");
    await store.acceptChangeset(waiting.id);
    const after = await doc<Interaction>(LOGIN);
    expect(after).toMatchObject({ description: "Signs a customer in.", provenance: { verified: false } });
    const verified = (i: Interaction) => i.observations!.map((o) => o.provenance?.verified ?? i.provenance.verified);
    expect(verified(after)).toEqual(verified(before));
  });

  it("refuses to mix changes that wait with others, and says how to send them", async () => {
    const { propose } = await connect();
    const changes: ChangeRequest[] = [
      { action: "edit", id: LOGIN, set: [{ path: "/description", value: "x" }] },
      { action: "create", type: "role", document: { name: "Auditor" } },
    ];
    const count = (await store.listChangesets("simple-spa")).length;
    const r = await propose(changes);
    expect(r).toMatchObject({ error: true });
    expect(r.text).toMatch(/Nothing was written.*is verified\nSend the other changes on their own \(Auditor\).*review: true/s);
    expect(await store.listChangesets("simple-spa")).toHaveLength(count);
    expect((await propose(changes, { review: true })).text).toMatch(/^Waiting for review/);
  });

  it("holds what a person edited in the explorer", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    const edit = (value: string) => propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/description", value }] }]);
    expect((await edit("By the model")).text).toMatch(/^Applied/);
    await store.apply("simple-spa", { put: [{ ...(await doc(GET_ORDER)), description: "By hand" } as WasmsDocument] }, { source: "explorer" });
    const r = await edit("By the model again");
    expect(r.text).toMatch(/^Waiting for review/);
    expect(r.text).toContain("was edited by a person");
    expect((await doc(GET_ORDER)).description).toBe("By hand");
  });

  it("holds another method or path under a verified Observation, and says which one", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    const method = (value: string) => propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/representation/method", value }] }]);
    expect((await method("PUT")).text).toMatch(/^Applied/);
    const d = await doc<Interaction>(GET_ORDER);
    const first = d.observations![0]!;
    await store.apply("simple-spa", { put: [{ ...d, observations: d.observations!.map((o) => (o === first ? { ...o, provenance: { ...o.provenance!, verified: true } } : o)) } as unknown as WasmsDocument] }, { source: "explorer" });
    const r = await method("DELETE");
    expect(r.text).toMatch(/^Waiting for review/);
    expect(r.text).toMatch(new RegExp(`${first.id}.* is verified`));
    expect((await doc<{ representation: { method: string } }>(GET_ORDER)).representation.method).toBe("PUT");
  });

  it("edits by path: sets, adds to and removes from lists, and reaches an Observation by its own id", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    const [first, second] = (await doc<Interaction>(GET_ORDER)).observations!;
    const r = await propose([
      { action: "edit", id: GET_ORDER, set: [{ path: "/tags", value: ["a", "b", "c", "d"] }, { path: "/extensions/x-note/by", value: "llm" }] },
      { action: "edit", id: GET_ORDER, set: [{ path: "/tags/-", value: "e" }], remove: ["/tags/0", "/tags/2"] },
      { action: "edit", id: first!.id, set: [{ path: "/description", value: "Seen once." }] },
      { action: "delete", id: second!.id },
    ]);
    expect(r.text).toMatch(/^Applied/);
    const after = await doc<Interaction & { tags: string[] }>(GET_ORDER);
    expect(after.tags).toEqual(["b", "d", "e"]);
    expect(after.extensions).toEqual({ "x-note": { by: "llm" } });
    expect(after.observations![0]!.description).toBe("Seen once.");
    expect(after.observations!.some((o) => o.id === second!.id)).toBe(false);
  });

  it("gives a rule of intended access that it adds provenance of its own, and a person's rule waits (ADR 0034, amendment)", async () => {
    const PROFILE = "int_01M8QEDC0T000000000000000T";
    await unverify(PROFILE);
    const mine = { who: { authenticated: true }, access: "allowed", provenance: { origin: "manual", verified: false, confidence: 1, source: "wasms-explorer" } };
    await store.apply("simple-spa", { put: [{ ...(await doc(PROFILE)), intendedAccess: [mine] } as unknown as WasmsDocument] }, { source: "import" });
    const { propose } = await connect();
    const llm = { origin: "inferred", verified: false, confidence: 0.5, source: "llm" };
    const documented = { origin: "documented", verified: false, confidence: 0.8, source: "docs/api.md" };
    // Added beside it: applied, and marked as the model's unless it says where it is from.
    const r = await propose([{ action: "edit", id: PROFILE, set: [{ path: "/intendedAccess/-", value: { who: { anyone: true }, access: "denied" } }, { path: "/intendedAccess/-", value: { who: { roleRef: "rol_01M8QEDC070000000000000007" }, access: "allowed", basis: "stated", provenance: documented } }] }]);
    expect(r.text).toMatch(/^Applied/);
    expect((await doc<Interaction>(PROFILE)).intendedAccess).toEqual([mine, { who: { anyone: true }, access: "denied", provenance: llm }, { who: { roleRef: "rol_01M8QEDC070000000000000007" }, access: "allowed", basis: "stated", provenance: documented }]);
    expect(lintGraph(new Graph((await store.listDocuments("simple-spa")).map((d) => d.document))).filter((f) => f.rule === "WASMS-L103" && f.id === PROFILE).map((f) => f.path)).toEqual(["/intendedAccess/1/provenance"]);
    // Its own rule changes at once. The person's rule does not.
    expect((await propose([{ action: "edit", id: PROFILE, set: [{ path: "/intendedAccess/1/access", value: "allowed" }] }])).text).toMatch(/^Applied/);
    expect((await doc<Interaction>(PROFILE)).intendedAccess![1]).toEqual({ who: { anyone: true }, access: "allowed", provenance: llm });
    const held = await propose([{ action: "edit", id: PROFILE, remove: ["/intendedAccess/0"] }]);
    expect(held.text).toMatch(/wait/i);
    expect((await doc<Interaction>(PROFILE)).intendedAccess).toHaveLength(3);
    expect((await latest()).status).toBe("pending");
  });

  it("takes the README's example, whose edit has to wait", async () => {
    const { propose } = await connect();
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const { message, changes } = JSON.parse(/```json\n(\{[\s\S]*?)```/.exec(readme)![1]!) as { message: string; changes: ChangeRequest[] };
    expect((await propose(changes, { message })).text).toMatch(/Get order .* is verified\nSend the other changes on their own/);
    expect((await propose(changes.slice(0, 2), { message })).text).toMatch(/^Applied/);
    expect((await propose(changes.slice(2), { message })).text).toMatch(/^Waiting for review/);
    await store.acceptChangeset((await latest()).id);
    expect(((await doc(GET_ORDER)) as { tags?: string[] }).tags?.at(-1)).toBe("orders");
  });

  it("explains what is wrong and writes nothing", async () => {
    const { propose } = await connect();
    const count = (await store.listChangesets("simple-spa")).length;
    const cases: Array<[ChangeRequest[], RegExp]> = [
      [[{ action: "create", type: "finding", document: { name: "No target", kind: "vulnerability", status: "open", severity: "low" } }], /change 1, No target .*missing required property 'targetRefs'/],
      [[{ action: "delete", id: CUSTOMER_A }], /would break the model.*WASMS-L002/s],
      [[{ action: "create", type: "interaction", document: { interfaceRef: "new:nope", name: "X", protocol: "rest", representation: { method: "GET", path: "/x" } } }], /Change 1: new:nope is not created by this call/],
      [[{ action: "create", type: "role", id: "rol_01M8QEDC0000000000000000A0", document: { name: "X" } }], /id is made by the server/],
      [[{ action: "create", type: "observation", document: { stateRef: CUSTOMER_A } }], /needs in: the Interaction/],
      [[{ action: "edit", id: GET_ORDER, set: [{ path: "/id", value: "x" }] }], /\/id cannot be changed/],
      [[{ action: "edit", id: GET_ORDER, set: [{ path: "description", value: "x" }] }], /is not a JSON Pointer/],
      [[{ action: "edit", id: GET_ORDER, set: [{ path: "/observations/99/name", value: "x" }] }], /\/observations\/99 does not exist: the list has/],
      [[{ action: "edit", id: GET_ORDER, remove: ["/nothing"] }], /\/nothing does not exist/],
      [[{ action: "edit", id: GET_ORDER }], /needs set or remove/],
      [[{ action: "create", type: "role", document: { name: "X", provenance: { verified: true } } }], /creates it as verified/],
      [[{ action: "create", type: "role", document: { name: "X", provenance: { origin: "manual" } } }], /as entered by a person; set provenance.origin to observed/],
      // Two changes to one object, sent out of order, and a parameter with neither shape nor shapeRef: one line.
      [
        [
          { action: "create", type: "observation", in: GET_ORDER, document: { stateRef: CUSTOMER_A, disposition: "allowed" } },
          { action: "edit", id: GET_ORDER, set: [{ path: "/representation/parameters/0", value: { name: "orderId", in: "path", presence: "required" } }] },
          { action: "edit", id: GET_ORDER, set: [{ path: "/description", value: "x" }] },
        ],
        /change 1, 2, 3, Get order \/representation\/parameters\/0: needs one of 'shapeRef', 'shape'$/,
      ],
      // The same method and path on one Interface.
      [[{ action: "create", type: "interaction", document: { interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Again", protocol: "rest", representation: { method: "GET", path: "/orders/{id}", parameters: [{ name: "id", in: "path", presence: "required", shapeRef: "shp_01M8QEDC0N000000000000000N" }] } } }], /WASMS-L005/],
    ];
    for (const [changes, message] of cases) {
      const r = await propose(changes);
      expect(r.error, r.text).toBe(true);
      expect(r.text).toMatch(message);
    }
    expect(await store.listChangesets("simple-spa")).toHaveLength(count);
  });

  it("says that a person verifies, and does not report what it wrote out itself as missing", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    expect((await propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/provenance/verified", value: true }] }])).text).toContain("a person can, in the explorer");
    // Log in's Observations inherit their provenance, which the server writes out because the Interaction loses its flag.
    expect((await propose([{ action: "edit", id: LOGIN, set: [{ path: "/description", value: "x" }] }])).text).not.toContain("WASMS-L206");
    // One that the change adds is still reported.
    expect((await propose([{ action: "create", type: "observation", in: LOGIN, document: { stateRef: CUSTOMER_A, disposition: "allowed", provenance: { origin: "observed" } } }])).text).toContain("WASMS-L206");
  });

  it("cannot reach an object's prototype through a path", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    const r = await propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/__proto__/polluted", value: true }] }]);
    expect(r.text).toContain("cannot be changed");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("a dry run gives the same verdict and writes nothing", async () => {
    const { propose } = await connect();
    const count = (await store.listChangesets("simple-spa")).length;
    expect((await propose([{ action: "create", type: "role", document: { name: "Auditor" } }], { dryRun: true })).text).toBe("Dry run: this would be applied. Nothing was written.\nwould create role Auditor\nStill missing or worth checking:\n- WASMS-L101 new role Auditor/description: role 'Auditor' has no description");
    expect((await propose([{ action: "edit", id: LOGIN, set: [{ path: "/description", value: "x" }] }], { dryRun: true })).text).toMatch(/^Dry run: this would wait for review/);
    expect(await store.listChangesets("simple-spa")).toHaveLength(count);
  });

  it("applies an edit on top of a write that came in between", async () => {
    await unverify(GET_ORDER);
    const source = storeSource(store, [], { write: true });
    let once = true;
    const { propose } = await connect({
      ...source,
      write: async (...args) => {
        if (once) {
          once = false;
          await store.apply("simple-spa", { put: [{ ...(await doc(GET_ORDER)), group: "From an import" } as WasmsDocument] }, { source: "import" });
        }
        return source.write!(...args);
      },
    });
    expect((await propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/description", value: "Mine" }] }])).text).toMatch(/^Applied/);
    expect(await doc(GET_ORDER)).toMatchObject({ group: "From an import", description: "Mine" });
  });

  it("applies an edit again when a fact it keeps stopped being verified in between", async () => {
    // The Observation it leaves alone is verified by itself, on an Interaction that is not.
    const d = structuredClone(await doc<Interaction>(GET_ORDER));
    const own = (verified: boolean) => ({ origin: "observed" as const, verified, confidence: 0.5, source: "wasms import har" });
    const version = (verified: boolean) => ({ ...d, provenance: own(false), observations: d.observations!.map((o) => ({ ...o, provenance: own(verified) })) }) as unknown as WasmsDocument;
    await store.apply("simple-spa", { put: [version(true)] }, { source: "import" });
    const source = storeSource(store, [], { write: true });
    let once = true;
    const { propose } = await connect({
      ...source,
      write: async (...args) => {
        if (once) {
          once = false;
          await store.apply("simple-spa", { put: [version(false)] }, { source: "import" });
        }
        return source.write!(...args);
      },
    });
    expect((await propose([{ action: "edit", id: GET_ORDER, set: [{ path: "/description", value: "Mine" }] }])).text).toMatch(/^Applied/);
    expect((await doc<Interaction>(GET_ORDER)).observations!.every((o) => !o.provenance!.verified)).toBe(true);
  });

  it("removes exactly the items named: a path given twice, and list items among other paths", async () => {
    await unverify(GET_ORDER);
    const { propose } = await connect();
    const tags = { path: "/tags", value: ["a", "b", "c", "d"] };
    const left = async () => (await doc<{ tags: string[] }>(GET_ORDER)).tags;
    await propose([{ action: "edit", id: GET_ORDER, set: [tags] }, { action: "edit", id: GET_ORDER, remove: ["/tags/0", "/tags/0", "/tags/00"] }]);
    expect(await left()).toEqual(["b", "c", "d"]);
    await propose([{ action: "edit", id: GET_ORDER, set: [tags, { path: "/description", value: "x" }] }, { action: "edit", id: GET_ORDER, remove: ["/tags/0", "/description", "/tags/1"] }]);
    expect(await left()).toEqual(["c", "d"]);
  });

  it("does not take members in another order for a change to a verified fact", async () => {
    const { propose } = await connect();
    const first = (await doc<Interaction>(GET_ORDER)).observations![0]!;
    const input = Object.fromEntries(Object.entries(first.inputs![0]!).reverse());
    expect(Object.keys(input).length).toBeGreaterThan(1);
    const r = await propose([{ action: "edit", id: first.id, set: [{ path: "/inputs/0", value: input }] }]);
    expect(r.text).not.toContain("Waiting");
    expect((await doc<Interaction>(GET_ORDER)).observations![0]!.provenance).toEqual(first.provenance);
  });

  it("lists what a change leaves missing, and says when nothing changes", async () => {
    const { propose } = await connect();
    const r = await propose([{ action: "create", type: "interaction", document: { interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Cancel order", protocol: "rest", representation: { method: "POST", path: "/orders/cancel" } } }]);
    expect(r.text).toMatch(/Still missing or worth checking:[\s\S]*WASMS-L101[\s\S]*WASMS-L201/);
    const same = await propose([{ action: "edit", id: LOGIN, set: [{ path: "/name", value: "Log in" }] }]);
    expect(same.text).toContain("already says this");
  });
});

it("says when another change to the same object is already waiting", async () => {
  const { propose } = await connect();
  const edit = (value: string) => propose([{ action: "edit", id: LOGIN, set: [{ path: "/description", value }] }]);
  expect((await edit("One")).text).not.toContain("Also waiting");
  const first = (await latest()).id;
  expect((await edit("Two")).text).toContain(`Also waiting for review, for some of the same objects: ${first}.`);
});

describe("who may write", () => {
  it("offers the tool only for a store that allows it", async () => {
    const names = async (source: ModelSource) => (await (await connect(source)).client.listTools()).tools.map((t) => t.name);
    expect(await names(storeSource(store))).not.toContain("propose_changes");
    expect(await names(folderSource([example("soap-service")]))).not.toContain("propose_changes");
    const mixed = await combineSources([storeSource(store, [], { write: true }), folderSource([example("soap-service")])]);
    expect(await names(mixed)).toContain("propose_changes");
    const { propose, client } = await connect(mixed);
    const change: ChangeRequest[] = [{ action: "create", type: "role", document: { name: "Auditor" } }];
    expect((await propose(change, { app: "soap-service" })).text).toContain("served read-only");
    expect((await propose(change, { app: "simple-spa" })).text).toMatch(/^Applied/);
    expect((await client.listTools()).tools.find((t) => t.name === "propose_changes")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(client.getInstructions()).toContain("propose_changes edits the model");
  });

  it("sends everything to review when told to", async () => {
    const { propose } = await connect(storeSource(store, [], { write: true, reviewAll: true }));
    const change: ChangeRequest[] = [{ action: "create", type: "role", document: { name: "Auditor" } }];
    expect((await propose(change, { dryRun: true })).text).toContain("would wait");
    expect((await propose(change)).text).toMatch(/^Waiting for review/);
    expect((await latest()).status).toBe("pending");
  });
});
