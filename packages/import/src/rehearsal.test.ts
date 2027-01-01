// What a recording of a whole application showed that the importer got wrong: guesses, short ids,
// the order of the files, a slash at the end, and WebSockets.
import { describe, expect, it } from "vitest";
import { Graph, lintGraph, validateDocument, type HarEntry, type Interaction, type State, type WasmsDocument, type WebsocketRepresentation } from "@wasms/core";
import { planDecisions, planImport, type Decision, type ImportPlan, type PlanOptions } from "./index.js";

const HOST = "https://app.test";
let clock = 0;
type Sent = { method?: string; body?: unknown; type?: string };
const call = (path: string, status: number, answer?: unknown, { method = "GET", body, type = "application/json" }: Sent = {}): HarEntry => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 31, 12, 0, clock++)).toISOString(),
  request: { method, url: HOST + path, headers: body === undefined ? [] : [{ name: "Content-Type", value: "application/json" }], ...(body === undefined ? {} : { postData: { mimeType: "application/json", text: JSON.stringify(body) } }) },
  response: { status, headers: [{ name: "Content-Type", value: type }], content: { mimeType: type, text: typeof answer === "string" ? answer : JSON.stringify(answer ?? {}) } },
});
type Message = { type: "send" | "receive"; data: string; opcode?: number; size?: number };
const send = (data: unknown): Message => ({ type: "send", opcode: 1, data: typeof data === "string" ? data : JSON.stringify(data) });
const got = (data: unknown): Message => ({ ...send(data), type: "receive" });
const socket = (path: string, messages: Message[] | undefined, status = 101): HarEntry => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 31, 12, 0, clock++)).toISOString(),
  request: { method: "GET", url: HOST.replace("http", "ws") + path, headers: [{ name: "upgrade", value: "websocket" }] },
  response: { status, headers: [{ name: "upgrade", value: "websocket" }], content: { size: 0, mimeType: "x-unknown" } },
  _resourceType: "websocket",
  ...(messages ? { _webSocketMessages: messages.map((m, n) => ({ ...m, time: 1_800_000_000 + clock + n })) } : {}),
});

type Capture = [state: string, entries: HarEntry[]];
async function run(captures: Capture[], docs: WasmsDocument[] = [], options: Partial<PlanOptions> = {}): Promise<{ plan: ImportPlan; docs: WasmsDocument[] }> {
  const plan = await planImport(docs, captures.flatMap(([, e]) => e), { format: "har", states: captures.flatMap(([s, e]) => e.map(() => s)), ...options });
  const all = new Map(docs.map((d) => [d.id, d]));
  for (const d of plan.documents) all.set(d.id, d);
  for (const id of plan.deleted) all.delete(id);
  const after = [...all.values()];
  for (const d of after) expect(validateDocument(d).errors ?? []).toEqual([]);
  expect(lintGraph(new Graph(after)).filter((f) => f.severity === "error")).toEqual([]);
  expect(plan.report.mapping.problems.filter((p) => p.level === "error")).toEqual([]);
  // Whatever is referred to is stored.
  const stored = new Set(plan.exchanges.map((e) => e.hash));
  if (!docs.length) for (const h of JSON.stringify(plan.documents, (k, v: unknown) => (k === "sessionHashes" ? undefined : v)).match(/sha256:[0-9a-f]{64}/g) ?? []) expect(stored).toContain(h);
  return { plan, docs: after };
}
const interactions = (docs: WasmsDocument[]) => docs.filter((d) => d.id.startsWith("int_")) as Interaction[];
const names = (docs: WasmsDocument[]) => interactions(docs).map((i) => i.name).sort();
const named = (docs: WasmsDocument[], name: string) => interactions(docs).find((i) => i.name === name)!;
const seen = (docs: WasmsDocument[], name: string) => (named(docs, name).observations ?? []).map((o) => `${(docs.find((d) => d.id === o.stateRef) as State).name} ${o.disposition}${o.inputs?.length ? ` ${JSON.stringify(o.inputs.map((i) => i.literal))}` : ""}`);

