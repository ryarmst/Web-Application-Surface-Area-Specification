import { describe, expect, it } from "vitest";
import { Graph, lintGraph, toExchange, validateDocument, type AuthScheme, type Exchange, type HarEntry, type Interaction, type Observation, type State, type TargetScope, type WasmsDocument } from "@wasms/core";
import { checkMapping } from "@wasms/materialize";
import { planDecisions, planImport, type Decision, type MappingPlan } from "./index.js";

let clock = 0;
type Headers = Record<string, string>;
const list = (h: Headers) => Object.entries(h).map(([name, value]) => ({ name, value }));
function entry(method: string, url: string, body?: unknown, answer: { status?: number; body?: unknown; headers?: Headers } = {}, headers: Headers = {}): HarEntry {
  return {
    startedDateTime: new Date(1.8e12 + clock++ * 1000).toISOString(),
    request: { method, url, headers: list({ ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }), ...(body !== undefined ? { postData: { mimeType: "application/json", text: JSON.stringify(body) } } : {}) },
    response: { status: answer.status ?? 200, headers: list({ "Content-Type": "application/json", ...answer.headers }), content: { mimeType: "application/json", text: JSON.stringify(answer.body ?? { ok: true }) } },
  } as unknown as HarEntry;
}
const S = "https://shop.test";
const as = (id: string) => ({ Cookie: `sid=${id.repeat(20)}` });

interface Model {
  documents: WasmsDocument[];
  exchanges: Exchange[];
  /** Hashes of evidence that is not stored any more. */
  purged?: string[];
}
const merge = (documents: WasmsDocument[], plan: { documents: WasmsDocument[]; deleted: string[] }) => {
  const changed = new Set([...plan.documents.map((d) => d.id), ...plan.deleted]);
  return [...documents.filter((d) => !changed.has(d.id)), ...plan.documents];
};
async function capture(entries: HarEntry[], model: Model = { documents: [], exchanges: [] }): Promise<Model> {
  const plan = await planImport(model.documents, entries, { format: "har", slug: "shop" });
  return { documents: merge(model.documents, plan), exchanges: [...model.exchanges, ...plan.exchanges.filter((e) => !model.exchanges.some((x) => x.hash === e.hash))] };
}
/** Applies decisions, and checks what holds for every one: a valid model, and a second run that changes nothing. */
async function decide(model: Model, ...decisions: Decision[]): Promise<Model & { plan: MappingPlan; graph: Graph }> {
  const plan = await planDecisions(model.documents, model.exchanges, decisions);
  const documents = merge(model.documents, plan);
  for (const d of documents) expect(validateDocument(d).errors, d.id).toEqual([]);
  const graph = new Graph(documents);
  expect(lintGraph(graph, { level: "error", evidence: new Set([...model.exchanges.map((e) => e.hash), ...(model.purged ?? [])]) })).toEqual([]);
  for (const again of [decisions, []]) {
    const second = await planDecisions(documents, model.exchanges, again);
    expect({ documents: second.documents, deleted: second.deleted }).toEqual({ documents: [], deleted: [] });
  }
  return { documents, exchanges: model.exchanges, plan, graph };
}
const interactions = (m: { documents: WasmsDocument[] }) => new Graph(m.documents).interactions;
const names = (m: { documents: WasmsDocument[] }) => interactions(m).map((i) => i.name).sort();
const results = (m: { documents: WasmsDocument[] }) => {
  const g = new Graph(m.documents);
  return interactions(m).flatMap((i) => (i.observations ?? []).map((o) => `${i.name}: ${g.get(o.stateRef)!.name} ${o.response?.status} ${o.disposition} ×${o.evidence!.length}`)).sort();
};
const edited = (m: Model, id: string, change: (d: never) => void): Model => ({ ...m, documents: m.documents.map((d) => { if (d.id !== id) return d; const copy = structuredClone(d); change(copy as never); return copy; }) });
const errors = async (m: Model) => (await checkMapping(new Graph(m.documents), m.exchanges)).problems.filter((p) => p.level === "error").map((p) => p.message);

