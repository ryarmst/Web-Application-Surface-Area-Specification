// The review status of facts, and which evidence a language model linked (ADR 0031).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toExchange, type HarEntry, type Interaction, type Observation, type Provenance, type Review, type WasmsDocument } from "@wasms/core";
import { SqliteStore, mergeChange, verifyApp, type ChangeSource, type Store } from "./index.js";

const APP = "app_01M8QEDC0000000000000000A0";
const S1 = "shp_01M8QEDC0000000000000000S1";
const SCOPE = "tgt_01M8QEDC030000000000000003";
const IFC = "ifc_01M8QEDC040000000000000004";
const STATE = "st_01M8QEDC0B000000000000000B";
const INT = "int_01M8QEDC0S000000000000000S";
const OBS = "obs_01M8QEDC150000000000000015";
const schema = (name: string) => `https://wasms.dev/schemas/0.6/core/${name}.json`;
const accepted: Review = { state: "accepted" };
const rework: Review = { state: "rework", note: "Call it Session token" };
const question: Review = { state: "question", note: "Is this the CSRF token?" };
const prov = (review?: Review, extra: Partial<Provenance> = {}): Provenance => ({ origin: "inferred", verified: false, confidence: 0.5, source: "llm", ...(review && { review }), ...extra });
const shape = (name: string, review?: Review, extra: object = {}) => ({ $schema: schema("shape"), id: S1, applicationRef: APP, name, kind: "string", provenance: prov(review), ...extra }) as unknown as WasmsDocument;
const observation = (extra: object = {}): Observation => ({ id: OBS, stateRef: STATE, disposition: "allowed", ...extra }) as unknown as Observation;
const interaction = (observations: Observation[], review?: Review, extra: object = {}) =>
  ({ $schema: schema("interaction"), id: INT, interfaceRef: IFC, name: "Get", protocol: "rest", representation: { method: "GET", path: "/orders" }, observations, provenance: prov(review), ...extra }) as unknown as WasmsDocument;

let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-review-"));
  store = await SqliteStore.open(join(dir, "store"));
  await store.createApp("app", { documents: [{ $schema: schema("application"), id: APP, name: "App", provenance: prov() } as WasmsDocument] }, { source: "manual" });
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});
const write = (source: ChangeSource, doc: WasmsDocument, options = {}) => store.apply("app", { put: [doc] }, { source }, options);
const now = async <T = { name: string; provenance: Provenance }>(id = S1) => (await store.getDocument("app", id))!.document as unknown as T;
const status = async (id = S1) => (await now(id)).provenance.review;
const refused = (p: Promise<unknown>, message: RegExp) => expect(p).rejects.toMatchObject({ code: "invalid", details: [expect.objectContaining({ errors: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(message) })]) })] });

