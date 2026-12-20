import { typeOfId, type AnalysisResult, type Graph, type Interaction, type LintFinding, type Workflow } from "@wasms/core";
import type { Cell } from "../../model/describe";
import { dotClass, type VNode } from "./model";

/**
 * Lenses colour the overview and focus drawings by one question at a time
 * (plan 5.3). Each returns, per node, a colour class, an optional note, and
 * whether the node is beside the point and should fade.
 */
export const LENSES = [
  { id: "default", label: "Default" },
  { id: "authorization", label: "Authorization" },
  { id: "workflow", label: "Workflow" },
  { id: "validation", label: "Validation" },
  { id: "provenance", label: "Provenance" },
  { id: "review", label: "Review status" },
] as const;
export type LensId = (typeof LENSES)[number]["id"];

export interface LensMark {
  cls?: string;
  note?: string;
  dim?: boolean;
}

export interface LensInput {
  lens: LensId;
  /** Authorization: the State whose results colour the Interactions. */
  stateId?: string;
  /** Workflow: the Workflow whose Interactions are picked out. */
  workflowId?: string;
  findings?: Map<string, LintFinding[]>;
  analysis?: AnalysisResult[];
  /** Per Interaction, each State's cell (from the authorization matrix). */
  cells?: Map<string, Map<string, Cell>>;
}

/** Legend entries for a lens: colour class and meaning. */
export function legendOf(lens: LensId): Array<{ cls: string; label: string }> {
  switch (lens) {
    case "authorization":
      return [
        { cls: "lk-d-allowed", label: "allowed" },
        { cls: "lk-d-denied", label: "denied" },
        { cls: "lk-d-unauthenticated", label: "unauthenticated" },
        { cls: "lk-d-untested", label: "untested" },
        { cls: "lk-d-not-found", label: "not found" },
        { cls: "lk-d-error", label: "error" },
      ];
    case "validation":
      return [
        { cls: "lk-lv-error", label: "error" },
        { cls: "lk-lv-mapped", label: "mapped" },
        { cls: "lk-lv-scan-ready", label: "scan-ready" },
        { cls: "lk-lv-analysis", label: "analysis only" },
      ];
    case "provenance":
      return [
        { cls: "lk-lp-observed", label: "observed" },
        { cls: "lk-lp-documented", label: "documented" },
        { cls: "lk-lp-inferred", label: "inferred" },
        { cls: "lk-lp-manual", label: "manual" },
      ];
    case "review":
      return [
        { cls: "lk-lr-unreviewed", label: "unreviewed" },
        { cls: "lk-lr-in-progress", label: "in progress" },
        { cls: "lk-lr-reviewed", label: "reviewed" },
        { cls: "lk-lr-out-of-scope", label: "out of scope" },
      ];
    case "workflow":
      return [{ cls: "lk-lw-hit", label: "used by the Workflow" }];
    default:
      return [];
  }
}

/** Interactions a Workflow's steps and teardown use, and those of the Workflows it runs. */
export function interactionsOfWorkflow(graph: Graph, workflowId: string, seen = new Set<string>()): Set<string> {
  const out = new Set<string>();
  if (seen.has(workflowId)) return out;
  seen.add(workflowId);
  const wf = graph.get(workflowId) as Workflow | undefined;
  for (const step of [...(wf?.steps ?? []), ...(wf?.teardown ?? [])]) {
    if (step.interactionRef) out.add(step.interactionRef);
    if (step.workflowRef) for (const id of interactionsOfWorkflow(graph, step.workflowRef, seen)) out.add(id);
  }
  return out;
}