const books = () => [entry("GET", `${S}/b/dune`), entry("GET", `${S}/b/emma`), entry("GET", `${S}/b/new`), entry("POST", `${S}/b/emma/reviews`, { stars: 4 }), entry("GET", `${S}/about`)];

describe("without decisions", () => {
  it("a rebuild changes nothing, and leaves what somebody corrected", async () => {
    const model = await capture([...books(), entry("GET", `${S}/b/secret`, undefined, { status: 200, body: { error: "not yours" } }), entry("GET", `${S}/b/secret`, undefined, { status: 200, body: { error: "still not yours" } }), entry("GET", `${S}/b/secret`, undefined, { status: 200, body: { error: "no" } })]);
    await decide(model);
    const it = interactions(model).find((i) => i.name === "GET /b/secret")!;
    // Only two of the three exchanges are linked. The third must not come back as a result of its own.
    const corrected = edited(model, it.id, (i: Interaction) => { i.observations![0]!.disposition = "denied"; });
    await decide(corrected);
  });
});

describe("template", () => {
  it("makes a segment a value at the path and below it, keeps one result, and the next capture follows", async () => {
    const model = await decide(await capture(books()), { kind: "template", path: "/b/{slug}", except: ["new"] });
    expect(names(model)).toEqual(["GET /about", "GET /b/new", "GET /b/{slug}", "POST /b/{slug}/reviews"]);
    expect(results(model)).toContain("GET /b/{slug}: Anonymous 200 allowed ×2");
    expect(model.plan.deleted).toHaveLength(1);
    expect(await errors(model)).toEqual([]);
    const later = await capture([entry("GET", `${S}/b/ulysses`), entry("DELETE", `${S}/b/ulysses`), entry("GET", `${S}/b/ulysses/cover`)], model);
    expect(names(later)).toEqual(["DELETE /b/{slug}", "GET /about", "GET /b/new", "GET /b/{slug}", "GET /b/{slug}/cover", "POST /b/{slug}/reviews"]);
  });

  it("changes an Interaction that somebody has worked on, and keeps their work", async () => {
    let model = await capture(books());
    const emma = interactions(model).find((i) => i.name === "GET /b/emma")!;
    model = edited(model, emma.id, (i: Interaction) => { i.description = "One book"; i.provenance!.verified = true; });
    const after = await decide(model, { kind: "template", path: "/b/{slug}", except: ["new"] });
    expect(new Graph(after.documents).get(emma.id)).toMatchObject({ representation: { path: "/b/{slug}" }, description: "One book" });
    expect(after.plan.documents.map((d) => d.id)).toContain(emma.id);
  });

  it("keeps references to a result that another replaces", async () => {
    let model = await capture(books());
    const results = interactions(model).filter((i) => /dune|emma/.test(i.name!) && i.name!.startsWith("GET"));
    const app = new Graph(model.documents).application!.id;
    const findings = results.map((i, n) => ({ $schema: "https://wasms.dev/schemas/0.6/core/finding.json", id: `fnd_01M8QEDC0000000000000000F${n}`, applicationRef: app, name: `F${n}`, kind: "behavior", description: `See ${i.observations![0]!.id} on ${i.id}`, provenance: { origin: "manual", verified: false, confidence: 1 } }) as unknown as WasmsDocument);
    model = { ...model, documents: [...model.documents, ...findings] };
    const plan = await planDecisions(model.documents, model.exchanges, [{ kind: "template", path: "/b/{slug}", except: ["new"] }]);
    const after = merge(model.documents, plan);
    const [book] = interactions({ documents: after }).filter((i) => i.name === "GET /b/{slug}");
    for (const f of findings) expect((after.find((d) => d.id === f.id) as unknown as { description: string }).description).toBe(`See ${book!.observations![0]!.id} on ${book!.id}`);
  });

  it("asks nothing about what a person accepted", async () => {
    let model = await capture(books());
    model = await decide(model, { kind: "template", path: "/b/{slug}", except: ["new"] });
    const book = interactions(model).find((i) => i.name === "GET /b/{slug}")!;
    model = edited(model, book.id, (i: Interaction) => { i.provenance!.review = { state: "accepted" }; });
    const plan = await planDecisions(model.documents, model.exchanges, [{ kind: "template", path: "/b/{slug}", except: ["new"], question: "Sure?" }]);
    expect(plan.documents).toEqual([]);
    expect(plan.effects[0]).toContain("left off 1 fact that a person accepted");
  });

  it("asks its question on the Interactions that have the template", async () => {
    const model = await decide(await capture(books()), { kind: "template", path: "/b/{slug}", except: ["new"], question: "Can a slug be an id?" });
    const asked = model.documents.filter((d) => (d as Interaction).provenance?.review);
    expect(asked.map((d) => [d.name, (d as Interaction).provenance!.review])).toEqual([["GET /b/{slug}", { state: "question", note: "Can a slug be an id?" }]]);
  });

  it("joins paths above words that an import read as values in some of them", async () => {
    // Only the answers about one project are trees with the branch as their id. In the others, each branch is a page.
    const tree = (project: string, branch: string, body = {}) => entry("GET", `${S}/${project}/-/tree/${branch}`, undefined, { body });
    const before = await capture([
      ...["main", "stable"].flatMap((b) => [tree("acme/web", b, { id: b }), tree("acme/app", b), tree("umbrella/lab", b)]),
      tree("acme/web", "e5830fe89b0b23751f0c5b5137e34fe448edb389"),
      entry("GET", `${S}/help`),
    ]);
    expect(names(before)).toHaveLength(6);
    const model = await decide(before, { kind: "template", path: "/{namespace}/{project}", except: ["help"] });
    expect(names(model)).toEqual(["GET /help", "GET /{namespace}/{project}/-/tree/{treeId}"]);
    expect(await errors(model)).toEqual([]);
    const words = model.graph.targetScopes.map((t) => (t.extensions!["x-wasms-import"] as { pathWords: unknown }).pathWords);
    expect(words).toEqual([{ "/{}/{}/-/tree": ["main", "stable"] }]);
    const later = await capture([tree("new/one", "main")], model);
    expect(names(later)).toEqual(names(model));
  });

  it("refuses what cannot be a template or matches nothing", async () => {
    const model = await capture(books());
    for (const [path, message] of [["/b/dune", /needs a parameter/], ["/b/x{slug}", /needs a parameter/], ["/c/{slug}", /no stored exchange/], ["b/{slug}", /starts with/], ["/{a}/{a}", /same name/]] as const)
      await expect(planDecisions(model.documents, model.exchanges, [{ kind: "template", path }]), path).rejects.toThrow(message);
  });
});

