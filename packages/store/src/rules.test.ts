import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEvidence, loadFolder } from "@wasms/core/node";
import type { Interaction, Provenance, WasmsDocument } from "@wasms/core";
import { SqliteStore, StoreError, checkWriteRules, importFolder, reviewOf, verifyApp, type ChangeSource, type Store } from "./index.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const APP = "app_01M8QEDC0000000000000000A0";
const LOGIN = "int_01M8QEDC0S000000000000000S";

const prov = (verified: boolean, extra: Partial<Provenance> = {}): Provenance => ({ origin: "inferred", verified, confidence: 0.5, source: "llm", ...extra });
const application = { $schema: "https://wasms.dev/schemas/0.6/core/application.json", id: APP, name: "Rules", provenance: prov(false, { origin: "manual", source: "test" }) } as WasmsDocument;
const shape = (id: string, verified: boolean, name = "Token") =>
  ({ $schema: "https://wasms.dev/schemas/0.6/core/shape.json", id, applicationRef: APP, name, kind: "string", provenance: prov(verified) }) as unknown as WasmsDocument;
const S1 = "shp_01M8QEDC0000000000000000S1";

let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-rules-"));
  store = await SqliteStore.open(join(dir, "store"));
  await store.createApp("rules", { documents: [application] }, { source: "manual" });
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const write = (source: ChangeSource, ...docs: WasmsDocument[]) => store.apply("rules", { put: docs }, { source, actor: "test" });
const refused = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(StoreError);
  expect((err as StoreError).message).toMatch(/provenance write rules/);
  return err as StoreError;
};