describe("requests that found nothing", () => {
  it("make no Interaction, Interface or Target Scope, and leave no trace in what stays", async () => {
    const { plan, docs } = await run([["ada", [call("/api/nothing", 404), call("/openapi.json", 404), call("/v2/guess", 410), call("/api/items", 200, [])]]]);
    expect(names(docs)).toEqual(["GET /api/items"]);
    expect(docs.filter((d) => d.id.startsWith("ifc_")).length).toBe(1);
    expect(docs.filter((d) => d.id.startsWith("tgt_")).length).toBe(1);
    expect(plan.exchanges).toHaveLength(1);
    expect(plan.report).toMatchObject({ exchanges: 1, created: { interaction: 1 }, observations: { created: 1 }, mapping: { exchanges: 1, passed: 1 } });
    expect(plan.report.notes.join()).toContain("Left out 3 addresses that answered only 404 or 410: GET /api/nothing, GET /openapi.json, GET /v2/guess");
  });

  it("stay when somebody else finds something, when the model knows the path, and when asked", async () => {
    const both = await run([["ada", [call("/api/reports", 404)]], ["root", [call("/api/reports", 200, [])]]]);
    expect(seen(both.docs, "GET /api/reports")).toEqual(["ada not-found", "root allowed"]);
    const known = await run([["root", [call("/api/reports", 200, [])]]]);
    expect(seen((await run([["ada", [call("/api/reports", 404)]]], known.docs)).docs, "GET /api/reports")).toEqual(["root allowed", "ada not-found"]);
    expect(names((await run([["ada", [call("/api/reports", 404)]]], [], { keepNotFound: true })).docs)).toEqual(["GET /api/reports"]);
  });

  it("stay when the answer may be about the id, and not when the State reads that thing elsewhere", async () => {
    const alone = await run([["bob", [call("/api/orders/42", 404), call("/api/orders/42/invoice", 404)]]]);
    expect(names(alone.docs)).toEqual(["GET /api/orders/{orderId}", "GET /api/orders/{orderId}/invoice"]);
    const read = await run([["bob", [call("/api/orders/42", 200, {}), call("/api/orders/42/invoice", 404)]]]);
    expect(names(read.docs)).toEqual(["GET /api/orders/{orderId}"]);
    // Another State reads it. That says nothing about what Bob may see.
    const other = await run([["amy", [call("/api/orders/42", 200, {})]], ["bob", [call("/api/orders/42/invoice", 404)]]]);
    expect(names(other.docs)).toEqual(["GET /api/orders/{orderId}", "GET /api/orders/{orderId}/invoice"]);
  });
});

describe("somebody who found nothing", () => {
  const signedIn = (sid: string, e: HarEntry): HarEntry => ({ ...e, request: { ...e.request, headers: [...e.request.headers, { name: "Cookie", value: `sid=${sid.repeat(20)}` }] } });
  it("is no State, because the request would be stored without an Interaction", async () => {
    const { plan, docs } = await run([["ada", [call("/api/items", 200, [])]], ["bob", [call("/api/nothing", 404)]]]);
    expect(docs.filter((d) => d.id.startsWith("st_")).map((d) => (d as State).name)).toEqual(["ada"]);
    expect(plan.exchanges).toHaveLength(1);
    expect([...plan.placed.keys()]).toEqual(plan.exchanges.map((e) => e.hash));
  });

  it("is one when something else was found, and planning again brings no guess back", async () => {
    const login = call("/api/login", 200, {}, { method: "POST" });
    login.response!.headers.push({ name: "Set-Cookie", value: `sid=${"b".repeat(20)}; HttpOnly` });
    const { plan, docs } = await run([["ada", [call("/api/items", 200, [])]], ["bob", [login, signedIn("b", call("/api/nothing", 404)), signedIn("b", call("/api/items", 200, []))]]]);
    expect(names(docs)).toEqual(["GET /api/items", "POST /api/login"]);
    const all = [...plan.exchanges, ...(await run([["bob", [signedIn("b", call("/api/nothing", 404))]]], [], { keepNotFound: true })).plan.exchanges];
    const again = await planDecisions(docs, all, []);
    expect([again.documents, again.deleted, again.report.mapping.problems]).toEqual([[], [], []]);
  });
});