describe("operation", () => {
  const rpc = () => ["list", "add", "add", "drop"].map((action, n) => entry("POST", `${S}/rpc`, { action, n }));

  it("tells operations at one address apart, and replaces the Interaction that held them all", async () => {
    const before = await capture(rpc());
    expect(names(before)).toEqual(["POST /rpc"]);
    const model = await decide(before, { kind: "operation", path: "/rpc", in: "body", name: "/action", question: "Is this the operation?" });
    expect(names(model)).toEqual(["POST /rpc (action=add)", "POST /rpc (action=drop)", "POST /rpc (action=list)"]);
    expect(model.plan.effects).toEqual(["operation at body /action on /rpc: 3 operations in 4 exchanges"]);
    expect(await errors(model)).toEqual([]);
    expect(model.graph.interfaces.map((i) => i.provenance!.review?.note)).toEqual(["Is this the operation?"]);
    expect(names(await capture([entry("POST", `${S}/rpc`, { action: "rename", n: 1 })], model))).toContain("POST /rpc (action=rename)");
  });

  it("moves a result with what a person wrote on it", async () => {
    let model = await capture(rpc());
    const [old] = interactions(model);
    model = edited(model, old!.id, (i: Interaction) => { Object.assign(i.observations![0]!, { description: "Seen by hand", name: "My result" }); });
    const after = await decide(model, { kind: "operation", path: "/rpc", in: "body", name: "/action" });
    expect(after.graph.observation(old!.observations![0]!.id)).toMatchObject({ observation: { description: "Seen by hand", name: "My result" }, interaction: { name: "POST /rpc (action=list)" } });
  });

  it("refuses a part that is missing", async () => {
    const model = await capture(rpc());
    await expect(planDecisions(model.documents, model.exchanges, [{ kind: "operation", path: "/rpc", in: "body", name: "/method" }])).rejects.toThrow(/none of the 4 exchanges there has a value/);
  });
});

