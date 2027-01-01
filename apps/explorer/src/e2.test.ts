import { Graph, newId, validateDocument, type Engagement, type Exchange, type ScopeRule, type Technology, type WasmsDocument } from "@wasms/core";
import { IDBFactory } from "fake-indexeddb";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { BrowserBackend } from "./backends/browser";
import { BundledBackend } from "./backends/bundled";
import { Workspace } from "./backends/workspace";
import { classify, matchCapture, observationFrom, proposeSignature, scaffoldInteraction } from "./capture/match";
import { CaptureError, parseCurl, parseRequest, parseResponse, shellWords, toHarEntry } from "./capture/parse";
import { diffExchanges, flattenJson, recordFieldAccess } from "./dialogs/EvidenceDiff";
import { exportZip } from "./export/zip";
import { applyDelete, Changeset, findingFrom, newDocument, planDelete, principalAndState, promoteShape, recordTechnology, setFindingKind, setPath, type Doc } from "./model/edit";
import { createExplorerStore, type ChangeEvent } from "./store/explorer";
import { simpleSpa } from "./test/simpleSpa";

const graph = await simpleSpa();
const LOGIN = "int_01M8QEDC0S000000000000000S";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";
const stateNamed = (name: string) => graph.states.find((s) => s.name === name)!.id;

