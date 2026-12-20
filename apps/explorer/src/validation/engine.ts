import { ANALYSIS_RULES, Graph, analyzeGraph, lintGraph, type WasmsDocument } from "@wasms/core";

const MODEL_RULES = Object.keys(ANALYSIS_RULES).filter((id) => !ANALYSIS_RULES[id]!.evidence);
import type { FromWorker, ToWorker } from "./protocol";

/**
 * Holds its own copy of the documents and re-runs lint and the analysis rules on every message.
 * Runs inside the worker, or on the main thread where workers are unavailable.
 */
export class ValidationEngine {
  readonly #documents = new Map<string, WasmsDocument>();
  #evidence = new Set<string>();

  handle(message: ToWorker): FromWorker {
    try {
      if (message.type === "load") {
        this.#documents.clear();
        for (const d of message.documents) this.#documents.set(d.id, d);
        this.#evidence = new Set(message.evidence);
      } else {
        for (const id of message.remove) this.#documents.delete(id);
        for (const d of message.upsert) this.#documents.set(d.id, d);
        for (const hash of message.evidence ?? []) this.#evidence.add(hash);
      }
      const started = performance.now();
      const graph = new Graph([...this.#documents.values()]);
      const findings = lintGraph(graph, { evidence: this.#evidence });
      const analysis = analyzeGraph(graph, { rules: MODEL_RULES });
      return { type: "result", generation: message.generation, findings, analysis, ms: Math.round(performance.now() - started) };
    } catch (err) {
      return { type: "failed", generation: message.generation, message: err instanceof Error ? err.message : String(err) };
    }
  }
}
