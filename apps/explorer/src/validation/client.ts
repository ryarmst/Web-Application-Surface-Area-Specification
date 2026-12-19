import type { WasmsDocument } from "@wasms/core";
import { ValidationEngine } from "./engine";
import type { FromWorker, ToWorker } from "./protocol";

/** Delay before a batch of edits is sent for full validation (plan F2). */
export const DELTA_DEBOUNCE_MS = 250;

/**
 * Sends documents to the validation worker and reports results. Edits are
 * batched into one delta per debounce window; results older than the latest
 * request are ignored.
 */
export class ValidationClient {
  #generation = 0;
  #pending = { upsert: new Map<string, WasmsDocument>(), remove: new Set<string>(), evidence: new Set<string>() };
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #post: (message: ToWorker) => void;
  readonly #worker?: Worker;

  constructor(readonly onResult: (result: FromWorker) => void) {
    const accept = (result: FromWorker) => {
      if (result.generation === this.#generation) this.onResult(result);
    };
    if (typeof Worker !== "undefined") {
      this.#worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      this.#worker.onmessage = (event: MessageEvent<FromWorker>) => accept(event.data);
      // A worker that fails to start or crashes must not leave the page waiting forever.
      const fail = (message: string) => accept({ type: "failed", generation: this.#generation, message });
      this.#worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "the validation worker stopped");
      };
      this.#worker.onmessageerror = () => fail("a validation result could not be read");
      this.#post = (message) => this.#worker!.postMessage(message);
    } else {
      const engine = new ValidationEngine();
      this.#post = (message) => setTimeout(() => accept(engine.handle(message)), 0);
    }
  }

  get generation(): number {
    return this.#generation;
  }

  load(documents: WasmsDocument[], evidence: string[]): number {
    clearTimeout(this.#timer);
    this.#pending = { upsert: new Map(), remove: new Set(), evidence: new Set() };
    this.#post({ type: "load", generation: ++this.#generation, documents, evidence });
    return this.#generation;
  }

  /** Queue an edit. Upserting and then removing the same id cancels out. `evidence` adds newly stored exchanges. */
  change(upsert: WasmsDocument[], remove: string[] = [], evidence: string[] = []): void {
    for (const hash of evidence) this.#pending.evidence.add(hash);
    for (const d of upsert) {
      this.#pending.remove.delete(d.id);
      this.#pending.upsert.set(d.id, d);
    }
    for (const id of remove) {
      this.#pending.upsert.delete(id);
      this.#pending.remove.add(id);
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), DELTA_DEBOUNCE_MS);
  }

  flush(): number {
    clearTimeout(this.#timer);
    const { upsert, remove, evidence } = this.#pending;
    if (upsert.size || remove.size || evidence.size) {
      this.#pending = { upsert: new Map(), remove: new Set(), evidence: new Set() };
      this.#post({ type: "delta", generation: ++this.#generation, upsert: [...upsert.values()], remove: [...remove], evidence: [...evidence] });
    }
    return this.#generation;
  }

  /** Drops pending edits and ignores every result still in flight. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#pending = { upsert: new Map(), remove: new Set(), evidence: new Set() };
    this.#generation++;
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#worker?.terminate();
  }
}