describe("edit model", () => {
  it("a delete never widens an Engagement: its last in-scope rule stays, pointing at nothing", () => {
    const engagement = (inScope: ScopeRule[]) => newDocument(graph, "engagement", { name: "Test", inScope }) as unknown as Engagement;
    const only = engagement([{ interactionRefs: [GET_ORDER] }]);
    const both = engagement([{ interactionRefs: [GET_ORDER] }, { interactionRefs: [LOGIN] }]);
    const g = new Graph([...[...graph.documents.values()].map((d) => d.doc), only, both]);
    const plan = planDelete(g, [GET_ORDER]);
    expect(plan.broken.map((r) => r.owner)).toContain(only.id);
    expect(plan.cleanable.map((r) => r.owner)).toContain(both.id);
    const set = applyDelete(g, plan, { cascade: true, dependents: true, clean: true });
    expect(set.upsert.some((d) => d.id === only.id)).toBe(false);
    expect((set.upsert.find((d) => d.id === both.id) as Engagement).inScope).toEqual([{ interactionRefs: [LOGIN] }]);
  });

  it("a delete never leaves a Finding without targets: its last target stays, pointing at nothing", () => {
    const only = "fnd_01M8QEDC1P000000000000001P";
    const both = "fnd_01M8QEDC1Q000000000000001Q";
    const plan = planDelete(graph, [GET_ORDER, LOGIN]);
    expect(plan.broken.map((r) => r.owner)).toContain(only);
    expect(plan.cleanable.map((r) => r.owner)).toContain(both);
    const set = applyDelete(graph, plan, { cascade: true, dependents: true, clean: true });
    expect(((set.upsert.find((d) => d.id === only) ?? graph.get(only)) as unknown as Doc).targetRefs).toEqual([GET_ORDER]);
    expect((set.upsert.find((d) => d.id === both) as unknown as Doc).targetRefs).toEqual(["ctl_01M8QEDC140000000000000014"]);
    // A draft Finding without targets is read as having none.
    const draft = { ...(graph.get(only) as unknown as Doc), targetRefs: undefined };
    const g = new Graph([...[...graph.documents.values()].map((d) => d.doc).filter((d) => d.id !== only), draft as never]);
    expect(g.findingsFor(GET_ORDER)).toEqual([]);
  });

  it("sets and removes nested fields; an empty value removes the field", () => {
    const doc: Doc = { a: { b: [1, 2] } };
    setPath(doc, ["a", "c", "d"], "x");
    expect(doc).toEqual({ a: { b: [1, 2], c: { d: "x" } } });
    setPath(doc, ["a", "c", "d"], "");
    setPath(doc, ["a", "b"], []);
    expect(doc).toEqual({ a: { c: {} } });
  });

  it("edits copies, never the graph, and reaches Observations through their Interaction", () => {
    const set = new Changeset(graph);
    const obs = (graph.get(LOGIN) as unknown as Doc).observations as Doc[];
    set.set(LOGIN, ["safety"], "destructive").set(String(obs[0]!.id), ["disposition"], "denied");
    expect(set.upsert).toHaveLength(1);
    expect(set.upsert[0]).toMatchObject({ safety: "destructive", observations: expect.arrayContaining([expect.objectContaining({ disposition: "denied" })]) });
    expect((graph.get(LOGIN) as unknown as Doc).safety).toBe("state-changing");
    set.remove(String(obs[1]!.id));
    expect((set.upsert[0] as unknown as Doc).observations).toHaveLength(obs.length - 1);
  });

  it("new documents get their schema, application, provenance and a fresh id", () => {
    const doc = newDocument(graph, "state", { name: "Customer C" });
    expect(doc).toMatchObject({ $schema: expect.stringMatching(/core\/state\.json$/), applicationRef: graph.application!.id, provenance: { origin: "manual" } });
    expect(String(doc.id)).toMatch(/^st_[0-9A-HJKMNP-TV-Z]{26}$/);
    const interaction = newDocument(graph, "interaction", { name: "x", interfaceRef: "ifc_1" });
    expect(interaction.applicationRef).toBeUndefined();
  });

  it("switching a Finding's kind keeps it valid for the new kind", () => {
    const finding: Doc = { kind: "behavior", status: "observed", state: "s" };
    setFindingKind(finding, "vulnerability");
    expect(finding).toMatchObject({ kind: "vulnerability", status: "open", severity: "medium" });
    expect(finding.state).toBeUndefined();
  });

  it("plans a State delete: dependent Observations, cleanable references, nothing broken", () => {
    const customerA = stateNamed("Customer A");
    const plan = planDelete(graph, [customerA]);
    expect(plan.dependents.length).toBeGreaterThan(0);
    expect(plan.cleanable.map((r) => r.field)).toEqual(expect.arrayContaining(["requiresStateRefs", "applicableStateRefs", "producesStates"]));
    expect(plan.broken).toEqual([]);
    const set = applyDelete(graph, plan, { cascade: true, dependents: true, clean: true });
    expect(set.removed).toEqual([customerA]);
    const after = new Graph([...graph.documents.values()].map((d) => d.doc).filter((d) => d.id !== customerA).map((d) => set.upsert.find((u) => u.id === d.id) ?? d));
    expect(after.references().filter((r) => r.to === customerA)).toEqual([]);
  });

  it("cleans a surviving Observation's reference when a sibling Observation goes in the same delete", () => {
    // Review E2-B6: references were cleaned by array index after Observations were removed.
    const [first, second, third] = ((graph.get(LOGIN) as unknown as Doc).observations as Doc[]).map((o) => String(o.id));
    const control = "ctl_01M8QEDC140000000000000014";
    const plan = planDelete(graph, [first!, control]);
    const set = applyDelete(graph, plan, { cascade: true, dependents: true, clean: true });
    const obs = (set.upsert.find((d) => d.id === LOGIN) as unknown as Doc).observations as Doc[];
    expect(obs.map((o) => o.id)).toEqual([second, third]);
    expect(obs[1]!.controlRef).toBeUndefined();
    expect(obs[0]).toEqual(((graph.get(LOGIN) as unknown as Doc).observations as Doc[])[1]);
  });

  it("deleting an Interface takes its Interactions with it unless asked not to", () => {
    const iface = graph.interfaceOf(graph.get(LOGIN) as never)!.id;
    const plan = planDelete(graph, [iface]);
    expect(plan.contained).toEqual(expect.arrayContaining([LOGIN, GET_ORDER]));
    const kept = planDelete(graph, [iface], { cascade: false });
    expect(kept.broken.some((r) => r.from === LOGIN && r.field === "interfaceRef")).toBe(true);
  });

  it("promotes an inline Shape to a standalone Shape document", () => {
    const owner = graph.interactions.find((i) => (i.representation as unknown as Doc).parameters && ((i.representation as unknown as Doc).parameters as Doc[]).some((p) => p.shape))!;
    const params = (owner.representation as unknown as Doc).parameters as Doc[];
    const index = params.findIndex((p) => p.shape);
    const { changes, shapeId } = promoteShape(graph, owner.id, ["representation", "parameters", index], "Order id");
    const shape = changes.upsert.find((d) => d.id === shapeId) as unknown as Doc;
    expect(shape).toMatchObject({ name: "Order id", kind: (params[index]!.shape as Doc).kind });
    const updated = changes.upsert.find((d) => d.id === owner.id) as unknown as Doc;
    expect(((updated.representation as Doc).parameters as Doc[])[index]).toMatchObject({ shapeRef: shapeId });
    expect(((updated.representation as Doc).parameters as Doc[])[index]!.shape).toBeUndefined();
  });

  it("records a Technology with its evidence, and adds a later sighting to the same one", () => {
    const obs = graph.observation(graph.interactions.find((i) => i.id === LOGIN)!.observations![0]!.id)!.observation;
    const first = recordTechnology(graph, { product: "jackson", category: "parser", indicator: "Stack trace", seenAt: obs.id, appliesTo: { interactionRefs: [LOGIN] } });
    const doc = first.changes.upsert[0] as Technology;
    expect(validateDocument(doc).errors).toEqual([]);
    expect(doc).toMatchObject({ name: "jackson", product: "jackson", category: "parser", provenance: { origin: "observed" }, appliesTo: { interactionRefs: [LOGIN] } });
    expect(doc.indicators).toEqual([{ description: "Stack trace", seenAtRef: obs.id, evidence: expect.arrayContaining([obs.evidence![0]!.ref]) }]);

    const later = new Graph([...graph.all(), doc]);
    const again = recordTechnology(later, { product: "jackson", version: "2.15", indicator: "Error text", seenAt: GET_ORDER, appliesTo: { interactionRefs: [LOGIN, GET_ORDER] } });
    expect(again.id).toBe(doc.id);
    expect(again.changes.upsert[0]).toMatchObject({ version: "2.15", appliesTo: { interactionRefs: [LOGIN, GET_ORDER] }, indicators: [{ description: "Stack trace" }, { description: "Error text", seenAtRef: GET_ORDER }] });
    // Two versions are two Technologies.
    const versioned = new Graph([...graph.all(), { ...doc, version: "2.15" }]);
    expect(recordTechnology(versioned, { product: "jackson", version: "3.0" }).id).not.toBe(doc.id);
  });

  it("names the new Technology on its Control, and cleans Technologies when an Interaction goes", () => {
    const control = graph.controls[0]!;
    const { changes, id } = recordTechnology(graph, { product: "akamai", control: control.id });
    expect(changes.upsert.find((d) => d.id === control.id)).toMatchObject({ technologyRef: id });

    const base = graph.technologies.find((t) => t.product === "body-parser")!;
    const technology: Technology = { ...base, indicators: [{ description: "Seen", seenAtRef: GET_ORDER }], appliesTo: { parameters: [{ interactionRef: GET_ORDER, parameter: "orderId" }] } };
    const g = new Graph(graph.all().map((d) => (d.id === base.id ? technology : d)));
    const removed = applyDelete(g, planDelete(g, [GET_ORDER]), { cascade: true, dependents: true, clean: true });
    const kept = removed.upsert.find((d) => d.id === base.id)!;
    expect(validateDocument(kept).errors).toEqual([]);
    expect(kept).toMatchObject({ indicators: [{ description: "Seen" }] });
    expect(kept).not.toHaveProperty("appliesTo");
  });

  it("raises a Finding from an Observation or a validation result", () => {
    const obs = ((graph.get(LOGIN) as unknown as Doc).observations as Doc[])[0]!;
    expect(findingFrom(graph, { id: String(obs.id) })).toMatchObject({ kind: "behavior", status: "observed", targetRefs: [LOGIN, obs.id], name: expect.stringContaining("Log in") });
    const fromRule = findingFrom(graph, { id: LOGIN, result: { level: "error", rule: "WASMS-L002", message: "Unresolved reference", path: "/x", id: LOGIN } as never });
    expect(fromRule).toMatchObject({ targetRefs: [LOGIN], state: expect.stringContaining("Unresolved reference") });
  });

  it("creates a Principal and its State together", () => {
    const { changes, stateId, principalId } = principalAndState(graph, { principalName: "Carol", stateName: "Signed in as Carol", roleRefs: [graph.roles[0]!.id], interfaces: [] });
    expect(changes.upsert.map((d) => d.id).sort()).toEqual([principalId, stateId].sort());
    expect(changes.upsert.find((d) => d.id === stateId)).toMatchObject({ name: "Signed in as Carol", principalRef: principalId, roleRefs: [graph.roles[0]!.id] });
    expect(changes.upsert.find((d) => d.id === principalId)).toMatchObject({ name: "Carol" });
  });
});

