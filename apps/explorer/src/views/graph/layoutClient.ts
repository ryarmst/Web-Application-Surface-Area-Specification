import type { ElkNode } from "elkjs/lib/elk-api";

type Pending = { resolve(result: ElkNode): void; reject(error: Error): void };

/**
 * Lays out graphs in a worker. A newer request supersedes older ones: their
 * promises reject with a "superseded" error that callers ignore. Without
 * Worker support (tests), ELK runs on the main thread.
 */
export class LayoutClient {
  #worker?: Worker;
  #next = 0;
  #pending = new Map<number, Pending>();

  constructor() {
    if (typeof Worker === "undefined") return;
    try {
      this.#worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
      this.#worker.onmessage = (event: MessageEvent<{ id: number; result?: ElkNode; error?: string }>) => {
        const p = this.#pending.get(event.data.id);
        if (!p) return;
        this.#pending.delete(event.data.id);
        if (event.data.result) p.resolve(event.data.result);
        else p.reject(new Error(event.data.error ?? "layout failed"));
      };
      this.#worker.onerror = () => this.#failAll("The layout worker stopped.");
    } catch {
      this.#worker = undefined;
    }
  }

  layout(graph: ElkNode): Promise<ElkNode> {
    const id = ++this.#next;
    for (const [older, p] of this.#pending) {
      p.reject(new Superseded());
      this.#pending.delete(older);
    }
    if (!this.#worker) return import("elkjs/lib/elk.bundled.js").then(({ default: ELK }) => new ELK().layout(graph));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker!.postMessage({ id, graph });
    });
  }

  dispose(): void {
    this.#failAll("closed");
    this.#worker?.terminate();
  }

  #failAll(message: string) {
    for (const p of this.#pending.values()) p.reject(new Error(message));
    this.#pending.clear();
  }
}

export class Superseded extends Error {
  constructor() {
    super("superseded");
  }
}