describe("session", () => {
  const traffic = () => [entry("GET", `${S}/me`, undefined, {}, as("a")), entry("GET", `${S}/me`, undefined, {}, as("b")), entry("GET", `${S}/me`, undefined, { status: 401 })];

  it("names the cookie, and then whose session it is", async () => {
    const before = await capture(traffic());
    expect(results(before)).toEqual(["GET /me: Anonymous 200 allowed ×2", "GET /me: Anonymous 401 unauthenticated ×1"]);
    const named = await decide(before, { kind: "session", carriedBy: { in: "cookie", name: "sid" } });
    expect(results(named)).toEqual(["GET /me: Anonymous 401 unauthenticated ×1", "GET /me: Unattributed 200 allowed ×2"]);
    const [a, b] = named.plan.report.sessions;
    expect(a).toMatchObject({ carriedBy: "cookie sid", requests: 1 });
    const model = await decide(named, { kind: "session", session: a!.session, state: "Alice", question: "Is this Alice?" }, { kind: "session", session: b!.session, state: "Bob" });
    expect(results(model)).toEqual(["GET /me: Alice 200 allowed ×1", "GET /me: Anonymous 401 unauthenticated ×1", "GET /me: Bob 200 allowed ×1"]);
    // Nothing is left for the State that stood in.
    expect(model.graph.states.map((s) => s.name).sort()).toEqual(["Alice", "Anonymous", "Bob"]);
    expect(model.graph.states.find((s) => s.name === "Alice")!.provenance!.review?.note).toBe("Is this Alice?");
    const later = await capture([entry("GET", `${S}/orders`, undefined, {}, as("b"))], model);
    expect(results(later)).toContain("GET /orders: Bob 200 allowed ×1");
    // It turns out to be somebody else's.
    const swapped = await decide(model, { kind: "session", session: a!.session, state: "Bob" });
    expect(results(swapped)).toEqual(["GET /me: Anonymous 401 unauthenticated ×1", "GET /me: Bob 200 allowed ×2"]);
    // What pointed to the result that went points to the one that has its exchange.
    const alices = model.graph.states.find((s) => s.name === "Alice")!.id;
    const [me] = interactions(model);
    const old = me!.observations!.find((o) => o.stateRef === alices)!.id;
    const noted = edited(model, model.graph.application!.id, (d: { description: string }) => { d.description = `See ${old}`; });
    const moved = await decide(noted, { kind: "session", session: a!.session, state: "Bob" });
    const bobs = moved.graph.states.find((s) => s.name === "Bob")!.id;
    expect(moved.graph.application!.description).toBe(`See ${moved.graph.interactions[0]!.observations!.find((o) => o.stateRef === bobs)!.id}`);
  });

  it("can belong to nobody", async () => {
    const named = await decide(await capture(traffic()), { kind: "session", carriedBy: { in: "cookie", name: "sid" } });
    const [a, b] = named.plan.report.sessions;
    const model = await decide(named, { kind: "session", session: a!.session, state: "Anonymous" }, { kind: "session", session: b!.session, state: "Bob" });
    expect(results(model)).toEqual(["GET /me: Anonymous 200 allowed ×1", "GET /me: Anonymous 401 unauthenticated ×1", "GET /me: Bob 200 allowed ×1"]);
  });

  it("gives a new State the Auth Scheme that carries its session", async () => {
    const both = await decide(await capture([entry("GET", `${S}/me`, undefined, {}, as("a")), entry("GET", `${S}/api`, undefined, {}, { "X-Key": "key-of-the-robot" })]), { kind: "session", carriedBy: { in: "cookie", name: "sid" } }, { kind: "session", carriedBy: { in: "header", name: "X-Key" } });
    const label = (carrier: string) => both.plan.report.sessions.find((s) => s.carriedBy === carrier)!.session;
    const model = await decide(both, { kind: "session", session: label("header X-Key"), state: "Robot" }, { kind: "session", session: label("cookie sid"), state: "Alice" });
    const type = (name: string) => (model.graph.get(model.graph.states.find((s) => s.name === name)!.authSchemeRef!) as AuthScheme).type;
    expect([type("Robot"), type("Alice")]).toEqual(["api-key", "session-cookie"]);
  });

  it("passes over a stored request whose URL cannot be read", async () => {
    const model = await capture(traffic());
    const broken = await toExchange(entry("GET", "http://[bad/x", undefined, {}, as("c")), { source: "wasms import har" });
    const plan = await planDecisions(model.documents, [...model.exchanges, broken], [{ kind: "session", carriedBy: { in: "cookie", name: "sid" } }]);
    expect(plan.effects).toEqual(["cookie sid carries the session: 2 exchanges"]);
  });

  it("in a header is no parameter any more, and its value leaves the model", async () => {
    const before = await capture([entry("GET", `${S}/me`, undefined, {}, { "X-Acting": "alice-session-1" })]);
    expect(JSON.stringify(before.documents)).toContain("alice-session-1");
    const model = await decide(before, { kind: "session", carriedBy: { in: "header", name: "x-acting" } });
    expect(JSON.stringify(model.documents)).not.toContain("alice-session-1");
    expect(model.graph.authSchemes).toMatchObject([{ type: "api-key", sessionIdentifiers: [{ location: "header", name: "x-acting" }] }] as unknown as AuthScheme[]);
    expect(await errors(model)).toEqual([]);
  });

  it("refuses an unknown carrier or session", async () => {
    const model = await capture(traffic());
    const fails = (d: Decision, message: RegExp) => expect(planDecisions(model.documents, model.exchanges, [d])).rejects.toThrow(message);
    await fails({ kind: "session", carriedBy: { in: "cookie", name: "other" } }, /no stored request carries/);
    await fails({ kind: "session", session: "abcdef12", state: "Bob" }, /no stored request carries a session/);
    await fails({ kind: "session", session: "abcdef12" }, /go together/);
    await fails({ kind: "session" }, /give carriedBy/);
  });
});

