import { Graph, type Interaction, type WasmsDocument } from "@wasms/core";
import { describe, expect, it } from "vitest";
import type { ChangeDetail } from "../../backends/types";
import { decisionOf, edit, factsOf, groupsOf, itemsOf, lineText, mark, markAll, missing, NO_DRAFT, proposedGraph, prune, summaryOf, tally, verdictOf, type Draft, type Item } from "./model";

const id = (prefix: string, n: number) => `${prefix}_01M8QEDC00000000000000${String(n).padStart(4, "0")}`;
const provenance = { origin: "observed", verified: false, confidence: 0.6, source: "wasms import har" };
const [INT, A, B] = [id("int", 1), id("obs", 1), id("obs", 2)];
const state = (n: number, name: string) => ({ $schema: "state", id: id("st", n), applicationRef: id("app", 1), name, provenance }) as unknown as WasmsDocument;
const shape = (n: number) => ({ $schema: "shape", id: id("shp", n), applicationRef: id("app", 1), name: `Shape ${n}`, kind: "string", provenance }) as unknown as WasmsDocument;
const obs = (o: string, n: number, disposition: string, extra: object = {}) => ({ id: o, stateRef: id("st", n), disposition, response: { status: 200 }, ...extra });
const orders = (observations: object[], extra: object = {}) =>
  ({ $schema: "interaction", id: INT, interfaceRef: id("ifc", 1), name: "Orders", protocol: "rest", representation: { method: "POST", path: "/orders", parameters: [{ name: "orderId", in: "query", shape: { kind: "string" } }] }, observations, provenance, ...extra }) as unknown as WasmsDocument;
const evidence = (...list: string[]) => ({ evidence: list.map((c) => ({ ref: `sha256:${c.repeat(64)}` })) });
const change = (before: WasmsDocument | null, document: WasmsDocument | undefined, facts: string[] = [(document ?? before)!.id]): ChangeDetail => ({ id: (document ?? before)!.id, baseRevision: before ? 1 : 0, currentRevision: before ? 1 : 0, before, facts, ...(document && { document }) });

const MODEL = [state(1, "Customer A"), state(2, "Customer B")];
function open(changes: ChangeDetail[], edits: Draft["edits"] = {}, model = MODEL) {
  const graph = proposedGraph(new Graph([...model, ...changes.flatMap((c) => (c.before ? [c.before] : []))].map((doc) => ({ doc }))), changes, edits);
  const items = itemsOf(graph, changes, edits);
  return { graph, items, item: items[0]! };
}
const loud = (item: Item) => [...(item.own?.lines ?? []), ...item.results.flatMap((r) => r.lines)].filter((l) => !l.quiet).map(lineText);

describe("what a changeset does, in the model's own terms", () => {
  it("names who got what in a new Interaction", () => {
    const { graph, items, item } = open([change(null, orders([obs(A, 1, "allowed"), obs(B, 2, "denied")]), [INT, A, B])]);
    expect(summaryOf(graph, item)).toBe("✓ Customer A, ✕ Customer B");
    expect(tally(items)).toEqual([{ kind: "New", text: "1 Interaction, 2 Observations" }]);
  });

  it("says what changed in a parameter, and never shows a hash", () => {
    const before = orders([obs(A, 1, "allowed", evidence("a"))]);
    const after = orders([obs(A, 1, "denied", evidence("a", "b")), obs(B, 2, "denied")], { representation: { method: "POST", path: "/orders", parameters: [{ name: "orderId", in: "query", shape: { kind: "string", format: "uuid" } }, { name: "page", in: "query" }] } });
    const { graph, item } = open([change(before, after, [INT, A, B])]);
    expect(loud(item)).toEqual(["Parameter orderId shape format: uuid", "Parameter: page, in query", "Disposition: allowed → denied"]);
    expect(item.results[0]!.lines.find((l) => l.quiet)).toMatchObject({ label: "Evidence", now: "1 exchange" });
    expect(summaryOf(graph, item)).toBe("Parameter orderId shape format: uuid; Parameter: page, in query; Customer A: Disposition: allowed → denied; new ✕ Customer B");
    expect(JSON.stringify([item.own, item.results])).not.toContain("sha256");
  });

  it("folds away what only gained evidence", () => {
    const { graph, items, item } = open([change(orders([obs(A, 1, "allowed", evidence("a"))]), orders([obs(A, 1, "allowed", evidence("a", "b"))]), [A]), change(null, shape(1))]);
    expect(item.quiet).toBe(true);
    expect(summaryOf(graph, item)).toBe("Customer A: Evidence: 1 exchange");
    expect(tally(items)).toEqual([{ kind: "New", text: "1 Shape" }, { kind: "New evidence only", text: "1 Observation" }]);
    expect(groupsOf(items).map((g) => g.title)).toEqual(["Shape", "New evidence only"]);
  });

  it("shows mapping decisions, but folds the importers' own notes", () => {
    const scope = (notes: object) => ({ $schema: "target-scope", id: id("tgt", 1), applicationRef: id("app", 1), name: "API", provenance, extensions: { "x-wasms-import": notes } }) as unknown as WasmsDocument;
    const { item } = open([change(scope({ sessionHashes: ["x"] }), scope({ sessionHashes: ["x", "y"], skip: [{ path: "/health", reason: "no function" }] }))]);
    expect(loud(item)).toEqual(["Mapping skip: path /health, reason no function"]);
  });

  it("says which rule of intended access changed, without who wrote it", () => {
    const rule = (access: string, extra: object = {}) => ({ stateRefs: [id("st", 1)], access, provenance: { ...provenance, ...extra } });
    const { item } = open([change(orders([], { intendedAccess: [rule("allowed")] }), orders([], { intendedAccess: [rule("allowed", { verified: true }), rule("denied")] }))]);
    expect(loud(item)).toEqual(["Intended access states Customer A, access allowed provenance verified: false → true", "Intended access: states Customer A, access denied"]);
  });

  it("gives each type one line in a large changeset", () => {
    const groups = groupsOf(open([...Array.from({ length: 20 }, (_, n) => change(null, shape(n + 1))), change(null, orders([]))]).items);
    expect(groups.map((g) => [g.key, g.folded])).toEqual([["shape", true], ["interaction", false]]);
  });

  it("an Observation that only inherits a change goes with its Interaction", () => {
    const { items, item } = open([change(orders([obs(A, 1, "allowed")]), orders([obs(A, 1, "allowed")], { provenance: { ...provenance, verified: true } }), [INT, A])]);
    expect([item.follow, factsOf(item)]).toEqual([[A], [INT]]);
    expect(decisionOf(mark(NO_DRAFT, item, "reject"), items).decisions).toEqual({ [INT]: { [INT]: "reject", [A]: "reject" } });
  });
});

