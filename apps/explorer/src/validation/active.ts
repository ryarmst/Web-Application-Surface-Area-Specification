import type { AnalysisResult, Graph, Suppression } from "@wasms/core";
import { useMemo } from "react";
import { useExplorer } from "../store/explorer";

/**
 * The analysis results that count: those from the last validation and the
 * last evidence check (for objects that still exist), less the suppressed
 * ones. The Validator, the status bar, the validation lens and the Glossary
 * all count these, so they agree.
 */
export function activeAnalysis(graph: Graph | undefined, analysis: AnalysisResult[], evidence: AnalysisResult[], suppressions: Suppression[]): AnalysisResult[] {
  const suppressed = new Set(suppressions.map((s) => s.key));
  return [...analysis, ...evidence.filter((r) => !!graph?.has(r.id))].filter((r) => !suppressed.has(r.key));
}

export function useActiveAnalysis(): AnalysisResult[] {
  const graph = useExplorer((s) => s.app?.graph);
  const analysis = useExplorer((s) => s.validation.analysis);
  const evidence = useExplorer((s) => s.evidenceCheck.results);
  const suppressions = useExplorer((s) => s.suppressions);
  return useMemo(() => activeAnalysis(graph, analysis, evidence, suppressions), [graph, analysis, evidence, suppressions]);
}