describe("provenance write rules", () => {
  it("an llm write never creates or leaves a fact verified", async () => {
    const err = await refused(write("llm", shape(S1, true)));
    expect(err.details).toEqual([{ id: S1, errors: [{ path: "", message: "a language-model write creates it as verified; set provenance.verified to false" }] }]);
    expect(await store.getDocument("rules", S1)).toBeUndefined();
    await write("llm", shape(S1, false));
    // Marking its own fact verified, or changing a verified fact and leaving it verified, are refused.
    await refused(write("llm", shape(S1, true)));
    await write("manual", shape(S1, true));
    await refused(write("llm", shape(S1, true, "Renamed")));
    // Unverified, the change is allowed, but it waits for a person (see "the review rule").
    expect((await write("llm", shape(S1, false, "Renamed"))).changeset?.status).toBe("pending");
    expect((await store.getDocument("rules", S1))!.document).toMatchObject({ name: "Token", provenance: { verified: true } });
  });

  it("an llm write may leave a verified fact alone while it changes another in the same document", () => {
    const base = {
      $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
      id: LOGIN,
      interfaceRef: "ifc_01M8QEDC040000000000000004",
      name: "Log in",
      protocol: "rest",
      representation: { method: "POST", path: "/auth/login" },
      provenance: { origin: "observed", verified: true, confidence: 0.9, source: "wasms import har" },
      observations: [{ id: "obs_01M8QEDC150000000000000015", stateRef: "st_01M8QEDC0B000000000000000B", disposition: "allowed" }],
    } as unknown as Interaction;
    // A new Observation that inherits verified: true is a verified fact the model created.
    const added = structuredClone(base);
    added.observations!.push({ id: "obs_01M8QEDC160000000000000016", stateRef: "st_01M8QEDC0B000000000000000B", disposition: "denied" });
    expect(checkWriteRules("llm", base, added).map((v) => `${v.id} ${v.path}`)).toEqual(["obs_01M8QEDC160000000000000016 /observations/1"]);
    // With its own unverified provenance it is fine, and the Interaction's verified flag may stay.
    added.observations![1]!.provenance = { origin: "inferred", verified: false, confidence: 0.4, source: "llm" };
    expect(checkWriteRules("llm", base, added)).toEqual([]);
    // Changing an Observation that inherits verified: true is refused.
    const changed = structuredClone(base);
    changed.observations![0]!.disposition = "denied";
    expect(checkWriteRules("llm", base, changed).map((v) => v.id)).toEqual(["obs_01M8QEDC150000000000000015"]);
  });

  it("holds the provenance of a rule of intended access to the same rules (ADR 0034, amendment)", async () => {
    const base = {
      $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
      id: LOGIN,
      interfaceRef: "ifc_01M8QEDC040000000000000004",
      name: "Log in",
      protocol: "rest",
      representation: { method: "POST", path: "/auth/login" },
      provenance: prov(false),
    } as unknown as Interaction;
    const rule = (access: "allowed" | "denied", provenance?: Provenance, who: object = { anyone: true }) => ({ who, access, ...(provenance && { provenance }) }) as NonNullable<Interaction["intendedAccess"]>[number];
    const withRules = (...rules: ReturnType<typeof rule>[]) => ({ ...base, intendedAccess: rules }) as Interaction;
    const messages = (source: ChangeSource, before: Interaction | undefined, after: Interaction) => checkWriteRules(source, before, after).map((v) => `${v.path}: ${v.message}`);

    // A language model writes a rule as its own: inferred or documented, unverified. A rule without provenance is the Interaction's.
    expect(checkWriteRules("llm", base, withRules(rule("denied"), rule("allowed", prov(false), { authenticated: true }), rule("denied", prov(false, { origin: "documented", source: "docs/api.md" }))))).toEqual([]);
    // Not as verified, as a person's, as corroborated or as accepted. A question is allowed.
    expect(messages("llm", base, withRules(rule("denied", prov(true))))).toEqual([expect.stringMatching(/^\/intendedAccess\/0: .*verified; set its provenance.verified to false/)]);
    expect(messages("llm", undefined, withRules(rule("denied"), rule("allowed", prov(false, { origin: "manual" }))))).toEqual([expect.stringMatching(/^\/intendedAccess\/1: .*as entered by a person/)]);
    expect(messages("llm", base, withRules(rule("denied", prov(false, { corroboratedBy: [{ origin: "documented", source: "spec" }] }))))).toEqual([expect.stringMatching(/corroborates this rule/)]);
    expect(messages("llm", base, withRules(rule("denied", prov(false, { review: { state: "accepted" } }))))).toEqual([expect.stringMatching(/accepted; only a person/)]);
    expect(messages("llm", base, withRules(rule("denied", prov(false, { review: { state: "question", note: "Is the home page public?" } }))))).toEqual([]);
    // A person's rule that the write leaves alone is not the model's, wherever it is in the list.
    const mine = rule("allowed", prov(true, { origin: "manual", source: "wasms-explorer" }), { authenticated: true });
    expect(checkWriteRules("llm", withRules(mine), withRules(rule("denied", prov(false)), mine))).toEqual([]);
    // A scan may not create a verified rule either.
    expect(messages("scan", base, withRules(rule("denied", prov(true))))).toEqual([expect.stringMatching(/a scan writes this rule/)]);
    expect(messages("import", base, withRules(rule("denied", prov(true))))).toEqual([]);

    // Changing or removing a rule that is verified, or that a person wrote or accepted, holds the Interaction. Adding beside it does not.
    const held = (reason: string) => ({ held: [{ id: LOGIN, doc: LOGIN, reason }], free: [] });
    const free = { held: [], free: [LOGIN] };
    expect(reviewOf(withRules(mine), withRules(mine, rule("denied", prov(false))), () => false)).toEqual(free);
    expect(reviewOf(withRules(mine), withRules({ ...mine, access: "denied" }), () => false)).toEqual(held("verified"));
    expect(reviewOf(withRules(mine), base, () => false)).toEqual(held("verified"));
    expect(reviewOf(withRules(rule("denied", prov(false, { origin: "manual" }))), withRules(rule("allowed", prov(false))), () => false)).toEqual(held("manual"));
    expect(reviewOf(withRules(rule("denied", prov(false, { review: { state: "accepted" } }))), base, () => false)).toEqual(held("accepted"));
    expect(reviewOf(withRules(mine), undefined, () => false)).toEqual({ held: [{ id: LOGIN, doc: LOGIN, reason: "verified" }], free: [] });
    // A model's own rule, and a rule without provenance on a model's Interaction, change freely.
    expect(reviewOf(withRules(rule("denied", prov(false))), withRules(rule("allowed", prov(false))), () => false)).toEqual(free);
    expect(reviewOf(withRules(rule("denied")), base, () => false)).toEqual(free);

    // Through the store: the change to a person's rule waits, and the model's own rule is applied.
    await write("import", withRules(mine));
    expect((await write("llm", withRules(mine, rule("denied", prov(false))))).changeset?.status).toBe("applied");
    await refused(write("llm", withRules(mine, rule("denied", prov(true)))));
    // A model that changes a person's rule makes it its own, and a person decides.
    await refused(write("llm", withRules({ ...mine, access: "denied" }, rule("denied", prov(false)))));
    expect((await write("llm", withRules(rule("denied", prov(false), { authenticated: true }), rule("denied", prov(false))))).changeset?.status).toBe("pending");
    expect(((await store.getDocument("rules", LOGIN))!.document as Interaction).intendedAccess).toEqual([mine, rule("denied", prov(false))]);
  });

  it("a scan may verify facts recorded before it, not facts it creates", async () => {
    await write("import", shape(S1, false));
    await write("scan", shape(S1, true));
    expect((await store.getDocument("rules", S1))!.document).toMatchObject({ provenance: { verified: true } });
    await refused(write("scan", shape("shp_01M8QEDC0000000000000000S2", true)));
    await write("scan", shape("shp_01M8QEDC0000000000000000S2", false));
  });

  it("manual, explorer, cli and import writes may set verified", async () => {
    const ids = ["shp_01M8QEDC0000000000000000S3", "shp_01M8QEDC0000000000000000S4", "shp_01M8QEDC0000000000000000S5", "shp_01M8QEDC0000000000000000S6"];
    const sources: ChangeSource[] = ["manual", "explorer", "cli", "import"];
    for (const [i, source] of sources.entries()) expect((await write(source, shape(ids[i]!, true))).changeset?.source).toBe(source);
  });

  it("apply to a new application and to pending changesets as well", async () => {
    await refused(store.createApp("other", { documents: [{ ...application, provenance: prov(true) } as WasmsDocument] }, { source: "llm" }));
    await refused(store.apply("rules", { put: [shape(S1, true)] }, { source: "llm" }, { pending: true }));
  });
});

