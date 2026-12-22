import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEvidence, loadFolder } from "@wasms/core/node";
import type { Interaction, Provenance, WasmsDocument } from "@wasms/core";
import { SqliteStore, StoreError, checkWriteRules, importFolder, verifyApp, type ChangeSource, type Store } from "./index.js";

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
    await write("llm", shape(S1, false, "Renamed"));
    expect((await store.getDocument("rules", S1))!.document).toMatchObject({ name: "Renamed", provenance: { verified: false } });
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