describe("ids that look like words", () => {
  const tenant = (t: string) => [call(`/api/t/${t}`, 200, { data: { id: t, name: "X" } }), call(`/api/t/${t}/members`, 200, { data: [{ id: "u_marco" }] })];

  it("are known by the answers: a thing at its own path, and a word after a plural", async () => {
    const { plan, docs } = await run([["olivia", [...tenant("acme"), call("/api/t/acme/members/u_marco", 200, { data: { role: "x" } }), call("/api/t/acme/members/settings", 200, {})]], ["greta", tenant("globex")]]);
    expect(names(docs)).toEqual(["GET /api/t/{tId}", "GET /api/t/{tId}/members", "GET /api/t/{tId}/members/settings", "GET /api/t/{tId}/members/{memberId}"]);
    expect(seen(docs, "GET /api/t/{tId}/members")).toEqual(['olivia allowed ["acme"]', 'greta allowed ["globex"]']);
    expect(plan.report.notes.join()).toContain("read acme, globex as values");
  });

  it("are no ids because an answer names something alike elsewhere", async () => {
    const { docs } = await run([["olivia", [call("/api/tabs", 200, [{ id: "billing" }, { id: "me" }]), call("/api/account/billing", 200, {}), call("/api/users/me", 200, { id: "me" })]]]);
    expect(names(docs)).toEqual(["GET /api/account/billing", "GET /api/tabs", "GET /api/users/me"]);
  });

  it("count for a path only on the Target Scope that answered", async () => {
    const other = call("/api/t/acme", 200, { ok: true });
    other.request.url = "https://other.test/api/t/acme";
    const { docs } = await run([["ada", [call("/api/t/acme", 200, { id: "acme" }), other]]]);
    expect(names(docs)).toEqual(["GET /api/t/acme", "GET /api/t/{tId}"]);
  });

  it("change Interactions of an earlier import", async () => {
    const first = await run([["olivia", [call("/api/t/acme/tasks", 200, [])]]]);
    expect(names(first.docs)).toEqual(["GET /api/t/acme/tasks"]);
    const next = await run([["greta", tenant("acme")]], first.docs);
    expect(names(next.docs)).toEqual(["GET /api/t/{tId}", "GET /api/t/{tId}/members", "GET /api/t/{tId}/tasks"]);
    expect(named(next.docs, "GET /api/t/{tId}/tasks").id).toBe(interactions(first.docs)[0]!.id);
  });
});