describe("disposition", () => {
  const refusal = { error: "Not yours" };
  const orders = () => [entry("GET", `${S}/orders/1`, undefined, { body: { id: 1 } }), entry("GET", `${S}/orders/2`, undefined, { body: refusal }), entry("GET", `${S}/orders/3`, undefined, { body: { id: 3 } }), entry("GET", `${S}/orders/4`, undefined, { body: refusal })];
  const when = [{ context: "$response.body", type: "jsonpath" as const, condition: "$.error == 'Not yours'" }];

  it("splits a result by what the answer says, for this capture and the next", async () => {
    const before = await capture(orders());
    const [i] = interactions(before);
    expect(results(before)).toEqual([`${i!.name}: Anonymous 200 allowed ×2`]);
    const model = await decide(before, { kind: "disposition", on: i!.id, when, means: "denied", question: "Or not found?" });
    expect(results(model)).toEqual([`${i!.name}: Anonymous 200 allowed ×2`, `${i!.name}: Anonymous 200 denied ×2`]);
    const denied = model.graph.interactions[0]!.observations!.find((o) => o.disposition === "denied")!;
    expect(denied).toMatchObject({ name: "Anonymous, 200 denied", response: { signature: expect.arrayContaining(when) }, provenance: { review: { state: "question", note: "Or not found?" } } });
    const allowed = model.graph.interactions[0]!.observations!.find((o) => o.disposition === "allowed")!;
    expect(allowed.evidence!.map((e) => e.ref)).toEqual([before.exchanges[0]!.hash, before.exchanges[2]!.hash]);
    const later = await capture([entry("GET", `${S}/orders/9`, undefined, { body: refusal })], model);
    expect(results(later)).toEqual(results(model));
  });

  it("on an Interface is its signature, for every Interaction there", async () => {
    const before = await capture([...orders(), entry("GET", `${S}/carts/7`, undefined, { body: refusal })]);
    const [iface] = new Graph(before.documents).interfaces;
    const model = await decide(before, { kind: "disposition", on: iface!.id, when, means: "denied" });
    expect(model.graph.interfaces[0]!.defaultSignatures).toEqual({ denied: when });
    expect(results(model)).toEqual(["GET /carts/{cartId}: Anonymous 200 denied ×1", "GET /orders/{orderId}: Anonymous 200 allowed ×2", "GET /orders/{orderId}: Anonymous 200 denied ×2"]);
    // An Interface has room for one.
    await expect(planDecisions(model.documents, model.exchanges, [{ kind: "disposition", on: iface!.id, when: [{ condition: "$statusCode == 200" }], means: "denied" }])).rejects.toThrow(/already has a signature/);
  });

  it("refuses criteria that hold for no exchange", async () => {
    const model = await capture(orders());
    await expect(planDecisions(model.documents, model.exchanges, [{ kind: "disposition", on: interactions(model)[0]!.id, when: [{ condition: "$statusCode == 418" }], means: "denied" }])).rejects.toThrow(/none of the 4 exchanges/);
  });
});

