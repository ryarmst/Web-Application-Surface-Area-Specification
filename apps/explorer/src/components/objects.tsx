import { typeOfId, type Graph, type ObjectType } from "@wasms/core";
import type { MouseEvent, ReactNode } from "react";
import { TYPE_META } from "../design/objectTypes";
import { nameOf } from "../model/describe";
import { navigate, useRoute, withSelection } from "../routing";

export function TypeIcon({ id, size = 14 }: { id: string; size?: number }) {
  const type = typeOfId(id);
  if (!type) return null;
  const { icon: Icon, label } = TYPE_META[type];
  return <Icon size={size} strokeWidth={1.75} className="type-icon" aria-label={label} />;
}

/** The icon of an object type, where there is no object to take it from. */
export function TypeGlyph({ type, size = 14 }: { type: ObjectType; size?: number }) {
  const Icon = TYPE_META[type].icon;
  return <Icon size={size} strokeWidth={1.75} className="type-icon" aria-hidden="true" />;
}

/** Selects an object, keeping the current view. */
export function useSelect(): (id: string | undefined) => void {
  const route = useRoute();
  return (id) => navigate(withSelection(route, id), { replace: true });
}

/** A link to an object: icon (unless `bare`) and name; clicking selects it in the current view. */
export function ObjectLink({ graph, id, bare = false, children }: { graph: Graph; id: string; bare?: boolean; children?: ReactNode }) {
  const route = useRoute();
  const exists = graph.has(id);
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    navigate(withSelection(route, id), { replace: true });
  };
  return (
    <a href={withSelection(route, id)} onClick={onClick} className={`object-link${exists ? "" : " missing"}`} title={exists ? id : `${id} does not exist`}>
      {!bare && <TypeIcon id={id} />}
      <span>{children ?? (exists ? nameOf(graph, id) : id)}</span>
    </a>
  );
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <p>{children}</p>
      {action}
    </div>
  );
}
