import { lazy, Suspense } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary";
import type { Route } from "../routing";
import { useExplorer } from "../store/explorer";
import { SurfaceView } from "./surface/SurfaceView";

// Views other than the default load on first use.
const GraphView = lazy(() => import("./graph/GraphView"));
const WorkflowsView = lazy(() => import("./workflows/WorkflowsView"));
const MatrixView = lazy(() => import("./matrix/MatrixView"));
const ComposerView = lazy(() => import("./composer/ComposerView"));
const ValidatorView = lazy(() => import("./validator/ValidatorView"));
const ObjectView = lazy(() => import("./object/ObjectView"));
const ReviewView = lazy(() => import("./review/ReviewView"));
const ChangesView = lazy(() => import("./changes/ChangesView"));

export function ViewHost({ route }: { route: Extract<Route, { page: "app" }> }) {
  const graph = useExplorer((s) => s.app?.graph);
  if (!graph) return null;
  const sel = route.query.sel;
  return (
    // Keyed by application, so no view keeps state (such as typed test secrets) from the previous one.
    <ErrorBoundary key={route.slug} what="This view" retry={[graph, route]}>
      <Suspense fallback={<p className="loading">Loading view…</p>}>
        {route.view === "surface" && <SurfaceView graph={graph} sel={sel} />}
        {route.view === "graph" && <GraphView graph={graph} sel={sel} />}
        {route.view === "workflows" && <WorkflowsView graph={graph} slug={route.slug} workflowId={route.args[0]} blockId={route.query.step} sel={sel} />}
        {route.view === "matrix" && <MatrixView graph={graph} sel={sel} />}
        {route.view === "composer" && <ComposerView graph={graph} slug={route.slug} interactionId={route.args[0]} observationId={route.args[1]} />}
        {route.view === "validator" && <ValidatorView graph={graph} sel={sel} />}
        {route.view === "object" && <ObjectView graph={graph} id={route.args[0] ?? sel} />}
        {route.view === "review" && <ReviewView slug={route.slug} card={route.args[0]} show={route.query.show} type={route.query.type} sel={sel} />}
        {route.view === "changes" && <ChangesView slug={route.slug} changeset={route.args[0]} status={route.query.status} sel={sel} />}
      </Suspense>
    </ErrorBoundary>
  );
}