describe("skip and no-fit", () => {
  const traffic = () => [entry("GET", `${S}/orders`), entry("POST", `${S}/telemetry/a`, { x: 1 }), entry("POST", `${S}/telemetry/b/c`, { x: 1 }), entry("POST", "https://stats.test/collect", { x: 1 }), entry("POST", `${S}/live`, "frame")];

  it("takes skipped requests out of the model, and lists them with the reason", async () => {
    const before = await capture(traffic());
    const model = await decide(before, { kind: "skip", method: "post", path: "/telemetry/*", reason: "Telemetry" }, { kind: "skip", path: "https://stats.test/collect", reason: "Third party", question: "Ours?" });
    expect(names(model)).toEqual(["GET /orders", "POST /live"]);
    // The Interface of the other host had nothing else.
    expect(model.graph.interfaces.every((i) => model.graph.interactionsOf(i.id).length)).toBe(true);
    expect(model.plan.report.mapping).toMatchObject({ exchanges: 2, skipped: [{ request: `POST ${S}/telemetry/*`, reason: "Telemetry", exchanges: 2 }, { request: "any method https://stats.test/collect", reason: "Third party", exchanges: 1 }] });
    expect(model.graph.targetScopes.find((s) => s.hostname === "stats.test")!.provenance!.review?.note).toBe("Ours?");
    expect(names(await capture([entry("POST", `${S}/telemetry/z`, { x: 1 })], model))).toEqual(names(model));
  });

  it("no-fit leaves the requests unresolved, and the newest decision on them counts", async () => {
    const before = await capture(traffic());
    const model = await decide(before, { kind: "no-fit", path: "/live", closest: "rest", reason: "The operation is inside the frame" });
    expect(names(model)).not.toContain("POST /live");
    expect(await errors(model)).toEqual(["POST /live fits no protocol (the closest is rest): The operation is inside the frame"]);
    expect(model.plan.report.mapping.passed).toBe(4);
    const skipped = await decide(model, { kind: "skip", path: "/live", reason: "Not ours" });
    expect(await errors(skipped)).toEqual([]);
  });

  it("does not delete what a person modelled there", async () => {
    let model = await capture(traffic());
    const live = interactions(model).find((i) => i.name === "POST /live")!;
    model = edited(model, live.id, (i: Interaction) => { i.provenance = { origin: "manual", verified: false, confidence: 1 }; });
    expect(names(await decide(model, { kind: "skip", path: "/live", reason: "x" }))).toContain("POST /live");
  });
});