describe("verifyApp", () => {
  it("writes the verification as one cli changeset, which the rules allow", async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"), { slug: "spa" });
    const dry = await verifyApp(store, "spa", { dryRun: true });
    // The two login Observations were recorded from their exchanges (origin observed), so only the manual one is verified by evidence.
    expect(dry.report.verified.map((f) => f.id)).toEqual(["obs_01M8QEDC1C000000000000001C"]);
    expect(dry.report.selfRecorded.map((f) => f.id).sort()).toEqual(["obs_01M8QEDC150000000000000015", "obs_01M8QEDC170000000000000017"]);
    expect(dry.changeset).toBeUndefined();
    const result = await verifyApp(store, "spa", { meta: { source: "cli", tool: "wasms verify", actor: "test" } });
    expect(result.changeset).toMatchObject({ source: "cli", tool: "wasms verify", status: "applied", counts: { put: 1 } });
    expect((await verifyApp(store, "spa")).changeset).toBeUndefined();
    // The same verification from a language model is refused: it would verify facts by its own write.
    // (soap-service's documented Observation is verified by evidence; graphql-api's only one was recorded from its exchange.)
    const { graph } = await loadFolder(join(EXAMPLES, "soap-service"));
    await importFolder(store, join(EXAMPLES, "soap-service"), { slug: "soap" });
    expect(graph.all().length).toBeGreaterThan(0);
    expect((await loadEvidence(join(EXAMPLES, "soap-service"))).size).toBeGreaterThan(0);
    expect((await verifyApp(store, "soap", { dryRun: true })).report.verified.length).toBe(1);
    await refused(verifyApp(store, "soap", { meta: { source: "llm", actor: "model" } }));
  });
});