describe("the order of the files", () => {
  const post = (body: unknown) => call("/api/projects", 201, {}, { method: "POST", body });
  const sam = () => post({ data: { name: "A" } });
  const olivia = () => post({ data: { name: "B", status: "open" }, notify: true });

  it("does not matter for Shapes", async () => {
    const pairs: Capture[][] = [[["sam", [sam()]], ["olivia", [olivia()]]], [["olivia", [olivia()]], ["sam", [sam()]]]];
    for (const order of pairs) {
      const { docs } = await run([order[1]!], (await run([order[0]!])).docs);
      const { parameters } = named(docs, "POST /api/projects").representation as { parameters: Array<{ name: string; shape: { properties?: Array<{ key: string; presence?: string }> } }> };
      expect(parameters.find((p) => p.name === "data")!.shape.properties!.map((p) => [p.key, p.presence])).toEqual(expect.arrayContaining([["status", "optional"]]));
    }
  });

  it("does not matter when the same file is imported twice", async () => {
    const ada: Capture = ["ada", [call("/api/notes", 400, {}, { method: "POST", body: {} }), call("/api/notes", 200, {}, { method: "POST", body: { text: "a" } }), call("/api/notes", 200, {}, { method: "POST", body: { text: "b", pinned: true } }), call("/api/notes", 400, {}, { method: "POST", body: { pinned: 3 } })]];
    const { docs } = await run([ada]);
    expect((named(docs, "POST /api/notes").representation as { parameters: Array<{ name: string; presence?: string }> }).parameters.map((p) => `${p.name} ${p.presence ?? ""}`)).toEqual(["text ", "pinned optional"]);
    expect((await run([ada], docs)).plan.documents).toEqual([]);
  });

  it("does not matter for GraphQL either", async () => {
    const query = (variables: object) => call("/graphql", 200, { data: { order: { id: "1" } } }, { method: "POST", body: { operationName: "GetOrder", query: "query GetOrder($id: ID, $note: String) { order(id: $id, note: $note) { id } }", variables } });
    const ada: Capture = ["ada", [query({ id: "a", note: null })]];
    const bob: Capture = ["bob", [query({ id: "b" })]];
    const shapes = async (one: Capture, two: Capture) => JSON.stringify((named((await run([two], (await run([one])).docs)).docs, "query GetOrder").representation as { variables: unknown[] }).variables);
    expect(JSON.parse(await shapes(ada, bob)).map((v: { name: string; presence?: string }) => v.name).sort()).toEqual(["id", "note"]);
    expect(JSON.parse(await shapes(ada, bob)).find((v: { name: string }) => v.name === "note").presence).toBe("optional");
  });

  it("leaves the Shapes alone that somebody has verified", async () => {
    const { docs } = await run([["sam", [sam()]]]);
    const mine = named(docs, "POST /api/projects");
    mine.provenance = { ...mine.provenance!, verified: true };
    const before = structuredClone(mine.representation);
    const plan = await planImport(docs, [post({ data: { name: "B", status: "open" } })], { format: "har", states: ["olivia"] });
    expect((plan.documents.find((d) => d.id === mine.id) as Interaction).representation).toEqual(before);
    expect(plan.report.mapping.problems.map((p) => p.message).join()).toContain("data/status, which its Shape does not name");
  });

  it("does not count a slash at the end as another path", async () => {
    const first = await run([["ada", [call("/api/debug", 200, {}), call("/api/x", 200, {})]]]);
    const { plan, docs } = await run([["bob", [call("/api/debug/", 200, {})]]], first.docs);
    expect(names(docs)).toEqual(["GET /api/debug", "GET /api/x"]);
    expect(plan.report.mapping).toMatchObject({ exchanges: 1, passed: 1 });
  });
});