describe("the review status of a fact", () => {
  it("a question or a comment needs its note", async () => {
    for (const state of ["question", "rework"] as const) await expect(write("manual", shape("Token", { state }))).rejects.toMatchObject({ code: "invalid" });
    expect((await write("manual", shape("Token", accepted))).changeset?.status).toBe("applied");
  });

  it("anyone may ask a question, but only a person comments or accepts", async () => {
    for (const source of ["llm", "scan"] as const) {
      await refused(write(source, shape("Token", accepted)), /accepted; only a person/);
      await refused(write(source, shape("Token", rework)), /rework; only a person/);
    }
    expect((await write("llm", shape("Token", question))).changeset?.status).toBe("applied");
    await refused(write("llm", shape("Token", accepted)), /only a person/);
    await write("explorer", shape("Token", accepted));
    expect(await status()).toEqual(accepted);
  });

  it("asking a question about a verified fact changes nothing in it, so it does not wait", async () => {
    await write("manual", shape("Token", undefined, { provenance: prov(undefined, { verified: true }) }));
    expect((await write("llm", shape("Token", undefined, { provenance: prov(question, { verified: true }) }))).changeset?.status).toBe("applied");
  });

  it("a person who comments does not become the author, so the model can do what was asked", async () => {
    await write("llm", shape("Token"));
    await write("explorer", shape("Token", rework));
    await refused(write("llm", shape("Token")), /make the change, or ask/);
    expect((await write("llm", shape("Session token", rework))).changeset?.status).toBe("applied");
    expect(await now()).toMatchObject({ name: "Session token" });
    expect(await status()).toBeUndefined();
    await write("explorer", shape("Session token", rework));
    expect((await write("llm", shape("Session token", question))).changeset?.status).toBe("applied");
  });

  it("an accepted fact is held like one that a person wrote, and a model cannot withdraw the acceptance", async () => {
    await write("llm", shape("Token"));
    await write("explorer", shape("Token", accepted));
    await refused(write("llm", shape("Token")), /cannot take that back/);
    await refused(write("llm", shape("Token", question)), /cannot take that back/);
    const held = await write("llm", shape("Other", accepted));
    expect(held).toMatchObject({ changeset: { status: "pending" }, held: [{ id: S1, reason: "accepted" }] });
    expect(await now()).toMatchObject({ name: "Token", provenance: { review: accepted } });
    await store.acceptChangeset(held.changeset!.id);
    expect(await now()).toMatchObject({ name: "Other" });
    expect(await status()).toBeUndefined();
    // The person agreed to that version, so it is still theirs.
    expect((await write("llm", shape("Third"))).changeset?.status).toBe("pending");
  });

  it("an import or a scan that changes what the fact says clears the acceptance, but leaves questions and comments", async () => {
    for (const source of ["import", "scan"] as const) {
      await write("explorer", shape("Token", accepted));
      // Evidence, provenance and what the importer keeps for itself say nothing about the application.
      const bookkeeping = { extensions: { "x-wasms-import": { a: 1 } }, provenance: prov(accepted, { confidence: 0.9, evidence: [`sha256:${"a".repeat(64)}`] }) };
      await write(source, shape("Token", accepted, bookkeeping));
      expect(await status(), source).toEqual(accepted);
      await write(source, shape(`By ${source}`, accepted));
      expect(await status(), source).toBeUndefined();
      for (const open of [question, rework]) {
        await write("explorer", shape("Token", open));
        await write(source, shape(`By ${source}`, open));
        expect(await status(), source).toEqual(open);
      }
    }
  });

  it("another exchange as evidence does not clear the acceptance of an Observation", async () => {
    const link = (hex: string) => [{ ref: `sha256:${hex.repeat(64)}` }];
    await write("explorer", interaction([observation({ evidence: link("a"), provenance: prov(accepted) })]));
    const review = async () => (await now<Interaction>(INT)).observations![0]!.provenance!.review;
    await write("import", interaction([observation({ evidence: link("b"), provenance: prov(accepted) })]));
    expect(await review()).toEqual(accepted);
    await write("import", interaction([observation({ evidence: link("b"), disposition: "denied", provenance: prov(accepted) })]));
    expect(await review()).toBeUndefined();
  });

  it("accepting an Interaction covers the Observations that have no provenance of their own", async () => {
    await write("llm", interaction([observation()]));
    await write("explorer", interaction([observation()], accepted));
    expect(await write("llm", interaction([observation({ disposition: "denied" })], accepted))).toMatchObject({ changeset: { status: "pending" }, held: [{ id: OBS, reason: "accepted" }] });
    // Nor can a model leave the acceptance behind by writing the provenance out.
    await refused(write("llm", interaction([observation({ provenance: prov() })], accepted)), /cannot take that back/);
    await refused(write("llm", interaction([observation(), observation({ id: OBS.replace(/15$/, "16") })], accepted)), /only a person/);
  });

  it("an Observation that changes under an accepted Interaction loses the acceptance, and nothing else does", async () => {
    const other = OBS.replace(/15$/, "16");
    const both = (disposition: string) => interaction([observation({ disposition }), observation({ id: other, disposition: "denied" })], accepted);
    for (const source of ["import", "scan", "llm"] as const) {
      await write("explorer", both("allowed"));
      const { changeset } = await write(source, both("error"));
      if (source === "llm") await store.acceptChangeset(changeset!.id);
      const doc = await now<Interaction>(INT);
      expect(doc.provenance!.review, source).toEqual(accepted);
      expect(doc.observations![0], source).toMatchObject({ disposition: "error", provenance: prov() });
      expect(doc.observations![0]!.provenance, source).not.toHaveProperty("review");
      expect(doc.observations![1], source).not.toHaveProperty("provenance");
    }
  });

  it("a review made while a change to another fact waits is kept when that change is accepted", async () => {
    const own = (extra: object, review?: Review) => observation({ ...extra, provenance: prov(review) });
    await write("llm", interaction([own({})]));
    const waiting = await write("llm", interaction([own({})], undefined, { name: "Renamed" }), { pending: true });
    await write("explorer", interaction([own({}, accepted)]));
    expect((await store.acceptChangeset(waiting.changeset!.id)).conflicts).toEqual([]);
    expect(await now<Interaction>(INT)).toMatchObject({ name: "Renamed", observations: [{ provenance: { review: accepted } }] });
  });
});

describe("the State name of an exchange", () => {
  const entry = { startedDateTime: "2026-01-01T00:00:00Z", request: { method: "GET", url: "https://a.test/orders", headers: [] }, response: { status: 200, headers: [], content: { text: "" } } } as unknown as HarEntry;

  it("is one application's own, and not part of the hash", async () => {
    const [named, plain] = [await toExchange(entry, { state: "Bob" }), await toExchange(entry)];
    expect(named.hash).toBe(plain.hash);
    await store.createApp("other", { documents: [{ $schema: schema("application"), id: APP, name: "Other", provenance: prov() } as WasmsDocument], exchanges: [plain] }, { source: "manual" });
    await store.putExchange("app", named);
    expect((await store.getExchange("app", named.hash))!.state).toBe("Bob");
    expect(await store.getExchange("other", named.hash)).not.toHaveProperty("state");
    expect(await readFile(join(dir, "store", "evidence", `${named.hash.slice(7)}.json`), "utf8")).not.toContain("Bob");
    // An import without names takes nothing away.
    await store.putExchange("app", plain);
    expect((await store.getExchange("app", named.hash))!.state).toBe("Bob");
  });
});