describe("the review rule (ADR 0030)", () => {
  const S2 = "shp_01M8QEDC0000000000000000S2";
  const IFC = "ifc_01M8QEDC040000000000000004";
  const O1 = "obs_01M8QEDC150000000000000015";
  const O2 = "obs_01M8QEDC160000000000000016";
  const interaction = (observations: object[], extra: object = {}) =>
    ({ $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: LOGIN, interfaceRef: IFC, name: "Log in", protocol: "rest", representation: { method: "POST", path: "/auth/login" }, observations, provenance: prov(true), ...extra }) as unknown as WasmsDocument;
  const seen = (id: string, disposition: string, provenance: object = prov(false)) => ({ id, stateRef: "st_01M8QEDC0B000000000000000B", disposition, provenance });
  const statusOf = async (p: Promise<{ changeset?: { status: string } }>) => (await p).changeset?.status;

  it("applies new facts and changes to unverified ones, and holds changes to verified, manual and hand-edited ones", async () => {
    expect(await statusOf(write("llm", shape(S1, false)))).toBe("applied");
    expect(await statusOf(write("llm", shape(S1, false, "Again")))).toBe("applied");

    // A person edits it in the explorer: from then on it is theirs, although nothing in it says so.
    await write("explorer", shape(S1, false, "By hand"));
    const held = await write("llm", shape(S1, false, "Overwritten"));
    expect(held.changeset?.status).toBe("pending");
    expect(held.held).toEqual([{ id: S1, doc: S1, reason: "edited" }]);
    expect((await store.getDocument("rules", S1))!.document).toMatchObject({ name: "By hand" });

    const manual = { ...shape(S2, false), provenance: prov(false, { origin: "manual" }) } as WasmsDocument;
    await write("import", manual);
    expect((await write("llm", { ...manual, name: "Other" } as WasmsDocument)).held).toEqual([{ id: S2, doc: S2, reason: "manual" }]);
    // Deleting counts as changing.
    expect((await store.apply("rules", { delete: [S2] }, { source: "llm" })).changeset?.status).toBe("pending");
    // Other sources are not held.
    expect(await statusOf(write("import", shape(S1, false, "Imported")))).toBe("applied");
  });

  it("judges each Observation by itself", async () => {
    await write("import", interaction([seen(O1, "allowed", prov(true))]));
    // A new Observation on a verified Interaction changes no verified fact.
    expect(await statusOf(write("llm", interaction([seen(O1, "allowed", prov(true)), seen(O2, "denied")])))).toBe("applied");
    expect(await statusOf(write("llm", interaction([seen(O1, "allowed", prov(true)), seen(O2, "not-found")])))).toBe("applied");
    expect((await write("llm", interaction([seen(O2, "not-found")]))).held).toEqual([{ id: O1, doc: LOGIN, reason: "verified" }]);
  });

  it("refuses to mix facts that wait with facts that need not, unless all of it is to wait", async () => {
    await write("import", shape(S1, true));
    const both = [shape(S1, false, "Renamed"), shape(S2, false)];
    await expect(write("llm", ...both)).rejects.toMatchObject({ code: "review", details: { held: [{ id: S1, reason: "verified" }], free: [S2] } });
    expect(await store.getDocument("rules", S2)).toBeUndefined();
    expect((await store.apply("rules", { put: both }, { source: "llm" }, { pending: true })).changeset?.status).toBe("pending");
  });

  it("does not take a model copied into the store for hand-written", async () => {
    await store.createApp("copy", { documents: [application, shape(S1, false)] }, { source: "explorer" });
    expect(await statusOf(store.apply("copy", { put: [shape(S1, false, "Renamed")] }, { source: "llm" }))).toBe("applied");
  });

  it("does not let a model record a fact as a person's", async () => {
    const err = await refused(write("llm", { ...shape(S1, false), provenance: prov(false, { origin: "manual" }) } as WasmsDocument));
    expect(err.message).toContain("as entered by a person");
  });

  it("does not count provenance that is spelled out instead of inherited as a change", () => {
    const inherits = interaction([{ id: O1, stateRef: "st_01M8QEDC0B000000000000000B", disposition: "allowed" }]);
    const after = interaction([seen(O1, "allowed", prov(true))], { name: "Sign in", provenance: prov(false) });
    expect(checkWriteRules("llm", inherits, after)).toEqual([]);
    expect(reviewOf(inherits, after, () => false)).toEqual({ held: [{ id: LOGIN, doc: LOGIN, reason: "verified" }], free: [] });
  });
});

