import type { LintFinding, WasmsDocument } from "@wasms/core";

/** Messages to the validation worker. `generation` orders replies; stale ones are dropped. */
export type ToWorker =
  | { type: "load"; generation: number; documents: WasmsDocument[]; evidence: string[] }
  | { type: "delta"; generation: number; upsert: WasmsDocument[]; remove: string[]; evidence?: string[] };

export type FromWorker =
  | { type: "result"; generation: number; findings: LintFinding[]; ms: number }
  | { type: "failed"; generation: number; message: string };