describe("quick capture", () => {
  it("reads raw HTTP with a Host header, and cURL in its common forms", () => {
    const raw = parseRequest("POST /orders?x=1 HTTP/1.1\r\nHost: api.acme-store.test\r\nContent-Type: application/json\r\n\r\n{\"a\":1}");
    expect(raw).toMatchObject({ method: "POST", url: "https://api.acme-store.test/orders?x=1", body: '{"a":1}' });
    const curl = parseCurl(`curl -s 'https://h.test/a b' -H 'X-A: 1' -H "Cookie: s=2" --data-raw '{"q":"x y"}' --compressed`);
    expect(curl).toMatchObject({ method: "POST", url: "https://h.test/a b" });
    expect(curl.headers).toEqual(expect.arrayContaining([{ name: "X-A", value: "1" }, { name: "Cookie", value: "s=2" }]));
    expect(parseCurl("curl -G https://h.test/s -d q=1 -d r=2").url).toBe("https://h.test/s?q=1&r=2");
    expect(parseCurl("curl -u alice:pw https://h.test/").headers).toContainEqual({ name: "Authorization", value: `Basic ${btoa("alice:pw")}` });
    expect(shellWords(`a 'b c' "d \\"e\\"" f\\ g`)).toEqual(["a", "b c", 'd "e"', "f g"]);
    expect(() => parseRequest("GET /x HTTP/1.1\n\n")).toThrow(CaptureError);
    // Review E2-B2: a Host that makes an invalid URL is a capture error, not a crash later.
    expect(() => parseRequest("GET /x HTTP/1.1\nHost: bad host\n")).toThrow(CaptureError);
    expect(() => parseCurl("curl 'http://bad host/'")).toThrow(CaptureError);
    // curl -u takes UTF-8 credentials; btoa alone throws outside Latin-1.
    expect(parseCurl("curl -u 'zoë:пароль' https://h.test/").headers).toContainEqual({ name: "Authorization", value: `Basic ${Buffer.from("zoë:пароль").toString("base64")}` });
    expect(parseResponse("HTTP/1.1 404 Not Found\nContent-Type: text/plain\n\nnope")).toMatchObject({ status: 404, statusText: "Not Found", body: "nope" });
  });

  it("matches a request to its Interaction, preferring the template with more literal text", () => {
    const m = matchCapture(graph, { method: "GET", url: "https://api.acme-store.test/orders/7c9e6679" });
    expect(m.targetScope?.name).toBe("API");
    expect(m.interaction?.id).toBe(GET_ORDER);
    expect(m.pathValues).toEqual({ orderId: "7c9e6679" });
    expect(matchCapture(graph, { method: "GET", url: "https://elsewhere.test/" }).targetScope).toBeUndefined();
  });

  it("tells an edit form from a delete button at one address", () => {
    const form = (method: string) => parseCurl(`curl 'https://api.acme-store.test/orders/42' --data-raw '_method=${method}'`);
    const doc = scaffoldInteraction(graph, matchCapture(graph, form("delete")).interfaces[0]!.id, form("delete"), "/orders/42");
    expect(doc).toMatchObject({ name: "POST /orders/{orderId} (_method=delete)", safety: "destructive", representation: { discriminator: { in: "body", nameOrPath: "_method", value: "delete" } } });
    const more = new Graph([...graph.all(), doc as unknown as WasmsDocument]);
    expect(matchCapture(more, form("delete")).interaction?.id).toBe(doc.id);
    expect(matchCapture(more, form("patch")).interaction?.id).not.toBe(doc.id);
    // One without a discriminator is another request, also when nothing else fits.
    const plain = { ...structuredClone(doc), id: newId("interaction"), representation: { method: "POST", path: "/orders/{orderId}" } };
    const only = new Graph([...graph.all(), plain as unknown as WasmsDocument]);
    expect(matchCapture(only, form("delete")).interaction).toBeUndefined();
    expect(matchCapture(only, parseCurl("curl 'https://api.acme-store.test/orders/42' --data-raw 'note=x'")).interaction?.id).toBe(plain.id);
  });

  it("matches a draft whose discriminator is not filled in yet as if it had none", () => {
    const note = parseCurl("curl 'https://api.acme-store.test/orders/42' --data-raw 'note=x'");
    const base = scaffoldInteraction(graph, matchCapture(graph, note).interfaces[0]!.id, note, "/orders/42");
    for (const discriminator of [{ in: "body" }, { in: "header", nameOrPath: "X-Action" }, { nameOrPath: "a", value: "b" }]) {
      const draft = { ...structuredClone(base), representation: { method: "POST", path: "/orders/{orderId}", discriminator } };
      const drafts = new Graph([...graph.all(), draft as unknown as WasmsDocument]);
      expect(matchCapture(drafts, note).interaction?.id).toBe(base.id);
      expect(matchCapture(drafts, parseCurl("curl 'https://api.acme-store.test/orders/42' --data-raw '_method=delete'")).interaction).toBeUndefined();
      // A finished Interaction at the same address wins, also when it comes later.
      const plain = { ...structuredClone(base), id: newId("interaction"), representation: { method: "POST", path: "/orders/{orderId}" } };
      for (const two of [[draft, plain], [plain, draft]]) expect(matchCapture(new Graph([...graph.all(), ...two] as unknown as WasmsDocument[]), note).interaction?.id).toBe(plain.id);
    }
  });

  it("scaffolds an Interaction with path, query and body parameters", () => {
    const req = parseCurl(`curl 'https://api.acme-store.test/carts/42/items?expand=prices' -H 'Content-Type: application/json' --data-raw '{"productId":"p-1","quantity":2}'`);
    const m = matchCapture(graph, req);
    const doc = scaffoldInteraction(graph, m.interfaces[0]!.id, req, m.path);
    const rep = doc.representation as Doc;
    expect(rep).toMatchObject({ method: "POST", path: "/carts/{cartId}/items", requestContentType: "application/json" });
    expect((rep.parameters as Doc[]).map((p) => [p.name, p.in])).toEqual([
      ["cartId", "path"],
      ["expand", "query"],
      ["productId", "body"],
      ["quantity", "body"],
    ]);
    expect(doc.safety).toBe("state-changing");
  });

  it("builds an Observation whose inputs come from the request and classifies the response", () => {
    const req = parseRequest("GET /orders/abc HTTP/1.1\nHost: api.acme-store.test\n");
    const res = parseResponse('HTTP/1.1 404 Not Found\nContent-Type: application/json\n\n{"error":"not_found"}');
    const order = graph.get(GET_ORDER) as unknown as Doc;
    const verdict = classify(graph, String(order.interfaceRef), toHarEntry(req, res));
    expect(verdict.disposition).toBe("not-found");
    const obs = observationFrom(graph, order, req, "/orders/abc", { stateRef: stateNamed("Customer B"), disposition: verdict.disposition, response: res, evidence: "sha256:ab" });
    expect(obs).toMatchObject({ name: "Customer B", disposition: "not-found", inputs: [{ parameter: "orderId", literal: "abc" }], response: { status: 404, contentType: "application/json" }, evidence: [{ ref: "sha256:ab", role: "first" }] });
    expect(proposeSignature(res)).toEqual([{ condition: "$statusCode == 404" }, { type: "regex", context: "$response.header.content-type", condition: "^application/json" }]);
  });
});

