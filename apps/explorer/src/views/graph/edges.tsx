import { BaseEdge, type Edge, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { routePath, type Route } from "./routes";

export type RoutedEdge = Edge<{ route: Route }>;

/** An edge drawn along its computed route, not straight between its ends. */
const Routed = memo(function Routed({ data, label, labelBgPadding, markerEnd }: EdgeProps<RoutedEdge>) {
  const { points, label: at } = data!.route;
  return <BaseEdge path={routePath(points)} label={label} labelX={at.x} labelY={at.y} labelShowBg labelBgPadding={labelBgPadding} markerEnd={markerEnd} />;
});

export const EDGE_TYPES = { routed: Routed };