describe("after a purge", () => {
  it("no parameter and no result goes because its exchange is gone", async () => {
    const all = await capture([entry("GET", `${S}/find?q=1`), entry("GET", `${S}/find?sort=up`), entry("GET", `${S}/find?q=2`), entry("GET", `${S}/gone`), entry("GET", `${S}/b/dune`), entry("GET", `${S}/b/emma`)]);
    const kept = all.exchanges.filter((e) => /find\?q|dune/.test(e.entry.request.url));
    const model = { ...all, exchanges: kept };
    const plan = await planDecisions(model.documents, model.exchanges, []);
    expect(plan).toMatchObject({ documents: [], deleted: [] });
    const after = { documents: merge(model.documents, await planDecisions(model.documents, model.exchanges, [{ kind: "template", path: "/b/{slug}" }])) };
    expect(names(after)).toEqual(["GET /b/{slug}", "GET /find", "GET /gone"]);
    expect((interactions(after).find((i) => i.name === "GET /find")!.representation as { parameters: unknown[] }).parameters).toHaveLength(2);
  });
});

describe("evidence", () => {
  const pin = (m: Model, id: string, url: string) => {
    const { hash } = m.exchanges.find((e) => e.entry.request.url === url)!;
    return { hash, model: edited(m, id, (i: Interaction) => { const o = i.observations![0]!; o.evidence = [...o.evidence!.filter((e) => e.ref !== hash), { ref: hash, pinned: true }]; }) };
  };
  const pinned = (m: { documents: WasmsDocument[] }) => interactions(m).flatMap((i) => i.observations ?? []).flatMap((o) => o.evidence ?? []).filter((e) => e.pinned).map((e) => e.ref);

  it("that is not stored any more keeps its result when a skip covers only other requests of the Interaction", async () => {
    const model = await capture([entry("GET", `${S}/b/1`), entry("GET", `${S}/b/2`), entry("GET", `${S}/about`)]);
    const [first, ...rest] = model.exchanges;
    const purged = { ...model, exchanges: rest, purged: [first!.hash] };
    const one = await decide(purged, { kind: "skip", path: "/b/2", reason: "Not ours" });
    const o = interactions(one).find((i) => i.name!.startsWith("GET /b/"))!.observations![0]!;
    expect(o.evidence!.map((e) => e.ref)).toEqual([first!.hash]);
    expect(o.provenance!.evidence).toEqual([first!.hash]);
    // One that covers the whole Interaction covers that request too.
    expect(names(await decide(purged, { kind: "skip", path: "/b/*", reason: "Not ours" }))).toEqual(["GET /about"]);
  });

  it("that a person pinned stays linked, whether its result is split, moves or is replaced", async () => {
    const refusal = { error: "Not yours" };
    const when = [{ context: "$response.body", type: "jsonpath" as const, condition: "$.error == 'Not yours'" }];
    const orders = await capture([1, 2, 3, 4].map((n) => entry("GET", `${S}/orders/${n}`, undefined, { body: n === 4 ? refusal : { id: n } })));
    const { id } = interactions(orders)[0]!;
    const split = pin(orders, id, `${S}/orders/2`);
    expect(pinned(await decide(split.model, { kind: "disposition", on: id, when, means: "denied" }))).toEqual([split.hash]);

    const actions = await capture([1, 2, 3].map((n) => entry("POST", `${S}/rpc?n=${n}`, { action: "add" })));
    const moves = pin(actions, interactions(actions)[0]!.id, `${S}/rpc?n=2`);
    expect(pinned(await decide(moves.model, { kind: "operation", path: "/rpc", in: "body", name: "/action" }))).toEqual([moves.hash]);

    const shelf = await capture(["dune", "dune?again", "dune?more", "emma", "emma?again", "emma?more"].map((x) => entry("GET", `${S}/b/${x}`)));
    for (const [name, url] of [["GET /b/dune", `${S}/b/dune?again`], ["GET /b/emma", `${S}/b/emma?again`]] as const) {
      const one = pin(shelf, interactions(shelf).find((i) => i.name === name)!.id, url);
      const plan = await planDecisions(one.model.documents, one.model.exchanges, [{ kind: "template", path: "/b/{slug}" }]);
      expect(pinned({ documents: merge(one.model.documents, plan) }), name).toEqual([one.hash]);
    }
  });

  it("that a person pinned stays linked when its session turns out to be somebody else's", async () => {
    const me = await capture([..."aaabbb"].map((s, n) => entry("GET", `${S}/me?n=${n}`, undefined, {}, as(s))));
    const named = await decide(me, { kind: "session", carriedBy: { in: "cookie", name: "sid" } });
    const [a, b] = named.plan.report.sessions;
    const model = await decide(named, { kind: "session", session: a!.session, state: "Alice" }, { kind: "session", session: b!.session, state: "Bob" });
    const [i] = interactions(model);
    const { hash } = model.exchanges.find((e) => e.entry.request.url === `${S}/me?n=1`)!;
    const alices = model.graph.states.find((s) => s.name === "Alice")!.id;
    const pinnedModel = edited(model, i!.id, (x: Interaction) => { x.observations!.find((o) => o.stateRef === alices)!.evidence!.push({ ref: hash, pinned: true }); });
    expect(pinned(await decide(pinnedModel, { kind: "session", session: a!.session, state: "Bob" }))).toEqual([hash]);
  });
});