describe("evidence diff", () => {
  const exchange = (status: number, body: unknown, headers: Array<{ name: string; value: string }> = []): Exchange =>
    ({ entry: toHarEntry(parseRequest("GET / HTTP/1.1\nHost: h.test\n"), { httpVersion: "HTTP/1.1", status, statusText: "", headers, body: JSON.stringify(body) }) }) as Exchange;

  it("flattens JSON by pointer, listing containers once", () => {
    expect([...flattenJson({ a: { "b/c": [1] } }).entries()]).toEqual([
      ["/a", "{…}"],
      ["/a/b~1c", "[1]"],
      ["/a/b~1c/0", "1"],
    ]);
  });

  it("lists status, header and field differences and records field access on both Observations", () => {
    const { rows, json } = diffExchanges(exchange(200, { token: "t", n: 1 }), exchange(429, { error: "slow", n: 1 }, [{ name: "Retry-After", value: "60" }]));
    expect(json).toBe(true);
    expect(rows).toEqual(
      expect.arrayContaining([
        { section: "status", key: "status", a: "200", b: "429" },
        { section: "header", key: "retry-after", a: undefined, b: "60" },
        { section: "body", key: "/token", a: '"t"', b: undefined },
        { section: "body", key: "/n", a: "1", b: "1" },
      ]),
    );
    const [a, b] = ((graph.get(LOGIN) as unknown as Doc).observations as Doc[]).map((o) => String(o.id));
    const set = new Changeset(graph);
    recordFieldAccess(set, a!, "/token", "present");
    recordFieldAccess(set, b!, "/token", "absent");
    recordFieldAccess(set, b!, "/token", "absent");
    const obs = (set.upsert[0] as unknown as Doc).observations as Doc[];
    expect(obs[0]!.fieldAccess).toEqual({ response: [{ path: "/token", observed: "present" }] });
    expect(obs[1]!.fieldAccess).toEqual({ response: [{ path: "/token", observed: "absent" }] });
  });
});

