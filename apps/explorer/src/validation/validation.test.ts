import type { WasmsDocument } from "@wasms/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BundledBackend } from "../backends/bundled";
import { DELTA_DEBOUNCE_MS, ValidationClient } from "./client";
import { ValidationEngine } from "./engine";
import type { FromWorker } from "./protocol";

const loaded = await new BundledBackend().loadApp("simple-spa");
const docs = loaded.documents.map((d) => d.doc);
const interaction = docs.find((d) => d.id.startsWith("int_"))!;

describe("ValidationEngine", () => {
  it("validates a full load, then applies deltas to its own copy", () => {
    const engine = new ValidationEngine();
    const first = engine.handle({ type: "load", generation: 1, documents: docs, evidence: loaded.evidence });
    expect(first).toMatchObject({ type: "result", generation: 1 });
    const errors = (r: FromWorker) => (r.type === "result" ? r.findings.filter((f) => f.level === "error") : []);
    expect(errors(first)).toEqual([]);

    const broken = { ...interaction, interfaceRef: "ifc_01M8QEDC0000000000000000ZZ" } as WasmsDocument;
    const second = engine.handle({ type: "delta", generation: 2, upsert: [broken], remove: [] });
    expect(errors(second).map((f) => f.rule)).toContain("WASMS-L002");

    const third = engine.handle({ type: "delta", generation: 3, upsert: [interaction], remove: [] });
    expect(errors(third)).toEqual([]);
  });

  it("reports evidence references that are not stored", () => {
    const engine = new ValidationEngine();
    const result = engine.handle({ type: "load", generation: 1, documents: docs, evidence: [] });
    expect(result.type === "result" && result.findings.some((f) => f.rule === "WASMS-L002" && f.message.includes("evidence"))).toBe(true);
  });
});

describe("ValidationClient (main-thread fallback)", () => {
  afterEach(() => vi.useRealTimers());

  it("batches edits into one delta per debounce window and drops stale results", async () => {
    vi.useFakeTimers();
    const results: FromWorker[] = [];
    const client = new ValidationClient((r) => results.push(r));
    client.load(docs, loaded.evidence);
    client.change([{ ...interaction, name: "a" } as WasmsDocument]);
    client.change([{ ...interaction, name: "b" } as WasmsDocument]);
    // Timers of 0 ms run after 1 ms under fake timers.
    await vi.advanceTimersByTimeAsync(1);
    expect(results.map((r) => r.generation)).toEqual([1]);
    expect(client.generation).toBe(1);
    await vi.advanceTimersByTimeAsync(DELTA_DEBOUNCE_MS);
    expect(client.generation).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(results.map((r) => r.generation)).toEqual([1, 2]);

    // A load while a delta is in flight makes the delta's result stale.
    client.change([interaction]);
    client.flush();
    client.load(docs, loaded.evidence);
    await vi.advanceTimersByTimeAsync(1);
    expect(results.map((r) => r.generation)).toEqual([1, 2, 4]);
    client.dispose();
  });

  it("cancels an upsert followed by a removal of the same id", async () => {
    vi.useFakeTimers();
    const client = new ValidationClient(() => {});
    client.load(docs, loaded.evidence);
    client.change([interaction], []);
    client.change([], [interaction.id]);
    expect(client.flush()).toBe(2);
    client.dispose();
  });
});