describe("the marks on a changeset", () => {
  const fresh = () => open([change(null, orders([obs(A, 1, "allowed"), obs(B, 2, "denied")]), [INT, A, B]), change(null, shape(1))]);

  it("the same mark again takes it off, and a whole object leaves what was decided in it", () => {
    const { item } = fresh();
    const one = mark(NO_DRAFT, item, "reject", B);
    expect(mark(one, item, "reject", B)).toEqual(NO_DRAFT);
    const rest = mark(one, item, "accept");
    expect(rest.marks[INT]).toEqual({ [INT]: "accept", [A]: "accept", [B]: "reject" });
    expect(verdictOf(rest, item)).toBe("part");
    expect(mark(mark(NO_DRAFT, item, "accept"), item, "accept")).toEqual(NO_DRAFT);
  });

  it("a new Interaction and its Observations stay possible together", () => {
    const { item } = fresh();
    expect(mark(NO_DRAFT, item, "accept", A).marks[INT]).toEqual({ [INT]: "accept", [A]: "accept" });
    expect(mark(mark(NO_DRAFT, item, "accept", A), item, "reject").marks[INT]).toEqual({ [INT]: "reject", [A]: "reject", [B]: "reject" });
    expect(mark(mark(NO_DRAFT, item, "reject"), item, "accept", B).marks[INT]).toEqual({ [INT]: "accept", [B]: "accept" });
    expect(mark(mark(NO_DRAFT, item, "reject"), item, "reject", B).marks[INT]).toBeUndefined();
  });

  it("decides about the rest without touching the marks", () => {
    const { items, item } = fresh();
    const draft = mark(NO_DRAFT, item, "reject", B);
    expect(decisionOf(draft, items)).toEqual({ decisions: { [INT]: { [B]: "reject" } }, edits: [] });
    expect(decisionOf(draft, items, "accept").decisions).toEqual({ [INT]: { [INT]: "accept", [A]: "accept", [B]: "reject" }, [id("shp", 1)]: { [id("shp", 1)]: "accept" } });
    expect(Object.keys(markAll(NO_DRAFT, items, "accept").marks)).toHaveLength(2);
    expect(markAll(markAll(NO_DRAFT, items, "accept"), items, "accept")).toEqual(NO_DRAFT);
  });

  it("an edit accepts what it changes, and is sent without what was rejected", () => {
    const { items, item } = fresh();
    const edited = orders([obs(A, 1, "denied"), obs(B, 2, "error")], { name: "Place an order" });
    let draft = edit(NO_DRAFT, item, A, edited);
    expect(draft.marks[INT]).toEqual({ [INT]: "accept", [A]: "accept" });
    draft = mark(draft, item, "reject", B);
    const { edits } = decisionOf(draft, items);
    expect((edits[0] as Interaction).observations!.map((o) => o.disposition)).toEqual(["denied", "denied"]);
    expect(edits[0]).toMatchObject({ name: "Place an order" });
    expect(decisionOf(mark(draft, item, "reject"), items).edits).toEqual([]);
    expect(edit(draft, item, A, item.change.document!).edits).toEqual({});
  });

  it("points out what an accepted object refers to and would miss", () => {
    const changes = [change(null, state(3, "Support")), change(null, orders([obs(A, 3, "allowed")]), [INT, A])];
    const { graph, items } = open(changes);
    const accepted = mark(NO_DRAFT, items[1]!, "accept");
    expect(missing(graph, accepted, items).map((i) => i.id)).toEqual([id("st", 3)]);
    expect(missing(graph, mark(accepted, items[0]!, "accept"), items)).toEqual([]);
    expect(missing(graph, mark(accepted, items[1]!, "reject", A), items)).toEqual([]);
  });

  it("forgets marks on what somebody else decided about", () => {
    const { items, item } = fresh();
    const draft = markAll(NO_DRAFT, items, "accept");
    const left = open([change(null, orders([obs(A, 1, "allowed")]), [INT, A])]).items;
    expect(prune(draft, left).marks).toEqual({ [INT]: { [INT]: "accept", [A]: "accept" } });
    expect(item.id).toBe(INT);
  });
});
