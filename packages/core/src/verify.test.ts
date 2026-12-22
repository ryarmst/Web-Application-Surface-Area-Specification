import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeGraph } from "./analysis.js";
import { Graph } from "./graph.js";
import { loadEvidence, loadFolder } from "./node.js";
import type { Interaction, Provenance, WasmsDocument } from "./types.js";
import { independent, verifyGraph } from "./verify.js";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const NAMES = ["simple-spa", "graphql-api", "oauth-flow", "soap-service"];

/** An example with every verified flag cleared, as a model fresh from an importer would be. */
async function unverified(name: string) {
  const { graph } = await loadFolder(join(EXAMPLES, name));
  const clear = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(clear);
    else if (v && typeof v === "object") {
      const p = (v as { provenance?: Provenance }).provenance;
      if (p) p.verified = false;
      Object.values(v).forEach(clear);
    }
  };
  const docs = graph.all().map((d) => structuredClone(d));
  clear(docs);
  return { graph: new Graph(docs), exchanges: await loadEvidence(join(EXAMPLES, name)) };
}

const evidenceBacked = (graph: Graph) => graph.interactions.flatMap((i) => (i.observations ?? []).filter((o) => o.evidence?.length).map((o) => ({ id: o.id, origin: (o.provenance ?? i.provenance).origin })));

