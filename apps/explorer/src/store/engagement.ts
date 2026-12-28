import type { Engagement, Graph } from "@wasms/core";
import { useExplorer } from "./explorer";
import { layoutStore, useLayout } from "./layout";

/** The Engagement chosen for the open application, if it still exists. Without one, everything is in scope. */
export function useEngagement(graph: Graph | undefined): Engagement | undefined {
  const slug = useExplorer((s) => s.app?.summary.slug);
  const id = useLayout((s) => (slug ? s.engagements[slug] : undefined));
  return id ? graph?.engagements.find((e) => e.id === id) : undefined;
}

/** The chosen Engagement, outside React. */
export function chosenEngagement(graph: Graph, slug: string): Engagement | undefined {
  const id = layoutStore.getState().engagements[slug];
  return id ? graph.engagements.find((e) => e.id === id) : undefined;
}