describe("evidence that a language model linked", () => {
  const exchanges = () => Promise.all([1, 2].map((n) => toExchange({ startedDateTime: "2026-01-01T00:00:00Z", request: { method: "GET", url: `https://a.test/orders?n=${n}`, headers: [] }, response: { status: 200, headers: [], content: { text: "" } } } as unknown as HarEntry)));
  const setup = async () => {
    const [a, b] = await exchanges();
    for (const e of [a!, b!]) await store.putExchange("app", e);
    await store.apply("app", { put: [
      { $schema: schema("target-scope"), id: SCOPE, applicationRef: APP, name: "a.test", baseUrl: "https://a.test", urlRegex: "^https://a", provenance: prov() },
      { $schema: schema("interface"), id: IFC, applicationRef: APP, targetScopeRef: SCOPE, name: "API", protocol: "rest", provenance: prov() },
      { $schema: schema("state"), id: STATE, applicationRef: APP, name: "Bob", provenance: prov() },
    ] as unknown as WasmsDocument[] }, { source: "import" });
    return [a!.hash, b!.hash] as const;
  };
  const seen = (refs: string[], extra: object = {}) => interaction([observation({ response: { status: 200 }, evidence: refs.map((ref) => ({ ref })), provenance: prov(undefined, { origin: "documented", source: "spec" }), ...extra })]);
  const verified = async () => (await verifyApp(store, "app", { dryRun: true })).report;

  it("does not verify the Observation, and one that anyone else links later does", async () => {
    const [a, b] = await setup();
    await write("llm", seen([a]));
    expect(await verified()).toMatchObject({ verified: [], selfRecorded: [{ id: OBS, verified: false, linkedByModel: true }] });
    await write("scan", seen([a, b]));
    expect((await verified()).verified.map((f) => f.id)).toEqual([OBS]);
    expect((await verified()).selfRecorded).toEqual([]);
  });

  it("nor does one that was linked before a model changed the result or the request", async () => {
    const [a] = await setup();
    await write("import", seen([a], { disposition: "denied" }));
    expect((await verified()).verified).toHaveLength(1);
    await write("llm", seen([a], { disposition: "allowed" }));
    expect(await verified()).toMatchObject({ verified: [], selfRecorded: [{ linkedByModel: true }] });
    // Its description says nothing about the result.
    await write("import", seen([a], { disposition: "denied" }));
    await write("llm", seen([a], { disposition: "denied", description: "The list" }));
    expect((await verified()).verified).toHaveLength(1);
    await write("llm", { ...seen([a], { disposition: "denied" }), representation: { method: "GET", path: "/{other}" } } as unknown as WasmsDocument);
    expect((await verified()).verified).toEqual([]);
  });
});

describe("two changes to the mapping decisions of one Target Scope", () => {
  const scope = (notes: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ $schema: "https://wasms.dev/schemas/0.6/core/target-scope.json", id: "tgt_01M8QEDC0000000000000000B1", name: "host", ...more, ...(Object.keys(notes).length && { extensions: { "x-wasms-import": notes } }) }) as unknown as WasmsDocument;
  const [a, b, c] = ["/a/{x}", "/b/{x}", "/c/{x}"].map((path) => ({ path }));

  it("are both kept, removals and other members too", () => {
    const base = scope({ templates: [a], pathWords: { "/z": ["one"] } });
    expect(mergeChange(base, scope({ templates: [a, b], pathWords: { "/z": ["one", "two"] } }), scope({ templates: [c], skip: [{ path: "/s", reason: "r" }], pathWords: { "/z": ["one"], "/y": ["q"] } }, { description: "New" }))).toEqual(
      scope({ templates: [c, b], skip: [{ path: "/s", reason: "r" }], pathWords: { "/z": ["one", "two"], "/y": ["q"] } }, { description: "New" }),
    );
    expect(mergeChange(scope({}), scope({ templates: [a] }), scope({ skip: [{ path: "/s", reason: "r" }] }))).toEqual(scope({ templates: [a], skip: [{ path: "/s", reason: "r" }] }));
  });

  it("conflict when both decide the same requests, or change the rest", () => {
    const base = scope({ templates: [a] });
    expect(mergeChange(base, scope({ templates: [{ ...a, except: ["new"] }] }), scope({ templates: [{ ...a, except: ["old"] }] }))).toBeUndefined();
    expect(mergeChange(base, scope({ templates: [] }), scope({ templates: [{ ...a, except: ["old"] }] }))).toBeUndefined();
    expect(mergeChange(base, scope({ templates: [a, b] }, { description: "Mine" }), scope({ templates: [a, c] }, { description: "Theirs" }))).toBeUndefined();
  });
});