describe("questions that code asks", () => {
  it("one State gets different answers to the same request", async () => {
    const model = await capture([entry("GET", `${S}/report`), entry("GET", `${S}/report`, undefined, { status: 403 }), entry("GET", `${S}/other`), entry("GET", `${S}/other`, undefined, { status: 500 })]);
    const asked = interactions(model).flatMap((i) => (i.observations as Observation[]).filter((o) => o.provenance!.review).map((o) => `${i.name} ${o.disposition}: ${o.provenance!.review!.note}`));
    expect(asked).toEqual([expect.stringMatching(/^GET \/report denied: The same request gave this result \(sha256:\w+\) and allowed \(sha256:\w+\)\. What decides which\?$/)]);
  });
});

describe("the State names of a recording", () => {
  it("are stored with the exchanges, so that a rebuild attributes them the same way", async () => {
    const entries = [entry("GET", `${S}/me`), entry("GET", `${S}/me`, undefined, { status: 403 }), entry("GET", `${S}/x`)];
    const plan = await planImport([], entries, { format: "har", slug: "shop", states: ["Alice", "Bob", undefined] });
    expect(plan.exchanges.map((e) => e.state)).toEqual(["Alice", "Bob", undefined]);
    expect(plan.exchanges[0]!.hash).toBe((await toExchange(entries[0]!)).hash);
    await decide({ documents: plan.documents, exchanges: plan.exchanges });
  });
});