describe("editing in the store", () => {
  const workspace = (factory: IDBFactory) => new Workspace([new BundledBackend(), new BrowserBackend(factory)]);

  async function editable(factory = new IDBFactory()) {
    const store = createExplorerStore(workspace(factory));
    const copy = await store.getState().copyApp("simple-spa");
    await store.getState().openApp(copy.slug);
    return { store, slug: copy.slug, factory };
  }

  it("refuses to edit a bundled example", async () => {
    const store = createExplorerStore(workspace(new IDBFactory()));
    await store.getState().openApp("simple-spa");
    expect(store.getState().edit("x", { upsert: [{ ...store.getState().app!.graph.get(LOGIN)!, name: "x" } as WasmsDocument], removed: [] })).toBe(false);
    expect(store.getState().unsaved.size).toBe(0);
  });

  it("undoes and redoes edits, tracks unsaved documents against the last save and saves them", async () => {
    const { store, slug, factory } = await editable();
    const s = () => store.getState();
    const events: ChangeEvent[] = [];
    s().onChange((e) => events.push(e));
    const login = s().app!.graph.get(LOGIN)!;
    expect(s().edit("Rename", { upsert: [{ ...login, name: "Sign in" } as WasmsDocument], removed: [] })).toBe(true);
    expect(s().edit("Same again", { upsert: [{ ...login, name: "Sign in" } as WasmsDocument], removed: [] })).toBe(false);
    expect([...s().unsaved]).toEqual([LOGIN]);
    s().undo();
    expect(s().app!.graph.get(LOGIN)!.name).toBe("Log in");
    expect(s().unsaved.size).toBe(0);
    s().redo();
    expect(s().app!.graph.get(LOGIN)!.name).toBe("Sign in");
    expect(events.map((e) => e.label)).toEqual(["Rename", "Undo Rename", "Redo Rename"]);

    // A schema error blocks saving until it is fixed.
    s().edit("Break", { upsert: [{ ...s().app!.graph.get(LOGIN)!, safety: "sometimes" } as unknown as WasmsDocument], removed: [] });
    expect(s().schemaErrors.get(LOGIN)?.length).toBeGreaterThan(0);
    expect(await s().save()).toBe(false);
    s().undo();
    expect(s().schemaErrors.size).toBe(0);

    expect(await s().save()).toBe(true);
    expect(s().unsaved.size).toBe(0);
    expect(events.at(-1)).toMatchObject({ kind: "saved" });

    // Saved changes are there in a new session on the same storage; discarding is undoable.
    const again = createExplorerStore(workspace(factory));
    await again.getState().openApp(slug);
    expect(again.getState().app!.graph.get(LOGIN)!.name).toBe("Sign in");
    const g = again.getState();
    g.edit("Rename", { upsert: [{ ...g.app!.graph.get(LOGIN)!, name: "Log on" } as WasmsDocument], removed: [] });
    again.getState().discard();
    expect(again.getState().app!.graph.get(LOGIN)!.name).toBe("Sign in");
    again.getState().undo();
    expect(again.getState().app!.graph.get(LOGIN)!.name).toBe("Log on");
  });

  it("renaming the open application keeps unsaved edits (review E2-B9)", async () => {
    const { store, slug } = await editable();
    const s = () => store.getState();
    s().edit("Rename", { upsert: [{ ...s().app!.graph.get(LOGIN)!, name: "Sign in" } as WasmsDocument], removed: [] });
    await s().renameApp(slug, "Renamed store");
    expect(s().app!.graph.application!.name).toBe("Renamed store");
    expect(s().app!.graph.get(LOGIN)!.name).toBe("Sign in");
    expect([...s().unsaved]).toEqual([LOGIN]);
  });

  it("passes stored evidence to other windows (review E2-B5)", async () => {
    const { store, slug, factory } = await editable();
    const events: ChangeEvent[] = [];
    store.getState().onChange((e) => events.push(e));
    const entry = toHarEntry(parseRequest("GET /me HTTP/1.1\nHost: api.acme-store.test\n"), parseResponse("HTTP/1.1 200 OK\n\n{}"));
    const { toExchange } = await import("@wasms/core");
    const exchange = await toExchange(entry);
    await store.getState().addEvidence([exchange]);
    expect(events.at(-1)).toMatchObject({ kind: "evidence", evidence: [exchange.hash] });
    const other = createExplorerStore(workspace(factory));
    await other.getState().openApp(slug);
    other.getState().applyRemote(events.at(-1)!);
    expect(other.getState().app!.evidence).toContain(exchange.hash);
  });

  it("removing a document and saving deletes it from storage; a new window receives pending changes", async () => {
    const { store, slug, factory } = await editable();
    const s = () => store.getState();
    const g = s().app!.graph;
    const finding = g.findings[0]!.id;
    const plan = planDelete(g, [finding]);
    const set = applyDelete(g, plan, { cascade: true, dependents: true, clean: true });
    s().edit("Delete", { upsert: set.upsert, removed: set.removed });
    expect(s().app!.graph.get(finding)).toBeUndefined();
    expect(s().pendingChanges()).toMatchObject({ remove: [finding] });

    const other = createExplorerStore(workspace(factory));
    await other.getState().openApp(slug);
    other.getState().applyRemote(s().pendingChanges());
    expect(other.getState().app!.graph.get(finding)).toBeUndefined();
    expect(other.getState().unsaved.has(finding)).toBe(true);

    expect(await s().save()).toBe(true);
    const reopened = createExplorerStore(workspace(factory));
    await reopened.getState().openApp(slug);
    expect(reopened.getState().app!.graph.get(finding)).toBeUndefined();
  });
});

describe("zip export", () => {
  it("writes every document, index.md and the evidence in the export layout", async () => {
    const backend = new BundledBackend();
    const loaded = await backend.loadApp("simple-spa");
    const g = new Graph(loaded.documents.map((d) => d.doc));
    const { blob, files } = await exportZip([{ graph: g, backend, slug: "simple-spa", evidence: loaded.evidence }]);
    expect(files).toContain("simple-spa/index.md");
    expect(files).toContain("simple-spa/application.json");
    expect(files.filter((f) => f.startsWith("simple-spa/evidence/"))).toHaveLength(loaded.evidence.length);
    // jsdom's Blob has no arrayBuffer(); FileReader reads it.
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(blob);
    });
    const unzipped = unzipSync(new Uint8Array(bytes));
    expect(Object.keys(unzipped).sort()).toEqual([...files].sort());
    expect(JSON.parse(strFromU8(unzipped[`simple-spa/interactions/${LOGIN}.json`]!))).toMatchObject({ id: LOGIN, name: "Log in" });
  });
});
