import type { AnalysisResult, LintFinding, WasmsDocument } from "@wasms/core";

/** Messages to the validation worker. `generation` orders replies; stale ones are dropped. */
export type ToWorker =
  | { type: "load"; generation: number; documents: WasmsDocument[]; evidence: string[] }
  | { type: "delta"; generation: number; upsert: WasmsDocument[]; remove: string[]; evidence?: string[] };

export type FromWorker =
  /** `analysis` leaves out the rules that need exchange bodies (A001, A013); the explorer runs those on request. */
  | { type: "result"; generation: number; findings: LintFinding[]; analysis: AnalysisResult[]; ms: number }
  | { type: "failed"; generation: number; message: string };
