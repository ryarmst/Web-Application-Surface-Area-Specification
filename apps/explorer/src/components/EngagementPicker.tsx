import type { Graph } from "@wasms/core";
import { useEngagement } from "../store/engagement";
import { useExplorer } from "../store/explorer";
import { layoutStore } from "../store/layout";

/** Chooses the Engagement whose scope Surface, Graph and Matrix apply. Shown once the application has one. */
export function EngagementPicker({ graph, className = "inline-field" }: { graph: Graph; className?: string }) {
  const slug = useExplorer((s) => s.app?.summary.slug);
  const engagement = useEngagement(graph);
  if (!slug || !graph.engagements.length) return null;
  return (
    <label className={className}>
      Engagement{" "}
      <select
        aria-label="Engagement"
        title="Interactions this Engagement leaves out do not count as untested"
        value={engagement?.id ?? ""}
        onChange={(e) => layoutStore.getState().chooseEngagement(slug, e.target.value || undefined)}
      >
        <option value="">None</option>
        {graph.engagements.map((e) => (
          <option key={e.id} value={e.id}>
            {e.name}
          </option>
        ))}
      </select>
    </label>
  );
}
