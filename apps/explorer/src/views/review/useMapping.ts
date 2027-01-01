import type { Exchange, Graph, WasmsDocument } from "@wasms/core";
import { checkMapping, type MappingReport } from "@wasms/materialize";
import { useEffect, useRef, useState } from "react";
import type { LoadedApp } from "../../store/explorer";

/** The most exchanges read without being asked. Each is one file. */
const AT_ONCE = 500;

export interface MappingState {
  status: "waiting" | "running" | "done" | "failed";
  report?: MappingReport;
  message?: string;
  /** Starts the check where there are too many exchanges to read unasked. */
  run(): void;
}

const claims = (doc: WasmsDocument | undefined) => JSON.stringify(doc, (key, value: unknown) => (key === "provenance" ? undefined : value));

/** Whether two versions of a model say the same. Accepting a fact changes only its provenance, which the checks do not read. */
export function sameClaims(a: Graph, b: Graph): boolean {
  if (a.documents.size !== b.documents.size) return false;
  for (const [id, { doc }] of b.documents) {
    const before = a.get(id);
    if (before !== doc && (!before || claims(before) !== claims(doc))) return false;
  }
  return true;
}

/** Compares the recorded traffic with the model (WASMS-M002 to M007), again whenever the model says something else. */
export function useMapping(app: LoadedApp): MappingState {
  const { backend, graph, evidence } = app;
  const { slug } = app.summary;
  const [asked, setAsked] = useState(false);
  const [state, setState] = useState<Omit<MappingState, "run">>({ status: "waiting" });
  /** Exchanges read so far. They are content-addressed, so they never change, and go when the view closes. */
  const read = useRef(new Map<string, Exchange>());
  const checked = useRef<{ graph: Graph; evidence: string[] }>(undefined);
  const wanted = asked || evidence.length <= AT_ONCE;

  useEffect(() => {
    if (!wanted) return;
    const last = checked.current;
    if (last && last.evidence === evidence && sameClaims(last.graph, graph)) {
      // A change was undone before its check ended.
      setState((s) => (s.status === "running" ? { ...s, status: "done" } : s));
      return;
    }
    let live = true;
    const check = async () => {
      setState((s) => ({ ...s, status: "running" }));
      try {
        const missing = evidence.filter((h) => !read.current.has(h));
        for (let i = 0; i < missing.length && live; i += 32) for (const e of await Promise.all(missing.slice(i, i + 32).map((h) => backend.getExchange(slug, h)))) if (e) read.current.set(e.hash, e);
        if (!live) return;
        const report = await checkMapping(graph, evidence.flatMap((h) => read.current.get(h) ?? []));
        if (!live) return;
        checked.current = { graph, evidence };
        setState({ status: "done", report });
      } catch (err) {
        if (live) setState({ status: "failed", message: err instanceof Error ? err.message : String(err) });
      }
    };
    // Typing in the form changes the model with every field.
    const timer = setTimeout(() => void check(), last ? 400 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, backend, slug, graph, evidence]);

  return { ...state, run: () => setAsked(true) };
}
