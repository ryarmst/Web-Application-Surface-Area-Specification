import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { onObjectContextMenu, useSelectInRoute } from "../../actions/ContextMenu";
import { TypeIcon } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { useRoute } from "../../routing";
import { useExplorer } from "../../store/explorer";
import { layoutStore, useLayout } from "../../store/layout";
import { ancestorsOf, countLeaves, filterTree, flatten, reviewTree, siteTree, typeTree, type Grouping, type TreeNode } from "./trees";

const GROUPINGS: Array<{ value: Grouping; label: string }> = [
  { value: "site", label: "Site map" },
  { value: "type", label: "By type" },
  { value: "review", label: "Review" },
];

const ROW = 24;

/** Trees with at most this many objects start fully open. */
const FULLY_OPEN = 150;

/** The model as a tree, in one of three groupings (plan 4.2). Rows are virtualised. */
export function ModelExplorer() {
  const graph = useExplorer((s) => s.app?.graph);
  const validation = useExplorer((s) => s.validation.byId);
  const grouping = useLayout((s) => s.explorerGrouping);
  const route = useRoute();
  const select = useSelectInRoute();
  const sel = route.page === "app" ? route.query.sel : undefined;
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const scroller = useRef<HTMLDivElement>(null);

  // Validation results only shape the review grouping; other groupings ignore them.
  const reviewInput = grouping === "review" ? validation : undefined;
  const tree = useMemo(() => {
    if (!graph) return [];
    return grouping === "site" ? siteTree(graph) : grouping === "type" ? typeTree(graph) : reviewTree(graph, reviewInput!);
  }, [graph, grouping, reviewInput]);

  // Small models start fully open; larger ones show the top two levels. The selection's branches open when it changes.
  const appId = graph?.application?.id;
  useEffect(() => {
    const all = tree.reduce((n, t) => n + countLeaves(t), 0);
    const keys: string[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const n of nodes) {
        if (!n.children) continue;
        if (all <= FULLY_OPEN || depth < 2) keys.push(n.key);
        walk(n.children, depth + 1);
      }
    };
    walk(tree, 0);
    setExpanded(new Set(keys));
  }, [appId, grouping]); // eslint-disable-line react-hooks/exhaustive-deps
  const selId = sel && graph?.observation(sel) ? graph.observation(sel)!.interaction.id : sel;
  useEffect(() => {
    if (!selId) return;
    const keys = ancestorsOf(tree, selId);
    if (keys.some((k) => !expanded.has(k))) setExpanded((e) => new Set([...e, ...keys]));
  }, [selId, tree]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => filterTree(tree, filter), [tree, filter]);
  const rows = useMemo(() => flatten(filtered, expanded, !!filter.trim()), [filtered, expanded, filter]);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 12 });

  // Scroll to a new selection once its row exists: opening its branches adds the row a render later.
  const pendingScroll = useRef<string | undefined>(undefined);
  useEffect(() => {
    pendingScroll.current = selId;
  }, [selId]);
  useEffect(() => {
    if (!pendingScroll.current || pendingScroll.current !== selId) return;
    const index = rows.findIndex((r) => r.node.id === selId);
    if (index < 0) return;
    pendingScroll.current = undefined;
    virtual.scrollToIndex(index, { align: "auto" });
  }, [selId, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!graph) return null;

  const toggle = (key: string, open?: boolean) =>
    setExpanded((e) => {
      const next = new Set(e);
      if (open ?? !next.has(key)) next.add(key);
      else next.delete(key);
      return next;
    });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...scroller.current!.querySelectorAll<HTMLButtonElement>("button.tree-row")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const row = rows[Number(buttons[i]!.dataset.index)];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      buttons[i + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && row?.node.children) {
      event.preventDefault();
      toggle(row.node.key, event.key === "ArrowRight");
    }
  };

  return (
    <div className="model-explorer">
      <div className="segmented small" role="radiogroup" aria-label="Group by">
        {GROUPINGS.map((g) => (
          <button key={g.value} role="radio" aria-checked={grouping === g.value} className={grouping === g.value ? "on" : ""} onClick={() => layoutStore.getState().setExplorerGrouping(g.value)}>
            {g.label}
          </button>
        ))}
      </div>
      <input className="filter" type="search" placeholder="Filter objects" aria-label="Filter objects" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="tree-scroll" ref={scroller} role="tree" aria-label={`Objects, ${GROUPINGS.find((g) => g.value === grouping)!.label.toLowerCase()}`} onKeyDown={onKeyDown}>
        {rows.length === 0 && <p className="muted tree-empty">{filter ? "Nothing matches." : grouping === "review" ? "Nothing needs review." : "No objects."}</p>}
        <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map((item) => {
            const { node, depth, expanded: open, count } = rows[item.index]!;
            const selected = !!node.id && node.id === selId;
            const Icon = node.type ? TYPE_META[node.type].icon : undefined;
            return (
              <button
                key={node.key}
                data-index={item.index}
                className={`tree-row${selected ? " selected" : ""}${node.children ? " branch" : ""}`}
                role="treeitem"
                aria-level={depth + 1}
                aria-expanded={node.children ? open : undefined}
                aria-selected={selected}
                style={{ transform: `translateY(${item.start}px)`, paddingLeft: 4 + depth * 14 }}
                title={node.host ? `${node.label} · Target Scope · ${node.hint}` : node.hint || node.id || node.label}
                onClick={() => {
                  if (node.id) select(node.id);
                  else toggle(node.key);
                }}
                onDoubleClick={() => node.id && node.children && toggle(node.key)}
                onContextMenu={node.id ? onObjectContextMenu(node.id) : undefined}
              >
                <span
                  className="chevron"
                  onClick={(e) => {
                    if (!node.children) return;
                    e.stopPropagation();
                    toggle(node.key);
                  }}
                >
                  {node.children ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
                </span>
                {node.id ? <TypeIcon id={node.id} /> : Icon ? <Icon size={14} strokeWidth={1.75} className="type-icon" /> : null}
                <span className="label">{node.label}</span>
                {node.host && <span className="mono muted hint host">{node.host}</span>}
                {node.children ? <span className="num muted">{count}</span> : node.hint && !node.host ? <span className="mono muted hint">{node.hint}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
