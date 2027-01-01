// Accepting, rejecting and editing parts of a changeset that waits (ADR 0030).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Interaction, Observation, Provenance, WasmsDocument } from "@wasms/core";
import { SqliteStore, factsOfChange, type ChangeMeta, type Store } from "./index.js";

const schema = (name: string) => `https://wasms.dev/schemas/0.6/core/${name}.json`;
const id = (prefix: string, n: number) => `${prefix}_01M8QEDC00000000000000${String(n).padStart(4, "0")}`;
const APP = id("app", 1);
const [INT, A, B, C] = [id("int", 1), id("obs", 1), id("obs", 2), id("obs", 3)];
const ME: ChangeMeta = { source: "explorer", actor: "ryan" };
const MODEL: ChangeMeta = { source: "llm", actor: "model", tool: "wasms mcp", message: "Map the orders" };
const prov = (extra: Partial<Provenance> = {}): Provenance => ({ origin: "inferred", verified: false, confidence: 0.5, source: "llm", ...extra });
const shape = (n: number, name = `Shape ${n}`) => ({ $schema: schema("shape"), id: id("shp", n), applicationRef: APP, name, kind: "string", provenance: prov() }) as unknown as WasmsDocument;
const obs = (o: string, extra: object = {}): Observation => ({ id: o, stateRef: id("st", 1), disposition: "allowed", ...extra }) as unknown as Observation;
const interaction = (observations: Observation[], extra: object = {}) =>
  ({ $schema: schema("interaction"), id: INT, interfaceRef: id("ifc", 1), name: "Get", protocol: "rest", representation: { method: "GET", path: "/orders" }, observations, provenance: prov(), ...extra }) as unknown as WasmsDocument;

let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-decide-"));
  store = await SqliteStore.open(join(dir, "store"));
  await store.createApp("app", { documents: [{ $schema: schema("application"), id: APP, name: "App", provenance: prov() } as WasmsDocument] }, { source: "manual" });
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});
const queue = async (put: WasmsDocument[], del: string[] = []) => (await store.apply("app", { put, delete: del }, MODEL, { pending: true })).changeset!.id;
const write = (doc: WasmsDocument, meta = ME) => store.apply("app", { put: [doc] }, meta);
const now = async <T = Interaction>(doc = INT) => (await store.getDocument("app", doc))?.document as unknown as T;
const results = async () => (await now())?.observations?.map((o) => [o.id, o.disposition]);
const ids = async (changeset?: { id: string }) => (await store.getChangeset(changeset!.id))!.changes.map((c) => c.id);
const body = async (changeset: string) => (await store.getChangeset(changeset))!.changes[0]!.document as unknown as Interaction;