describe("the review rule: ways around it", () => {
  const O1 = "obs_01M8QEDC150000000000000015";
  const O2 = "obs_01M8QEDC160000000000000016";
  const interaction = (observations: object[] | undefined, extra: object = {}) =>
    ({ $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: LOGIN, interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Log in", protocol: "rest", representation: { method: "POST", path: "/auth/login" }, ...(observations && { observations }), provenance: prov(false), ...extra }) as unknown as WasmsDocument;
  const seen = (id: string, disposition: string, verified = false) => ({ id, stateRef: "st_01M8QEDC0B000000000000000B", disposition, provenance: prov(verified) });

  it("a second copy of a verified Observation does not hide a change to the first", async () => {
    await write("import", interaction([seen(O1, "allowed", true)]));
    // Whichever comes last, the original or the changed one.
    for (const list of [[seen(O1, "denied"), seen(O1, "allowed", true)], [seen(O1, "allowed", true), seen(O1, "denied")]]) {
      const result = await write("llm", interaction(list)).catch((err: unknown) => err);
      expect(result instanceof StoreError || (result as { changeset?: { status: string } }).changeset?.status === "pending").toBe(true);
    }
    expect((await store.getDocument("rules", LOGIN))!.document).toEqual(interaction([seen(O1, "allowed", true)]));
  });

  it("an external test whose id looks like a WASMS id is part of the document that lists it", async () => {
    const linked = (id: string) => interaction([], { provenance: prov(true), externalTests: [{ system: "other-wasms", id }] });
    await write("import", linked(O1));
    // Changing or removing it changes a verified fact; so the flag has to go, and the change waits.
    await refused(write("llm", linked(O2)));
    expect(reviewOf(linked(O1), interaction([], { externalTests: [] }), () => false).held).toEqual([{ id: LOGIN, doc: LOGIN, reason: "verified" }]);
    await refused(write("llm", interaction([], { provenance: prov(true), externalTests: [] })));
  });

  it("the first Observation of a verified Interaction is an addition, not a change to it", async () => {
    await write("import", interaction(undefined, { provenance: prov(true) }));
    const added = await write("llm", interaction([seen(O1, "denied")], { provenance: prov(true) }));
    expect(added).toMatchObject({ changeset: { status: "applied" } });
    // Nor does taking that one away again change the Interaction.
    expect((await write("llm", interaction([], { provenance: prov(true) }))).changeset?.status).toBe("applied");
    expect((await write("llm", interaction(undefined, { provenance: prov(true) }))).held).toBeUndefined();
  });

  it("a revert by a language model does not undo what a person wrote", async () => {
    await write("import", shape(S1, false));
    const { changeset } = await write("explorer", shape(S1, false, "By hand"));
    await expect(store.revertChangeset(changeset!.id, { source: "llm" })).rejects.toMatchObject({ code: "review", details: { held: [{ id: S1, reason: "edited" }] } });
    expect((await store.getDocument("rules", S1))!.document).toMatchObject({ name: "By hand" });
    expect((await store.getChangeset(changeset!.id))!.changeset.status).toBe("applied");
    // Its own work it can undo.
    const own = await write("llm", shape("shp_01M8QEDC0000000000000000S2", false));
    expect((await store.revertChangeset(own.changeset!.id, { source: "llm" })).changeset?.status).toBe("applied");
  });
});

describe("the review rule: the request of established results", () => {
  const O1 = "obs_01M8QEDC150000000000000015";
  const interaction = (observed: object, extra: object = {}) =>
    ({ $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: LOGIN, interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Log in", protocol: "rest", representation: { method: "POST", path: "/auth/login" }, observations: [{ id: O1, stateRef: "st_01M8QEDC0B000000000000000B", disposition: "allowed", provenance: observed }], provenance: prov(false), ...extra }) as unknown as WasmsDocument;
  const others = [{ representation: { method: "DELETE", path: "/auth/login" } }, { representation: { method: "POST", path: "/other" } }, { interfaceRef: "ifc_01M8QEDC030000000000000003" }];

  it("does not change under a verified Observation, or one a person wrote", async () => {
    for (const [reason, provenance] of [["verified", prov(true)], ["manual", prov(false, { origin: "manual" })]] as const) {
      await write("import", interaction(provenance));
      for (const other of others) {
        const { changeset, held } = await write("llm", interaction(provenance, other));
        expect(changeset?.status).toBe("pending");
        expect(held).toEqual([{ id: O1, doc: LOGIN, reason }]);
      }
    }
    // Once a person agrees, the change is made and the Observation is as established as before.
    const { changeset } = await write("llm", interaction(prov(false, { origin: "manual" }), others[1]));
    expect((await store.acceptChangeset(changeset!.id)).changeset?.status).toBe("applied");
    expect((await write("llm", interaction(prov(false, { origin: "manual" }), others[0]))).changeset?.status).toBe("pending");
  });

  it("changes at once when nothing established depends on it, and so does the rest of the Interaction", async () => {
    await write("import", interaction(prov(false)));
    for (const other of others) expect((await write("llm", interaction(prov(false), other))).changeset?.status).toBe("applied");
    await write("import", interaction(prov(true)));
    expect((await write("llm", interaction(prov(true), { name: "Sign in", tags: ["recheck"] }))).changeset?.status).toBe("applied");
  });
});

describe("the review rule: after a person accepts a change", () => {
  const S2 = "shp_01M8QEDC0000000000000000S2";

  it("the fact is a person's, so the next change to it waits as well", async () => {
    await write("import", shape(S1, true), shape(S2, false));
    const first = await store.apply("rules", { put: [shape(S1, false, "First"), shape(S2, false, "First")] }, { source: "llm" }, { pending: true });
    await store.acceptChangeset(first.changeset!.id);
    const second = await write("llm", shape(S1, false, "Second"));
    expect(second.held).toEqual([{ id: S1, doc: S1, reason: "edited" }]);
    // And the one after that.
    await store.acceptChangeset(second.changeset!.id);
    expect((await write("llm", shape(S1, false, "Third"))).changeset?.status).toBe("pending");
    // What needed no agreement still needs none, although it was accepted in the same changeset.
    expect((await write("llm", shape(S2, false, "Second"))).changeset?.status).toBe("applied");
  });

  it("a rejected change protects nothing", async () => {
    await write("import", shape(S1, true));
    await store.rejectChangeset((await write("llm", shape(S1, false, "First"))).changeset!.id);
    await write("import", shape(S1, false));
    expect((await write("llm", shape(S1, false, "Second"))).changeset?.status).toBe("applied");
  });
});

describe("sources a language model names", () => {
  const O1 = "obs_01M8QEDC150000000000000015";
  const O2 = "obs_01M8QEDC160000000000000016";
  const spec = { origin: "documented" as const, source: "openapi-import" };
  const interaction = (provenance: Provenance, observed?: Provenance, extra: object = {}) =>
    ({ $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: LOGIN, interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Log in", protocol: "rest", representation: { method: "POST", path: "/auth/login" }, observations: [{ id: O1, stateRef: "st_01M8QEDC0B000000000000000B", disposition: "allowed", ...(observed && { provenance: observed }) }], provenance, ...extra }) as unknown as WasmsDocument;
  const har = prov(false, { origin: "observed", source: "har-import" });
  const verified = async () => (await verifyApp(store, "rules", { dryRun: true })).report.verified.map((f) => f.id);

  it("cannot be added to a fact as corroboration", async () => {
    const err = await refused(write("llm", interaction({ ...har, corroboratedBy: [spec] })));
    expect(err.message).toContain("corroboratedBy");
    await write("import", interaction({ ...har, corroboratedBy: [spec] }, har));
    // What is there may stay, but nothing is added to it, on the Interaction or on an Observation.
    expect((await write("llm", interaction({ ...har, corroboratedBy: [spec] }, har, { name: "Sign in" }))).changeset?.status).toBe("applied");
    await refused(write("llm", interaction({ ...har, corroboratedBy: [spec, { origin: "observed", source: "http-engine" }] }, har)));
    await refused(write("llm", interaction({ ...har, corroboratedBy: [spec] }, { ...har, corroboratedBy: [spec] })));
  });

  it("do not verify what it recorded", async () => {
    // An endpoint it made up, under one name, with a result under another.
    await write("llm", interaction(prov(false, spec), prov(false, { origin: "observed", source: "tester report" })));
    expect(await verified()).toEqual([]);
    // Naming another source later, or a person's edit to the rest, does not make them real.
    await write("llm", interaction(prov(false, { origin: "documented", source: "wiki" }), har));
    await write("explorer", interaction(prov(false, { origin: "documented", source: "wiki" }), har, { name: "Sign in" }));
    expect(await verified()).toEqual([]);
  });

  it("do not verify an Interaction that another source recorded", async () => {
    await write("import", interaction(har, har));
    const invented = { id: O2, stateRef: "st_01M8QEDC0B000000000000000B", disposition: "denied", provenance: prov(false, { origin: "observed", source: "tester report" }) };
    const doc = interaction(har, har) as unknown as { observations: object[] };
    await write("llm", { ...doc, observations: [...doc.observations, invented] } as unknown as WasmsDocument);
    expect(await verified()).toEqual([]);
  });

  describe("and sources that recorded a fact before it changed it", () => {
    const both = { ...har, corroboratedBy: [spec] };
    const DELETE = { representation: { method: "DELETE", path: "/auth/login" } };

    it("do not verify its version", async () => {
      await write("import", interaction(both, har));
      expect(await verified()).toEqual([LOGIN]);
      expect((await write("llm", interaction(both, har, DELETE))).changeset?.status).toBe("applied");
      expect(await verified()).toEqual([]);
      // Nor after someone else's edit to the rest, or with a result seen in traffic before the change.
      await write("explorer", interaction(both, har, { ...DELETE, safety: "destructive" }));
      expect(await verified()).toEqual([]);
      const seenBefore = interaction(prov(false, spec), har) as unknown as { id: string };
      await store.createApp("other", { documents: [application, seenBefore as unknown as WasmsDocument] }, { source: "import" });
      await store.apply("other", { put: [interaction(prov(false, spec), har, DELETE)] }, { source: "llm" });
      expect((await verifyApp(store, "other")).report.verified).toEqual([]);
    });

    it("count again once its change is undone, and a source that comes later counts", async () => {
      await write("import", interaction(both, har));
      const { changeset } = await write("llm", interaction(both, har, DELETE));
      await store.revertChangeset(changeset!.id, { source: "cli" });
      expect(await verified()).toEqual([LOGIN]);
      await write("llm", interaction(both, har, DELETE));
      expect(await verified()).toEqual([]);
      await write("scan", interaction({ ...both, corroboratedBy: [spec, { origin: "observed", source: "http-engine" }] }, har, DELETE));
      expect((await verifyApp(store, "rules")).report.verified).toMatchObject([{ id: LOGIN, detail: "recorded by llm (inferred) and http-engine (observed)" }]);
    });

    it("still count when it only named, described, tagged or grouped it, or added an Observation", async () => {
      await write("import", interaction(both, har));
      await write("llm", interaction(both, har, { name: "Sign in", description: "Signs a customer in.", tags: ["recheck"], group: "Accounts" }));
      const doc = (await store.getDocument("rules", LOGIN))!.document as unknown as { observations: object[] };
      await write("llm", { ...doc, observations: [...doc.observations, { ...doc.observations[0], id: O2, provenance: prov(false) }] } as unknown as WasmsDocument);
      expect((await verifyApp(store, "rules")).report.verified).toMatchObject([{ id: LOGIN, detail: "recorded by har-import (observed) and openapi-import (documented)" }]);
    });

    it("are told apart for each Observation", async () => {
      const seenTwice = { ...har, corroboratedBy: [{ origin: "observed" as const, source: "http-engine" }] };
      const doc = (disposition: string) => {
        const d = interaction(har, seenTwice) as unknown as { observations: Array<{ disposition: string }> };
        d.observations[0]!.disposition = disposition;
        return d as unknown as WasmsDocument;
      };
      await write("import", doc("allowed"));
      expect(await verified()).toEqual([O1]);
      await write("llm", doc("denied"));
      expect(await verified()).toEqual([]);
    });
  });

  it("leaves real sources counting, also for what it recorded or worked on", async () => {
    // Its own record is an inference; a specification that says the same verifies it, as before.
    await write("llm", interaction(prov(false, { origin: "observed", source: "tester report" })));
    await write("import", interaction(prov(false, { origin: "observed", source: "tester report", corroboratedBy: [spec] })));
    expect(await verified()).toEqual([LOGIN]);
    // A model that only spells out what an Observation inherited has named nothing.
    await store.createApp("other", { documents: [application, interaction(har)] }, { source: "import" });
    await store.apply("other", { put: [interaction(prov(false, { origin: "documented", source: "wiki" }), har)] }, { source: "llm" });
    const { report } = await verifyApp(store, "other");
    expect(report.verified).toMatchObject([{ id: LOGIN, detail: "recorded by llm (inferred) and har-import (observed)" }]);
  });
});

describe("accepting a change to a document that has changed since", () => {
  const O1 = "obs_01M8QEDC150000000000000015";
  const O2 = "obs_01M8QEDC160000000000000016";
  const O3 = "obs_01M8QEDC170000000000000017";
  const seen = (id: string, disposition: string, provenance?: object) => ({ id, stateRef: "st_01M8QEDC0B000000000000000B", disposition, ...(provenance && { provenance }) });
  const interaction = (observations: object[], extra: object = {}) =>
    ({ $schema: "https://wasms.dev/schemas/0.6/core/interaction.json", id: LOGIN, interfaceRef: "ifc_01M8QEDC040000000000000004", name: "Log in", protocol: "rest", representation: { method: "POST", path: "/auth/login" }, observations, provenance: prov(true), ...extra }) as unknown as WasmsDocument;
  const now = async () => (await store.getDocument("rules", LOGIN))!.document;
  // Its Observation inherited "verified", and keeps it although the Interaction loses it.
  const tagged = interaction([seen(O1, "allowed", prov(true))], { tags: ["recheck"], provenance: prov(false) });

  it("keeps an Observation that was added while a change to the Interaction waited", async () => {
    await write("import", interaction([seen(O1, "allowed")]));
    const { changeset } = await write("llm", tagged);
    expect(changeset?.status).toBe("pending");
    await write("llm", interaction([seen(O1, "allowed"), seen(O2, "denied", prov(false))]));
    expect((await store.acceptChangeset(changeset!.id)).conflicts).toEqual([]);
    const merged = interaction([seen(O1, "allowed", prov(true)), seen(O2, "denied", prov(false))], { tags: ["recheck"], provenance: prov(false) });
    expect(await now()).toEqual(merged);
    // The history shows what was accepted, not what was proposed.
    expect((await store.history("rules", LOGIN))[0]!.document).toEqual(merged);
    expect((await store.revertChangeset(changeset!.id, { source: "manual" })).conflicts).toEqual([]);
    expect(await now()).toEqual(interaction([seen(O1, "allowed"), seen(O2, "denied", prov(false))]));
  });

  it("still conflicts when both changed the same fact, or when one deleted the document", async () => {
    await write("import", interaction([seen(O1, "allowed"), seen(O3, "allowed", prov(true))]));
    const both = (await store.apply("rules", { put: [interaction([seen(O1, "allowed"), seen(O3, "denied", prov(false))])] }, { source: "llm" })).changeset!;
    const gone = (await store.apply("rules", { delete: [LOGIN] }, { source: "llm" })).changeset!;
    await write("explorer", interaction([seen(O1, "allowed"), seen(O3, "partial", prov(true))]));
    for (const c of [both, gone]) expect((await store.acceptChangeset(c.id)).conflicts).toEqual([{ id: LOGIN, expected: 1, current: 2 }]);
  });

  it("conflicts when an Observation added since would change its meaning with the Interaction's provenance", async () => {
    await write("import", interaction([seen(O1, "allowed")]));
    const { changeset } = await write("llm", tagged);
    // It inherits "verified", which accepting would take from it.
    await write("manual", interaction([seen(O1, "allowed"), seen(O2, "denied")]));
    expect((await store.acceptChangeset(changeset!.id)).conflicts).toHaveLength(1);
  });
});

describe("writes over a version that is no longer current", () => {
  it("are refused, unless nothing they change is stale", async () => {
    await write("import", shape(S1, false));
    const seenDoc = (await store.getDocument("rules", S1))!.document;
    await write("import", shape(S1, false, "Theirs"));
    const save = (expected: Record<string, WasmsDocument | null>, doc = shape(S1, false, "Mine")) => store.apply("rules", { put: [doc] }, { source: "explorer" }, { expected });
    await expect(save({ [S1]: seenDoc })).rejects.toMatchObject({ code: "conflict", details: [S1] });
    await expect(save({ [S1]: null })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.apply("rules", { delete: [S1] }, { source: "explorer" }, { expected: { [S1]: seenDoc } })).rejects.toMatchObject({ code: "conflict" });
    // Writing what is already there overwrites nothing.
    expect((await save({ [S1]: seenDoc }, shape(S1, false, "Theirs"))).unchanged).toBe(1);
    expect((await save({ [S1]: shape(S1, false, "Theirs") })).changeset?.status).toBe("applied");
    // Deleted elsewhere: writing it would bring it back.
    await store.apply("rules", { delete: [S1] }, { source: "cli" });
    await expect(save({ [S1]: shape(S1, false, "Mine") }, shape(S1, false, "Later"))).rejects.toMatchObject({ code: "conflict" });
    expect((await save({ [S1]: null }, shape(S1, false, "Later"))).changeset?.status).toBe("applied");
  });

  it("are reported as stale even when they would also break a write rule on the current version", async () => {
    await write("import", shape(S1, true));
    const seenDoc = (await store.getDocument("rules", S1))!.document;
    await write("import", shape(S1, false, "Theirs"));
    await expect(store.apply("rules", { put: [shape(S1, true)] }, { source: "llm" }, { expected: { [S1]: seenDoc } })).rejects.toMatchObject({ code: "conflict", details: [S1] });
    await refused(store.apply("rules", { put: [shape(S1, true)] }, { source: "llm" }));
  });

  it("a dry run checks the same things and writes nothing", async () => {
    await write("import", shape(S1, true));
    const count = (await store.listChangesets("rules")).length;
    const dry = (doc: WasmsDocument) => store.apply("rules", { put: [doc] }, { source: "llm" }, { dryRun: true });
    expect(await dry(shape(S1, false, "Renamed"))).toEqual({ unchanged: 0, held: [{ id: S1, doc: S1, reason: "verified" }] });
    await refused(dry(shape(S1, true, "Renamed")));
    expect(await store.listChangesets("rules")).toHaveLength(count);
  });
});

describe("what counts as a fact", () => {
  const verified = (extra: object) => ({ ...shape(S1, true), ...extra }) as unknown as WasmsDocument;

  it("an llm write cannot change examples or extensions of a verified document behind an id member", () => {
    for (const key of ["examples", "extensions"]) {
      const value = (id: string) => (key === "examples" ? { examples: [{ id }] } : { extensions: { "x-test": { id } } });
      expect(checkWriteRules("llm", verified(value("1")), verified(value("2"))).map((v) => v.id), key).toEqual([S1]);
      expect(checkWriteRules("llm", verified(value("1")), verified(value("1"))), key).toEqual([]);
    }
  });

  it("an external test is part of its document, not a fact of its own", () => {
    const linked = verified({ externalTests: [{ system: "http-engine", id: "check-1" }] });
    // A scan may link a test to a verified document.
    expect(checkWriteRules("scan", verified({}), linked)).toEqual([]);
    expect(checkWriteRules("llm", verified({}), linked).map((v) => v.id)).toEqual([S1]);
  });

  it("apply to reverts", async () => {
    await write("manual", shape(S1, true));
    const { changeset } = await write("manual", shape(S1, false, "Renamed"));
    await refused(store.revertChangeset(changeset!.id, { source: "llm" }));
    expect((await store.revertChangeset(changeset!.id, { source: "manual" })).changeset).toBeDefined();
  });
});