describe("WebSocket messages", () => {
  const status = (orderId: string, more = {}) => ({ type: "status", orderId, status: "shipped", ...more });
  const subscribe = (orderId: string) => ({ type: "subscribe", orderId });
  const SEND = "Send subscribe at /ws/orders";

  it("become an Interaction for each kind and direction, with an Observation for each State and result", async () => {
    const { plan, docs } = await run([
      ["amy", [call("/orders", 200, "<p>", { type: "text/html" }), socket("/ws/orders?ticket=s3cr3t", [send(subscribe("ord_1")), got(status("ord_1")), got(status("ord_1", { paid: true }))])]],
      ["bob", [socket("/ws/orders?ticket=t0k3n", [send(subscribe("ord_1")), got({ type: "error", code: "forbidden" })])]],
    ]);
    expect(names(docs)).toEqual(["GET /orders", "Receive error at /ws/orders", "Receive status at /ws/orders", SEND]);
    expect(named(docs, SEND)).toMatchObject({
      protocol: "websocket",
      representation: { path: "/ws/orders", direction: "client-to-server", messageName: "subscribe", contentType: "application/json", discriminator: { bodyPath: "/type", value: "subscribe" }, parameters: [{ name: "orderId", bodyPath: "/orderId" }] },
    });
    expect((named(docs, "Receive status at /ws/orders").representation as WebsocketRepresentation).parameters!.map((p) => [p.name, p.presence])).toEqual([["orderId", undefined], ["status", undefined], ["paid", "optional"]]);
    expect(seen(docs, SEND)).toEqual(['amy allowed ["ord_1"]', 'bob denied ["ord_1"]']);
    expect(seen(docs, "Receive status at /ws/orders")).toEqual(["amy allowed"]);
    // The page and the messages are on one Target Scope, although one address begins with https and the other with wss.
    expect(docs.filter((d) => d.id.startsWith("tgt_"))).toHaveLength(1);
    expect(JSON.stringify(docs)).not.toMatch(/s3cr3t|t0k3n/);
    expect(plan.exchanges.filter((e) => e.entry.request.url.startsWith("wss:") && Array.isArray(e.entry._webSocketMessages))).toHaveLength(2);
    expect(plan.report.mapping).toMatchObject({ exchanges: 1, passed: 1 });
  });

  it("are matched to the model, also to an Interaction that somebody wrote", async () => {
    const entries = () => [socket("/ws/orders", [send(subscribe("ord_1")), got(status("ord_1"))])];
    const first = await run([["amy", entries()]]);
    const mine = named(first.docs, SEND);
    mine.name = "Follow an order";
    (mine.representation as WebsocketRepresentation).messageName = "follow";
    const later = entries();
    const again = await run([["bob", later]], first.docs);
    expect(names(again.docs)).toEqual(["Follow an order", "Receive status at /ws/orders"]);
    expect(seen(again.docs, "Follow an order")).toHaveLength(2);
    const same = await planImport(again.docs, later, { format: "har", states: ["bob"] });
    expect(same.documents).toEqual([]);
  });

  it("without a type are not those whose type is \"message\"", async () => {
    const plain: Capture = ["amy", [socket("/chat", [send({ text: "hi" })])]];
    const typed: Capture = ["amy", [socket("/chat", [send({ type: "message", text: "hi" })])]];
    for (const [one, two] of [[plain, typed], [typed, plain]] as const) expect(interactions((await run([two], (await run([one])).docs)).docs)).toHaveLength(2);
  });

  it("keep the names of parameters apart, and record the sign-in of a later State", async () => {
    const cookie = { name: "cookie", value: `sid=${"c".repeat(20)}` };
    const login = call("/api/login", 200, {}, { method: "POST" });
    login.response!.headers.push({ name: "Set-Cookie", value: `${cookie.value}; HttpOnly` });
    const open = (body: object, headers = [] as Array<typeof cookie>) => { const e = socket("/rooms/42", [send({ type: "say", ...body }), got({ type: "said" })]); e.request.headers.push(...headers); return e; };
    const { docs } = await run([["amy", [open({ text: "a" })]], ["bob", [login, open({ text: "b", roomId: 7 }, [cookie])]]]);
    const say = named(docs, "Send say at /rooms/{roomId}");
    expect((say.representation as WebsocketRepresentation).parameters!.map((p) => p.name)).toEqual(["roomId", "text", "roomIdInMessage"]);
    const iface = docs.find((d) => d.id === say.interfaceRef) as { authSchemeRefs?: string[] };
    expect(iface.authSchemeRefs).toHaveLength(1);
  });

  describe("when the exchanges are planned again", () => {
    const sid = (c: string) => ({ name: "cookie", value: `sid=${c.repeat(20)}` });
    const capture = async () => {
      const login = call("/api/login", 200, {}, { method: "POST" });
      login.response!.headers.push({ name: "Set-Cookie", value: `${sid("a").value}; HttpOnly` });
      const list = call("/api/orders", 200, []);
      const live = socket("/ws/orders", [send(subscribe("ord_1")), got(status("ord_1")), send(subscribe("ord_2")), got({ type: "error", error: "forbidden" })]);
      for (const e of [list, live]) e.request.headers.push(sid("a"));
      const plan = await planImport([], [login, list, live], { format: "har" });
      return { docs: plan.documents, stored: plan.exchanges };
    };
    const decide = async (docs: WasmsDocument[], stored: ImportPlan["exchanges"], ...decisions: Decision[]) => {
      const plan = await planDecisions(docs, stored, decisions);
      const changed = new Set([...plan.documents.map((d) => d.id), ...plan.deleted]);
      const after = [...docs.filter((d) => !changed.has(d.id)), ...plan.documents];
      for (const d of after) expect(validateDocument(d).errors ?? []).toEqual([]);
      expect(lintGraph(new Graph(after)).filter((f) => f.severity === "error")).toEqual([]);
      const again = await planDecisions(after, stored, []);
      expect([again.documents, again.deleted]).toEqual([[], []]);
      return after;
    };
    it("stay as they are, also when somebody corrected a result", async () => {
      const { docs, stored } = await capture();
      expect(seen(docs, SEND)).toHaveLength(2);
      expect(await decide(docs, stored)).toEqual(docs);
      named(docs, SEND).observations!.find((o) => o.disposition === "denied")!.disposition = "invalid";
      expect(await decide(docs, stored)).toEqual(docs);
    });
    it("go to the State that a session turns out to belong to", async () => {
      const { docs, stored } = await capture();
      const before = named(docs, SEND).observations!.map((o) => o.id);
      const session = (await import("./plan.js")).sessionLabel(await (await import("@wasms/core")).hashText("a".repeat(20)));
      const after = await decide(docs, stored, { kind: "session", session, state: "Amy" });
      expect(seen(after, SEND).map((s) => s.split(" ").slice(0, 2).join(" "))).toEqual(["Amy allowed", "Amy denied"]);
      expect(named(after, SEND).observations!.map((o) => o.id)).toEqual(before);
      expect(named(after, SEND).observations!.map((o) => o.name)).toEqual(["Amy, answered", "Amy, denied"]);
    });
    it("go when they are decided to be skipped, and take no template", async () => {
      const { docs, stored } = await capture();
      const after = await decide(docs, stored, { kind: "skip", path: "/ws/*", reason: "not ours" });
      expect(names(after)).toEqual(["GET /api/orders", "POST /api/login"]);
      await expect(planDecisions(docs, stored, [{ kind: "template", path: "/ws/{room}" }])).rejects.toThrow("no stored exchange");
    });
  });

  it("do not claim what was not seen", async () => {
    const many = Array.from({ length: 50 }, (_, n) => got({ type: `user-${n}`, n }));
    const { docs } = await run([["amy", [
      socket("/live", [send({ action: "move", token: "abc", x: 1 }), send("hello"), { type: "send", opcode: 2, data: "AQID" }, { type: "send", opcode: 9, data: "" }, { type: "receive", opcode: 1, data: '{"type":"big","da', size: 90_000 }]),
      socket("/feed", many),
    ]]]);
    expect(names(docs)).toEqual(["Receive message at /feed", "Send binary at /live", "Send move at /live", "Send text at /live"]);
    // Nothing came back, so whether the server accepted it is not known. A token stays out of the Inputs.
    expect(seen(docs, "Send move at /live")).toEqual(["amy other [1]"]);
  });

  it("are missing from some captures, which the report says", async () => {
    const { plan, docs } = await run([["amy", [call("/x", 200, {}), socket("/ws/a", undefined), socket("/ws/b", [], 403)]]]);
    expect(names(docs)).toEqual(["GET /x"]);
    expect(plan.report.skipped.other).toBe(2);
    expect(plan.report.notes.join()).toContain("Skipped the WebSocket at /ws/a, /ws/b");
  });

  it("are kept as evidence up to 256 KB", async () => {
    const { plan } = await run([["amy", [socket("/live", Array.from({ length: 10 }, () => got({ type: "tick", text: "x".repeat(50_000) })))]]]);
    expect(plan.exchanges[0]!.entry).toMatchObject({ _webSocketMessagesOmitted: 5 });
  });
});
