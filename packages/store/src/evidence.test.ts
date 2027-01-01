import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toExchange, typeOfId, type Exchange, type HarEntry, type WasmsDocument } from "@wasms/core";
import { SqliteStore, StoreError, dispositionChanges, importFolder, selectSamples, type Sample, type Store } from "./index.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const CLI = { source: "cli" as const, actor: "test" };
const INTERACTION = "int_01M8QEDC0S000000000000000S";
const FINDING = "fnd_01M8QEDC1P000000000000001P";

let dir: string;
let store: Store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wasms-evidence-"));
  store = await SqliteStore.open(join(dir, "store"));
  await importFolder(store, join(EXAMPLES, "simple-spa"), { slug: "app" });
});

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

/** An exchange on day `day`. Same `body` and `url` means a duplicate; the Date header differs, so the hash does too. */
async function exchange(day: number, body: string, options: { pinned?: boolean; url?: string } = {}): Promise<Exchange> {
  const entry: HarEntry = {
    startedDateTime: `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`,
    time: 5,
    request: { method: "GET", url: options.url ?? "https://api.acme-store.test/orders/1", httpVersion: "HTTP/1.1", headers: [], cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
    response: {
      status: 200,
      statusText: "OK",
      httpVersion: "HTTP/1.1",
      headers: [{ name: "Date", value: `day ${day}` }],
      cookies: [],
      content: { size: body.length, mimeType: "application/json", text: body },
      redirectURL: "",
      headersSize: -1,
      bodySize: body.length,
    },
  } as HarEntry;
  return toExchange(entry, { ...(options.pinned && { pinned: true }) });
}

type Obs = { id: string; disposition?: string; evidence?: Array<{ ref: string; role?: string; pinned?: boolean }> };
type Interaction = WasmsDocument & { observations: Obs[]; provenance?: { evidence?: string[] } };

async function doc<T = WasmsDocument>(id: string): Promise<T> {
  return (await store.getDocument("app", id))!.document as T;
}

/** Writes an Interaction whose first Observation samples `hashes`. */
async function sample(hashes: string[], change: (i: Interaction) => void = () => {}) {
  const interaction = await doc<Interaction>(INTERACTION);
  interaction.observations[0]!.evidence = hashes.map((ref) => ({ ref }));
  change(interaction);
  return store.apply("app", { put: [interaction] }, CLI);
}

describe("evidence links", () => {
  it("records every reference to an exchange when a folder is imported", async () => {
    const links = await store.listEvidenceLinks("app");
    const obs = (await doc<Interaction>(INTERACTION)).observations[0]!;
    expect(links).toContainEqual({ hash: obs.evidence![0]!.ref, doc: INTERACTION, pointer: "/observations/0/evidence/0/ref", observation: obs.id, kind: "sample", role: "representative", pinned: true });
    expect(links.filter((l) => l.doc === INTERACTION && l.kind === "provenance" && !l.observation)).toHaveLength(1);
    const kinds = new Set(links.map((l) => `${typeOfId(l.doc)}:${l.kind}`));
    expect(kinds).toEqual(new Set(["authScheme:provenance", "control:reference", "control:provenance", "technology:reference", "finding:reference", "finding:provenance", "interaction:sample", "interaction:provenance"]));
    // GraphQL document hashes are not evidence.
    await importFolder(store, join(EXAMPLES, "graphql-api"));
    const hashes = new Set((await store.listEvidenceLinks("graphql-api")).map((l) => l.hash));
    for (const h of hashes) expect(await store.listEvidence("graphql-api")).toContain(h);
  });

  it("keeps links current through writes, pending changesets, revert and deleteApp", async () => {
    const [a, b] = await Promise.all([exchange(1, "{}"), exchange(2, "{}")]);
    const { changeset } = await sample([a.hash]);
    expect((await store.listEvidenceLinks("app", a.hash)).map((l) => l.pointer)).toEqual(["/observations/0/evidence/0/ref"]);

    const interaction = await doc<Interaction>(INTERACTION);
    interaction.observations[0]!.evidence = [{ ref: b.hash }];
    const pending = await store.apply("app", { put: [interaction] }, CLI, { pending: true });
    expect(await store.listEvidenceLinks("app", b.hash)).toEqual([expect.objectContaining({ pending: pending.changeset!.id })]);
    await store.rejectChangeset(pending.changeset!.id);
    expect(await store.listEvidenceLinks("app", b.hash)).toEqual([]);

    const again = await store.apply("app", { put: [interaction] }, CLI, { pending: true });
    await store.acceptChangeset(again.changeset!.id);
    expect(await store.listEvidenceLinks("app", b.hash)).toEqual([expect.not.objectContaining({ pending: expect.anything() })]);
    expect(await store.listEvidenceLinks("app", a.hash)).toEqual([]);

    await store.revertChangeset(again.changeset!.id, CLI);
    expect(await store.listEvidenceLinks("app", a.hash)).toHaveLength(1);
    await store.revertChangeset(changeset!.id, CLI, { force: true });
    expect(await store.listEvidenceLinks("app", a.hash)).toEqual([]);

    await store.deleteApp("app");
    await importFolder(store, join(EXAMPLES, "oauth-flow"));
    expect(await store.listEvidenceLinks("oauth-flow")).not.toHaveLength(0);
    await expect(store.listEvidenceLinks("app")).rejects.toMatchObject({ code: "not-found" });
  });

  it("migrates a schema 1 store by filling the links from current documents and pending changesets", async () => {
    const e = await exchange(3, "{}");
    const interaction = await doc<Interaction>(INTERACTION);
    interaction.observations[0]!.evidence = [{ ref: e.hash }];
    const pending = await store.apply("app", { put: [interaction] }, CLI, { pending: true });
    const before = await store.listEvidenceLinks("app");
    await store.close();
    const db = new DatabaseSync(join(dir, "store", "store.sqlite"));
    db.exec("DROP TABLE evidence_links; ALTER TABLE exchanges DROP COLUMN state; PRAGMA user_version = 1;");
    db.close();

    store = await SqliteStore.open(join(dir, "store"));
    expect(await store.listEvidenceLinks("app")).toEqual(before);
    expect(await store.listEvidenceLinks("app", e.hash)).toEqual([expect.objectContaining({ pending: pending.changeset!.id })]);
    await store.close();
    const check = new DatabaseSync(join(dir, "store", "store.sqlite"));
    expect((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(4);
    check.close();
    store = await SqliteStore.open(join(dir, "store"));
  });
});

describe("evidence purge", () => {
  const files = async (folder: string) => (await readdir(join(dir, "store", folder))).filter((n) => n.endsWith(".json")).map((n) => `sha256:${n.slice(0, 64)}`).sort();

  /** Seven exchanges in one Observation; 1, 2, 4, 5, 6 and 7 are duplicates, 3 is distinct. */
  async function seed() {
    const e = [
      await exchange(1, '{"a":1}'),
      await exchange(2, '{"a":1}'),
      await exchange(3, '{"b":2}'),
      await exchange(4, '{"a":1}'),
      await exchange(5, '{"a":1}', { pinned: true }),
      await exchange(6, '{"a":1}'),
      await exchange(7, '{"a":1}'),
    ];
    const unreferenced = await exchange(8, '{"c":3}');
    const wire = { $schema: "https://wasms.dev/schemas/0.6/evidence/wire.json", hash: `sha256:${"b".repeat(64)}`, protocol: "http/1.1" } as never;
    await store.putWire("app", wire);
    e[1] = { ...e[1]!, wireRef: `sha256:${"b".repeat(64)}` };
    for (const x of [...e, unreferenced]) await store.putExchange("app", x);
    const [h1, h2, h3, h4, h5, h6, h7] = e.map((x) => x.hash) as [string, string, string, string, string, string, string];
    // Out of time order on purpose: the policy orders by startedDateTime.
    await sample([h3, h1, h7, h2, h4, h5, h6], (i) => {
      i.provenance!.evidence = [...(i.provenance!.evidence ?? []), h2];
    });
    const finding = await doc<WasmsDocument & { evidence: string[] }>(FINDING);
    const technology = await doc<WasmsDocument & { indicators: Array<{ evidence: string[] }> }>("tec_01M8QEDC220000000000000022");
    technology.indicators[0]!.evidence = [...technology.indicators[0]!.evidence, h4];
    await store.apply("app", { put: [{ ...finding, evidence: [...finding.evidence, h6] }, technology] }, CLI);
    return { h1, h2, h3, h4, h5, h6, h7, unreferenced: unreferenced.hash, wire: `sha256:${"b".repeat(64)}` };
  }

  it("keeps exactly the exchanges the policy names", async () => {
    const h = await seed();
    const obs = (await doc<Interaction>(INTERACTION)).observations[0]!.id;
    const report = await store.purgeEvidence({ meta: CLI });
    const app = report.apps.find((a) => a.slug === "app")!;
    expect(app.observations).toEqual([
      {
        doc: INTERACTION,
        observation: obs,
        kept: [
          { hash: h.h3, reasons: ["representative"] },
          { hash: h.h1, reasons: ["first"] },
          { hash: h.h7, reasons: ["latest"] },
          { hash: h.h5, reasons: ["pinned"] },
          { hash: h.h6, reasons: ["finding"] },
        ],
        dropped: [
          { hash: h.h2, duplicateOf: h.h1 },
          { hash: h.h4, duplicateOf: h.h1 },
        ],
      },
    ]);
    const interaction = await doc<Interaction>(INTERACTION);
    expect(interaction.observations[0]!.evidence!.map((e) => e.ref)).toEqual([h.h3, h.h1, h.h7, h.h5, h.h6]);
    expect(interaction.provenance!.evidence).not.toContain(h.h2);
    expect(app.changeset).toMatchObject({ source: "cli", counts: { put: 1, deleted: 0 } });

    // h2 and the unreferenced exchange go; h4 stays because the Application refers to it.
    expect(app.exchanges).toEqual([h.h2, h.unreferenced].sort());
    expect(app.wires).toEqual([h.wire]);
    expect(await store.listEvidence("app")).toEqual(expect.arrayContaining([h.h1, h.h3, h.h4, h.h5, h.h6, h.h7]));
    expect(await store.listEvidence("app")).not.toContain(h.h2);
    expect(report.files).toEqual({ evidence: [h.h2, h.unreferenced].sort(), wire: [h.wire] });
    expect(await files("evidence")).not.toContain(h.h2);
    expect(await files("wire")).toEqual([]);

    // A second purge finds nothing more to do.
    const again = await store.purgeEvidence();
    expect(again.apps[0]).toMatchObject({ exchanges: [], wires: [] });
    expect(again.apps[0]!.observations.flatMap((o) => o.dropped)).toEqual([]);
    expect(again.apps[0]!.changeset).toBeUndefined();
  });

  it("changes nothing on a dry run", async () => {
    const h = await seed();
    const before = await doc(INTERACTION);
    const evidenceBefore = await files("evidence");
    const report = await store.purgeEvidence({ dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.apps[0]!.observations[0]!.dropped.map((d) => d.hash)).toEqual([h.h2, h.h4]);
    expect(report.files.evidence).toEqual([h.h2, h.unreferenced].sort());
    expect(report.apps[0]!.changeset).toBeUndefined();
    expect(await doc(INTERACTION)).toEqual(before);
    expect(await files("evidence")).toEqual(evidenceBefore);
    expect(await store.listEvidence("app")).toContain(h.h2);
  });

  it("keeps the exchanges that mark a change of disposition", async () => {
    const a = await Promise.all([1, 2, 3, 4, 5, 6].map((d) => exchange(d, "{}")));
    for (const x of a) await store.putExchange("app", x);
    const [a1, a2, a3, a4, a5, a6] = a.map((x) => x.hash) as [string, string, string, string, string, string];
    await sample([a1, a2, a3], (i) => (i.observations[0]!.disposition = "allowed"));
    await sample([a1, a2, a3, a4], (i) => (i.observations[0]!.disposition = "denied"));
    await sample([a1, a2, a3, a4, a5, a6], (i) => (i.observations[0]!.disposition = "denied"));
    const report = await store.purgeEvidence({ app: "app" });
    const o = report.apps[0]!.observations[0]!;
    expect(o.kept).toEqual([
      { hash: a1, reasons: ["first"] },
      { hash: a4, reasons: ["disposition-change"] },
      { hash: a6, reasons: ["latest"] },
    ]);
    expect(o.dropped.map((d) => d.hash)).toEqual([a2, a3, a5]);
  });

  it("by a language model does not take exchanges from a verified Observation (ADR 0030)", async () => {
    const a = await Promise.all([1, 2, 3].map((d) => exchange(d, "{}")));
    for (const x of a) await store.putExchange("app", x);
    await sample(a.map((x) => x.hash));
    const before = await doc<Interaction>(INTERACTION);
    // Whichever rule comes first: it leaves a changed fact verified, and the change needs a person.
    await expect(store.purgeEvidence({ meta: { source: "llm" } })).rejects.toBeInstanceOf(StoreError);
    expect(await doc<Interaction>(INTERACTION)).toEqual(before);
    expect(await store.listEvidence("app")).toEqual(expect.arrayContaining(a.map((x) => x.hash)));
  });

  it("does not drop exchanges a pending changeset refers to", async () => {
    const a = await Promise.all([1, 2, 3].map((d) => exchange(d, "{}")));
    for (const x of a) await store.putExchange("app", x);
    await sample(a.map((x) => x.hash));
    const interaction = await doc<Interaction>(INTERACTION);
    // The pending Interaction samples only the middle exchange, so only it is held.
    interaction.observations[0]!.evidence = [{ ref: a[1]!.hash }];
    await store.apply("app", { put: [interaction] }, CLI, { pending: true });
    const report = await store.purgeEvidence();
    expect(report.apps[0]!.observations[0]!.kept.map((k) => k.reasons)).toEqual([["first"], ["pending"], ["latest"]]);
  });

  it("deletes files once no application holds them, including after deleteApp", async () => {
    await importFolder(store, join(EXAMPLES, "simple-spa"), { slug: "copy" });
    const shared = await files("evidence");
    await store.deleteApp("app");
    expect((await store.purgeEvidence()).files).toEqual({ evidence: [], wire: [] });
    expect(await files("evidence")).toEqual(shared);
    await store.deleteApp("copy");
    const report = await store.purgeEvidence({ dryRun: true });
    expect(report.files.evidence).toEqual(shared);
    await store.purgeEvidence();
    expect(await files("evidence")).toEqual([]);
    // Files that are not evidence are left alone.
    await writeFile(join(dir, "store", "evidence", "notes.txt"), "keep");
    await store.purgeEvidence();
    expect(await readdir(join(dir, "store", "evidence"))).toEqual(["notes.txt"]);
  });
});

describe("retention policy", () => {
  const s = (hash: string, time: number | undefined, key: string, extra: Partial<Sample> = {}): Sample => ({ hash, order: 0, ...(time !== undefined && { time }), duplicateKey: key, protectedBy: [], dispositionChange: false, ...extra });

  it("keeps one representative of each distinct exchange", () => {
    const d = selectSamples([s("a", 1, "x"), s("b", 2, "y"), s("c", 3, "y"), s("d", 4, "x"), s("e", 5, "z")]);
    expect(d.map((x) => [x.hash, x.keep, x.reasons, x.duplicateOf])).toEqual([
      ["a", true, ["first"], undefined],
      ["b", true, ["representative"], undefined],
      ["c", false, [], "b"],
      ["d", false, [], "a"],
      ["e", true, ["latest"], undefined],
    ]);
  });

  it("orders exchanges without a time after those with one, by reference order", () => {
    const d = selectSamples([s("late", undefined, "x", { order: 0 }), s("early", 1, "x", { order: 1 }), s("mid", 2, "x", { order: 2 })]);
    expect(d.filter((x) => x.keep).map((x) => [x.hash, x.reasons])).toEqual([
      ["late", ["latest"]],
      ["early", ["first"]],
    ]);
  });

  it("marks the latest exchange when a disposition changes without new evidence, and honours role labels", () => {
    const ref = (ref: string, role?: string) => ({ ref, ...(role && { role }) });
    const rev = (disposition: string, refs: Array<{ ref: string; role?: string }>) =>
      ({ id: "int_01M8QEDC0S000000000000000S", observations: [{ id: "obs_1", disposition, evidence: refs }] }) as unknown as WasmsDocument;
    const h = (n: number) => `sha256:${String(n).repeat(64)}`;
    const times: Record<string, number> = { [h(1)]: 1, [h(2)]: 2, [h(3)]: 3 };
    const marked = dispositionChanges([rev("allowed", [ref(h(2)), ref(h(1))]), rev("denied", [ref(h(2)), ref(h(1))]), null, rev("allowed", [ref(h(3), "disposition-change")])], (x) => times[x]);
    // h2 is the latest at the change; the deletion resets the history; h3 is labelled.
    expect(marked.get("obs_1")).toEqual(new Set([h(2), h(3)]));
  });
});

describe("putting an exchange again", () => {
  it("keeps a pin and a wire reference added later, per application", async () => {
    await importFolder(store, join(EXAMPLES, "graphql-api"), { slug: "other" });
    const e = await exchange(1, "{}");
    const wire = `sha256:${"b".repeat(64)}`;
    await store.putExchange("app", e);
    await store.putExchange("other", e);
    await store.putWire("app", { $schema: "https://wasms.dev/schemas/0.6/evidence/wire.json", hash: wire, protocol: "http/1.1" } as never);
    await store.putExchange("app", { ...e, pinned: true, wireRef: wire });
    expect(await store.getExchange("app", e.hash)).toMatchObject({ pinned: true, wireRef: wire });
    expect(await store.getExchange("other", e.hash)).toEqual(e);
    // Putting it once more without them takes nothing away.
    await store.putExchange("app", e);
    expect(await store.getExchange("app", e.hash)).toMatchObject({ pinned: true, wireRef: wire });
    await store.purgeEvidence({ app: "app" });
    expect(await store.listEvidence("app")).toContain(e.hash);
    expect(await store.getWire("app", wire)).toBeDefined();
  });
});

describe("a purge and concurrent writes", () => {
  it("keeps an exchange that was pinned or referenced while the purge was planned", async () => {
    const pinned = await exchange(1, "{\"a\":1}");
    const cited = await exchange(2, "{\"a\":2}");
    const loose = await exchange(3, "{\"a\":3}");
    for (const e of [pinned, cited, loose]) await store.putExchange("app", e);
    const internals = store as unknown as { planPurge(slug: string): Promise<unknown> };
    const plan = internals.planPurge.bind(store);
    internals.planPurge = async (slug) => {
      const planned = await plan(slug);
      await store.putExchange("app", { ...pinned, pinned: true });
      await sample([cited.hash]);
      return planned;
    };
    const report = await store.purgeEvidence({ app: "app" });
    expect(report.apps[0]!.exchanges).toContain(loose.hash);
    expect(report.apps[0]!.exchanges).not.toContain(pinned.hash);
    expect(report.apps[0]!.exchanges).not.toContain(cited.hash);
    expect(await store.getExchange("app", pinned.hash)).toBeDefined();
    expect(await store.getExchange("app", cited.hash)).toBeDefined();
    expect(await store.getExchange("app", loose.hash)).toBeUndefined();
  });
});