describe("verifyGraph", () => {
  it("marks the examples' evidence-backed Observations verified, except those recorded from their own exchanges", async () => {
    let checked = 0;
    let self = 0;
    for (const name of NAMES) {
      const { graph, exchanges } = await unverified(name);
      const { documents, report } = verifyGraph(graph, { exchanges });
      const backed = evidenceBacked(graph);
      const expected = backed.filter((b) => b.origin !== "observed").map((b) => b.id);
      checked += expected.length;
      self += backed.length - expected.length;
      expect(report.verified.filter((f) => f.rule === "evidence").map((f) => f.id).sort(), name).toEqual(expected.sort());
      expect(report.unverified, name).toEqual([]);
      // Observed ones pass, but their exchanges are where they came from: they stay unverified.
      expect(report.selfRecorded.map((f) => f.id).sort(), name).toEqual(backed.filter((b) => b.origin === "observed").map((b) => b.id).sort());
      // The Observations get their own provenance: the origin they inherited, the evidence they were checked against.
      const after = new Graph(graph.all().map((d) => documents.find((x) => x.id === d.id) ?? d));
      for (const b of backed.filter((x) => x.origin !== "observed")) expect(after.observation(b.id)!.observation.provenance, `${name} ${b.id}`).toMatchObject({ origin: b.origin, verified: true });
      // Observations without evidence are left alone.
      for (const i of after.interactions) for (const o of i.observations ?? []) if (!o.evidence?.length) expect(o.provenance?.verified ?? false).toBe(false);
      // Verifying again changes nothing.
      expect(verifyGraph(after, { exchanges }).documents).toEqual([]);
    }
    // simple-spa's manual Observation and soap-service's documented one; five were recorded from traffic.
    expect([checked, self]).toEqual([2, 5]);
  });

  it("records the evidence check on Observations verified only through their Interaction", async () => {
    const { graph } = await loadFolder(join(EXAMPLES, "simple-spa"));
    const { report, documents } = verifyGraph(graph, { exchanges: await loadEvidence(join(EXAMPLES, "simple-spa")) });
    expect(report.verified.map((f) => f.detail)).toEqual(expect.arrayContaining([expect.stringMatching(/verified only through its Interaction/)]));
    expect(verifyGraph(new Graph(graph.all().map((d) => documents.find((x) => x.id === d.id) ?? d)), { exchanges: await loadEvidence(join(EXAMPLES, "simple-spa")) }).report.confirmed.length).toBe(1);
  });

  it("does not verify an Observation its evidence contradicts, or whose evidence is missing", async () => {
    const { graph, exchanges } = await unverified("simple-spa");
    const docs = graph.all().map((d) => structuredClone(d));
    const login = docs.find((d) => d.id === "int_01M8QEDC0S000000000000000S") as Interaction;
    // The rate-limited Observation recorded as a 200: its own signature (429) no longer agrees with the disposition's status.
    const limited = login.observations!.find((o) => o.id === "obs_01M8QEDC170000000000000017")!;
    limited.response!.signature = [{ condition: "$statusCode == 200" }];
    const valid = login.observations!.find((o) => o.id === "obs_01M8QEDC150000000000000015")!;
    valid.response!.status = 201;
    const order = docs.find((d) => d.id === "int_01M8QEDC0W000000000000000W") as Interaction;
    order.observations!.find((o) => o.id === "obs_01M8QEDC1C000000000000001C")!.evidence!.push({ ref: `sha256:${"0".repeat(64)}` });
    const { report } = verifyGraph(new Graph(docs), { exchanges });
    expect(report.verified.filter((f) => f.rule === "evidence")).toEqual([]);
    expect(report.unverified.map((u) => `${u.id} ${u.status}`).sort()).toEqual([
      "obs_01M8QEDC150000000000000015 contradicted",
      "obs_01M8QEDC170000000000000017 contradicted",
      "obs_01M8QEDC1C000000000000001C missing",
    ]);
    expect(report.unverified.find((u) => u.id === "obs_01M8QEDC150000000000000015")!.detail).toMatch(/recorded status 201/);
    // WASMS-A001 still judges as before: it reports the signature failure, not the status difference.
    const a001 = analyzeGraph(new Graph(docs), { exchanges, rules: ["WASMS-A001"] }).map((r) => r.id);
    expect(a001).toEqual(["obs_01M8QEDC170000000000000017"]);
  });

  it("verifies a fact recorded by two independent sources", () => {
    const prov = (p: Partial<Provenance>): Provenance => ({ origin: "observed", verified: false, confidence: 0.8, ...p });
    const doc = (id: string, provenance: Provenance, extra: object = {}) =>
      ({ $schema: "https://wasms.dev/schemas/0.6/core/shape.json", id, applicationRef: "app_01M8QEDC0000000000000000A0", name: id, kind: "string", provenance, ...extra }) as unknown as WasmsDocument;
    const docs = [
      doc("shp_01M8QEDC0000000000000000S1", prov({ source: "wasms import har", corroboratedBy: [{ origin: "documented", source: "wasms import openapi" }] })),
      doc("shp_01M8QEDC0000000000000000S2", prov({ origin: "inferred", source: "llm:model-a", corroboratedBy: [{ origin: "inferred", source: "llm:model-b" }] })),
      doc("shp_01M8QEDC0000000000000000S3", prov({ origin: "inferred", source: "llm:model-a", corroboratedBy: [{ origin: "observed", source: "http-engine" }] })),
      doc("shp_01M8QEDC0000000000000000S4", prov({ source: "wasms import har", corroboratedBy: [{ origin: "observed", source: "wasms import har", sourceRef: "other.har" }] })),
      doc("shp_01M8QEDC0000000000000000S5", prov({ corroboratedBy: [{ origin: "observed", source: "http-engine" }] })),
    ];
    const { report, documents } = verifyGraph(new Graph(docs), { exchanges: new Map() });
    expect(report.verified.map((f) => f.id).sort()).toEqual(["shp_01M8QEDC0000000000000000S1", "shp_01M8QEDC0000000000000000S3"]);
    expect(documents.map((d) => (d as { provenance: Provenance }).provenance.verified)).toEqual([true, true]);
    // Two language models are not independent; one source twice is one source; an unnamed source counts for nothing.
    expect(independent({ origin: "inferred", source: "a" }, { origin: "inferred", source: "b" })).toBe(false);
    expect(independent({ origin: "inferred", source: "llm" }, { origin: "observed", source: "har" })).toBe(true);
    expect(independent({ origin: "observed" }, { origin: "observed", source: "har" })).toBe(false);
  });

  it("counts an Interaction documented by a spec and seen in traffic as corroborated", () => {
    const interaction = {
      $schema: "https://wasms.dev/schemas/0.6/core/interaction.json",
      id: "int_01M8QEDC0000000000000000I1",
      interfaceRef: "ifc_01M8QEDC0000000000000000F1",
      name: "List",
      protocol: "rest",
      representation: { method: "GET", path: "/list" },
      provenance: { origin: "documented", verified: false, confidence: 0.8, source: "wasms import openapi" },
      observations: [{ id: "obs_01M8QEDC0000000000000000O1", stateRef: "st_01M8QEDC0000000000000000T1", provenance: { origin: "observed", verified: false, confidence: 0.9, source: "wasms import har" } }],
    } as unknown as WasmsDocument;
    const { report } = verifyGraph(new Graph([interaction]), { exchanges: new Map() });
    expect(report.verified).toEqual([{ id: interaction.id, doc: interaction.id, rule: "corroboration", detail: "recorded by wasms import openapi (documented) and wasms import har (observed)" }]);
  });

  it("reports an observed Observation that a second source verifies as verified, not as open", async () => {
    const { graph, exchanges } = await unverified("simple-spa");
    const docs = graph.all().map((d) => structuredClone(d));
    const self = verifyGraph(graph, { exchanges }).report.selfRecorded[0]!;
    const interaction = docs.find((d) => d.id === self.doc) as Interaction;
    interaction.observations!.find((o) => o.id === self.id)!.provenance = { origin: "observed", verified: false, confidence: 0.9, source: "wasms import har", corroboratedBy: [{ origin: "observed", source: "http-engine" }] };
    const { report } = verifyGraph(new Graph(docs), { exchanges });
    expect(report.verified.find((f) => f.id === self.id)?.rule).toBe("corroboration");
    expect(report.selfRecorded.find((f) => f.id === self.id)?.verified).toBe(true);
  });

  it("says which signature leaves an exchange undecided", async () => {
    const { graph, exchanges } = await unverified("simple-spa");
    const docs = graph.all().map((d) => structuredClone(d));
    const self = verifyGraph(graph, { exchanges }).report.selfRecorded[0]!;
    const interaction = docs.find((d) => d.id === self.doc) as Interaction;
    const o = interaction.observations!.find((x) => x.id === self.id)!;
    delete o.response!.signature;
    const iface = docs.find((d) => d.id === interaction.interfaceRef) as unknown as { defaultSignatures: Record<string, unknown> };
    iface.defaultSignatures = { [o.disposition!]: [{ condition: "$statusCode == 299" }] };
    const { report } = verifyGraph(new Graph(docs), { exchanges });
    expect(report.unverified.find((u) => u.id === self.id)).toMatchObject({ status: "undecided", detail: expect.stringMatching(new RegExp(`does not match the Interface's ${o.disposition} signature`)) });
  });
});