/** Marks for the drawn nodes; nodes a lens has nothing to say about get none. */
export function lensMarks(graph: Graph, nodes: VNode[], input: LensInput): Map<string, LensMark> {
  const out = new Map<string, LensMark>();
  const { lens } = input;
  if (lens === "default") return out;
  const interactionsUnder = (v: VNode): Interaction[] => (v.type === "interface" && v.collapsed !== undefined ? graph.interactionsOf(v.id) : []);
  const count = (classes: string[]) => {
    const tally = new Map<string, number>();
    for (const c of classes) tally.set(c, (tally.get(c) ?? 0) + 1);
    return [...tally].map(([c, n]) => `${n} ${c.replace(/^[a-z]+-/, "").replace(/-/g, " ")}`).join(" · ");
  };

  if (lens === "authorization") {
    const state = input.stateId;
    const classOf = (id: string) => {
      const cell = state ? input.cells?.get(id)?.get(state) : undefined;
      return cell ? dotClass(cell) : undefined;
    };
    for (const v of nodes) {
      if (v.type === "interaction") {
        const c = classOf(v.id);
        out.set(v.id, c && c !== "d-na" ? { cls: `lk-${c}` } : { dim: true });
      } else if (interactionsUnder(v).length) {
        const classes = interactionsUnder(v)
          .map((i) => classOf(i.id))
          .filter((c): c is string => !!c && c !== "d-na");
        out.set(v.id, classes.length ? { note: count(classes) } : { dim: true });
      } else if (v.id === state) out.set(v.id, { cls: "lk-lw-hit" });
      else if (v.family !== "zone" && v.family !== "root") out.set(v.id, { dim: true });
    }
    return out;
  }

  if (lens === "workflow") {
    const used = input.workflowId ? interactionsOfWorkflow(graph, input.workflowId) : new Set<string>();
    for (const v of nodes) {
      if (v.type === "interaction") out.set(v.id, used.has(v.id) ? { cls: "lk-lw-hit" } : { dim: true });
      else if (interactionsUnder(v).length) {
        const n = interactionsUnder(v).filter((i) => used.has(i.id)).length;
        out.set(v.id, n ? { cls: "lk-lw-hit", note: `${n} used` } : { dim: true });
      } else if (v.id === input.workflowId) out.set(v.id, { cls: "lk-lw-hit" });
      else if (v.family !== "zone" && v.family !== "root") out.set(v.id, { dim: true });
    }
    return out;
  }

  if (lens === "validation") {
    const analysed = new Map<string, number>();
    for (const r of input.analysis ?? []) {
      const owner = graph.observation(r.id)?.interaction.id ?? r.id;
      analysed.set(owner, (analysed.get(owner) ?? 0) + 1);
    }
    const levelOf = (id: string): string | undefined => {
      const findings = input.findings?.get(id) ?? [];
      for (const level of ["error", "mapped", "scan-ready"] as const) if (findings.some((f) => f.level === level)) return level;
      return analysed.has(id) ? "analysis" : undefined;
    };
    for (const v of nodes) {
      const under = interactionsUnder(v);
      if (under.length) {
        const levels = under.map((i) => levelOf(i.id)).filter((l): l is string => !!l);
        const own = levelOf(v.id);
        out.set(v.id, own || levels.length ? { ...(own ? { cls: `lk-lv-${own}` } : {}), ...(levels.length ? { note: count(levels.map((l) => `lv-${l}`)) } : {}) } : { dim: true });
        continue;
      }
      const level = levelOf(v.id);
      const n = (input.findings?.get(v.id)?.length ?? 0) + (analysed.get(v.id) ?? 0);
      out.set(v.id, level ? { cls: `lk-lv-${level}`, note: `${n} ${n === 1 ? "result" : "results"}` } : { dim: v.family !== "zone" && v.family !== "root" });
    }
    return out;
  }

  if (lens === "provenance") {
    for (const v of nodes) {
      const under = interactionsUnder(v);
      if (under.length) {
        out.set(v.id, { note: count(under.map((i) => `lp-${i.provenance?.origin ?? "unknown"}`)) });
        continue;
      }
      const p = (graph.get(v.id) as { provenance?: { origin?: string; verified?: boolean; confidence?: number } } | undefined)?.provenance;
      if (!p?.origin) continue;
      out.set(v.id, { cls: `lk-lp-${p.origin}`, note: `${p.origin}${p.verified ? " · verified" : " · unverified"}${p.confidence !== undefined ? ` · ${p.confidence}` : ""}` });
    }
    return out;
  }

  // Review status: Interactions, Workflows and Shapes carry it (schemas/meta/navigation.json); it defaults to unreviewed.
  for (const v of nodes) {
    const under = interactionsUnder(v);
    if (under.length) {
      out.set(v.id, { note: count(under.map((i) => `lr-${i.reviewStatus ?? "unreviewed"}`)) });
      continue;
    }
    const doc = graph.get(v.id) as { reviewStatus?: string } | undefined;
    if (doc && (v.type === "interaction" || v.type === "workflow" || v.type === "shape")) out.set(v.id, { cls: `lk-lr-${doc.reviewStatus ?? "unreviewed"}` });
    else if (typeOfId(v.id) && v.family !== "zone" && v.family !== "root") out.set(v.id, { dim: true });
  }
  return out;
}

/** The theme colour (a CSS custom property) of a lens class, for nodes, the legend and exports. */
export function lensColorVar(cls: string): string {
  const key = cls.replace(/^lk-/, "");
  const fixed: Record<string, string> = {
    "d-untested": "--fg-3",
    "d-none": "--d-other",
    "lv-error": "--v-error",
    "lv-mapped": "--v-mapped",
    "lv-scan-ready": "--v-scan-ready",
    "lv-analysis": "--accent",
    "lp-observed": "--d-allowed",
    "lp-documented": "--m-get",
    "lp-inferred": "--sev-medium",
    "lp-manual": "--fg-2",
    "lr-unreviewed": "--fg-3",
    "lr-in-progress": "--v-mapped",
    "lr-reviewed": "--d-allowed",
    "lr-out-of-scope": "--line-strong",
    "lw-hit": "--accent",
  };
  return fixed[key] ?? (key.startsWith("d-") ? `--${key}` : "--accent");
}