describe("deciding about parts of a pending changeset", () => {
  it("accepts 28 of 30 objects, one of them changed, rejects one and leaves one waiting", async () => {
    const all = Array.from({ length: 30 }, (_, n) => shape(n + 1));
    const chg = await queue(all);
    const decisions = Object.fromEntries(all.slice(0, 29).map((d, n) => [d.id, n === 28 ? "reject" : "accept"] as const));
    const result = await store.decideChangeset(chg, decisions, ME, { edits: [shape(1, "Order id")] });
    expect(result).toMatchObject({
      changeset: { status: "applied", source: "llm", actor: "model", tool: "wasms mcp", message: "Map the orders", counts: { put: 28 } },
      edited: { status: "applied", source: "explorer", actor: "ryan", message: "Edited while accepting: Map the orders", counts: { put: 1 } },
      rejected: { status: "rejected", source: "llm", counts: { put: 1 } },
      waiting: { id: chg, status: "pending", counts: { put: 1 } },
      conflicts: [],
    });
    expect(await ids(result.waiting)).toEqual([all[29]!.id]);
    expect(await ids(result.rejected)).toEqual([all[28]!.id]);
    expect(await store.listDocuments("app")).toHaveLength(29);
    // The history shows what the model proposed and what the person made of it.
    expect((await store.history("app", all[0]!.id)).map((r) => [r.source, (r.document as { name: string }).name])).toEqual([["explorer", "Order id"], ["llm", "Shape 1"]]);
    // So the edited fact is the person's, and the others are not.
    expect((await write(shape(1, "X"), MODEL)).changeset?.status).toBe("pending");
    expect((await write(shape(2, "X"), MODEL)).changeset?.status).toBe("applied");
  });

  it("keeps the id with what still waits, then with what was accepted, then with what was rejected", async () => {
    const chg = await queue([shape(1), shape(2), shape(3)]);
    const first = await store.decideChangeset(chg, { [shape(1).id]: "accept" }, ME);
    expect([first.changeset!.id === chg, first.waiting!.id]).toEqual([false, chg]);
    const last = await store.decideChangeset(chg, { [shape(2).id]: "reject", [shape(3).id]: "accept" }, ME);
    expect([last.changeset!.id, last.rejected!.id === chg, last.waiting]).toEqual([chg, false, undefined]);
    await expect(store.decideChangeset(chg, {}, ME)).rejects.toMatchObject({ code: "state" });
    const other = await queue([shape(4)]);
    expect((await store.decideChangeset(other, { [shape(4).id]: "reject" }, ME)).rejected!.id).toBe(other);
    expect((await store.getApp("app"))!.counts.pending).toBe(0);
  });

  it("decides about one Observation of a new Interaction, and the rest is a change to what was accepted", async () => {
    const chg = await queue([interaction([obs(A), obs(B, { disposition: "denied" }), obs(C)])]);
    const result = await store.decideChangeset(chg, { [INT]: { [INT]: "accept", [A]: "accept", [B]: "reject" } }, ME);
    expect(await results()).toEqual([[A, "allowed"]]);
    const facts = async (c: { id: string }) => {
      const [change] = (await store.getChangeset(c.id))!.changes;
      const base = (await store.documentAt("app", INT, change!.baseRevision)) ?? null;
      return [...factsOfChange(base, change!.document ?? null)];
    };
    expect([await facts(result.rejected!), await facts(result.waiting!)]).toEqual([[B], [C]]);
    await store.acceptChangeset(chg);
    expect(await results()).toEqual([[A, "allowed"], [C, "allowed"]]);
  });

  it("rejects an Observation of a new Interaction that still waits", async () => {
    const chg = await queue([interaction([obs(A), obs(B)])]);
    const result = await store.decideChangeset(chg, { [INT]: { [B]: "reject" } }, ME);
    expect([(await body(result.rejected!.id)).observations, (await body(chg)).observations]).toMatchObject([[{ id: B }], [{ id: A }]]);
    await store.acceptChangeset(chg);
    expect(await results()).toEqual([[A, "allowed"]]);
  });

  it("refuses an Observation without its new Interaction, and what is not in the changeset", async () => {
    const chg = await queue([interaction([obs(A), obs(B)])]);
    const refuse = (decisions: Parameters<Store["decideChangeset"]>[1], edits?: WasmsDocument[]) => expect(store.decideChangeset(chg, decisions, ME, { edits })).rejects.toMatchObject({ code: "invalid" });
    await refuse({ [INT]: { [A]: "accept" } });
    await refuse({ [INT]: { [INT]: "reject", [A]: "reject" } });
    await refuse({ [INT]: { [C]: "accept" } });
    await refuse({ [shape(1).id]: "accept" });
    await refuse({ [INT]: "reject" }, [interaction([])]);
    expect([await now(), (await store.getChangeset(chg))!.changeset.status]).toEqual([undefined, "pending"]);
  });

  it("splits a change to an Interaction, whose Observations keep the provenance they inherit", async () => {
    await write(interaction([obs(A), obs(B)], { provenance: prov({ origin: "observed", verified: true, source: "wasms import har" }) }));
    const chg = await queue([interaction([obs(A, { disposition: "denied" }), obs(C)], { name: "List orders" })]);
    await store.decideChangeset(chg, { [INT]: { [A]: "accept", [C]: "accept" } }, ME);
    const half = await now();
    expect(half).toMatchObject({ name: "Get", provenance: { verified: true } });
    expect(half.observations).toMatchObject([{ id: A, disposition: "denied", provenance: { verified: false, source: "llm" } }, { id: B }, { id: C, provenance: { verified: false } }]);
    expect(half.observations![1]!.provenance).toBeUndefined();
    // The Interaction itself now, without the removal of B.
    const rest = await store.decideChangeset(chg, { [INT]: { [INT]: "accept", [B]: "reject" } }, ME);
    expect(rest.conflicts).toEqual([]);
    const whole = await now();
    expect(whole).toMatchObject({ name: "List orders", provenance: { verified: false } });
    expect(whole.observations!.find((o) => o.id === B)?.provenance).toMatchObject({ verified: true, source: "wasms import har" });
    expect(whole.observations).toHaveLength(3);
  });

  it("accepting in parts gives what accepting at once gives", async () => {
    const before = interaction([obs(A), obs(B)], { description: "Old" });
    const after = interaction([obs(B, { disposition: "denied" }), obs(C)], { description: "New" });
    await write(before);
    const chg = await queue([after]);
    for (const fact of [B, INT, A, C]) expect((await store.decideChangeset(chg, { [INT]: { [fact]: "accept" } }, ME)).conflicts).toEqual([]);
    expect(await now()).toEqual(after);
    expect((await store.getChangeset(chg))!.changeset.status).toBe("applied");
  });

  it("reports a conflict only for the part that somebody else changed, and a forced one replaces only that", async () => {
    await write(interaction([obs(A), obs(B)]));
    const chg = await queue([interaction([obs(A, { disposition: "denied" }), obs(B, { disposition: "denied" })])]);
    await write(interaction([obs(A, { disposition: "error" }), obs(B)], { name: "Mine" }));
    expect((await store.decideChangeset(chg, { [INT]: { [B]: "accept" } }, ME)).conflicts).toEqual([]);
    const refused = await store.decideChangeset(chg, { [INT]: "accept" }, ME);
    expect(refused).toEqual({ conflicts: [{ id: INT, expected: 1, current: 3 }] });
    expect((await store.decideChangeset(chg, { [INT]: "accept" }, ME, { force: true })).changeset).toMatchObject({ id: chg, status: "applied" });
    expect(await now()).toMatchObject({ name: "Mine", observations: [{ id: A, disposition: "denied" }, { id: B, disposition: "denied" }] });
  });

  it("decides about a deletion as a whole", async () => {
    await write(shape(1));
    await write(interaction([obs(A)]));
    const chg = await queue([], [shape(1).id, INT]);
    const result = await store.decideChangeset(chg, { [INT]: "reject", [shape(1).id]: "accept" }, ME);
    expect(result).toMatchObject({ changeset: { counts: { put: 0, deleted: 1 } }, rejected: { counts: { deleted: 1 } } });
    expect([await now(shape(1).id), (await now())?.id]).toEqual([undefined, INT]);
  });

  it("an edit keeps to what was accepted", async () => {
    const proposed = [obs(A), obs(B)];
    const chg = await queue([interaction(proposed)]);
    await store.decideChangeset(chg, { [INT]: { [INT]: "accept", [A]: "accept", [B]: "reject" } }, ME, { edits: [interaction([obs(A, { disposition: "denied" }), obs(B)], { name: "Orders" })] });
    expect(await now()).toMatchObject({ name: "Orders", observations: [{ id: A, disposition: "denied" }] });
    // One that changes the rejected part is refused, and nothing is decided.
    const again = await queue([interaction([obs(A, { disposition: "error" }), obs(C)], { name: "Orders" })]);
    const edit = [interaction([obs(A, { disposition: "error" }), obs(C, { disposition: "error" })], { name: "Orders" })];
    await expect(store.decideChangeset(again, { [INT]: { [A]: "accept", [C]: "reject" } }, ME, { edits: edit })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.decideChangeset(again, { [INT]: "accept" }, ME, { edits: [{ ...edit[0]!, name: 1 } as unknown as WasmsDocument] })).rejects.toMatchObject({ code: "invalid" });
    expect([(await results())!.length, (await store.getChangeset(again))!.changeset.status]).toEqual([1, "pending"]);
  });

  it("only what still waits goes on holding its exchanges", async () => {
    const linked = (o: string, c: string) => obs(o, { evidence: [{ ref: `sha256:${c.repeat(64)}` }] });
    const chg = await queue([interaction([linked(A, "a"), linked(B, "b"), linked(C, "c")])]);
    await store.decideChangeset(chg, { [INT]: { [INT]: "accept", [A]: "accept", [B]: "reject" } }, ME);
    const held = async (c: string) => (await store.listEvidenceLinks("app", `sha256:${c.repeat(64)}`)).map((l) => l.pending ?? "").sort();
    expect([await held("a"), await held("b"), await held("c")]).toEqual([["", chg], [], [chg]]);
    expect((await body(chg)).observations).toHaveLength(2);
  });
});
