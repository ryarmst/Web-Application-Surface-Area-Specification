import type { Graph } from "@wasms/core";
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, type NodeMouseHandler } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { Bookmark, Crosshair, Download, Maximize, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { actionsFor } from "../../actions/actions";
import { openContextMenu } from "../../actions/ContextMenu";
import { Menu, type MenuItem } from "../../components/Menu";
import { useSelect } from "../../components/objects";
import { authzMatrix } from "../../model/describe";
import { appHref, navigate, useRoute } from "../../routing";
import { notify } from "../../actions/notice";
import { EngagementPicker } from "../../components/EngagementPicker";
import { useEngagement } from "../../store/engagement";
import { useExplorer } from "../../store/explorer";
import { useActiveAnalysis } from "../../validation/active";
import { layoutStore, useLayout } from "../../store/layout";
import { EDGE_TYPES, type RoutedEdge } from "./edges";
import { fromElk, toElk } from "./layout";
import { LayoutClient, Superseded } from "./layoutClient";
import { routeEdges } from "./routes";
import { exportPng, exportSvg } from "./export";
import { LENSES, legendOf, lensColorVar, lensMarks, type LensId } from "./lenses";
import { focus as focusView, overview, type GraphViewModel } from "./model";
import { NODE_TYPES, nodeTypeOf, type FlowNode } from "./nodes";
import { authChain, dataFlow, sequence } from "./views";
import { matchingInteractions, useInteractionFilter } from "../surface/shared";

/** The graph's modes: the two drawings of the whole model, and three views of one object (plan 5.5). */
type Mode = "overview" | "focus" | "sequence" | "chain" | "flow";
const MODES: Array<{ mode: Mode; label: string; param?: "seq" | "chain" | "flow"; type?: "workflow" | "state" | "shape" }> = [
  { mode: "overview", label: "Overview" },
  { mode: "focus", label: "Focus" },
  { mode: "sequence", label: "Sequence", param: "seq", type: "workflow" },
  { mode: "chain", label: "Auth chain", param: "chain", type: "state" },
  { mode: "flow", label: "Data flow", param: "flow", type: "shape" },
];

/** Interfaces start open when the whole surface is this small. */
const OPEN_ALL_BELOW = 60;

export default function GraphView(props: { graph: Graph; sel?: string }) {
  return (
    <ReactFlowProvider>
      <GraphCanvas {...props} />
    </ReactFlowProvider>
  );
}

/**
 * The graph (plan 5): an overview of zones that open on demand, and a focus
 * mode showing an object's neighbourhood. Layout runs in a worker.
 */
function GraphCanvas({ graph, sel }: { graph: Graph; sel?: string }) {
  const route = useRoute();
  const query = route.page === "app" ? route.query : {};
  const slug = useExplorer((s) => s.app!.summary.slug);
  const select = useSelect();
  const flow = useReactFlow();
  const focusId = query.focus && graph.has(graph.observation(query.focus)?.interaction.id ?? query.focus) ? query.focus : undefined;
  // One hop by default: the immediate neighbourhood; the Hops picker goes to two or three.
  const depth = Math.min(3, Math.max(1, Number(query.depth) || 1));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(graph.interactions.length <= OPEN_ALL_BELOW ? graph.interfaces.map((i) => i.id) : []));
  const [actors, setActors] = useState(false);
  const [callouts, setCallouts] = useState(false);
  const [hover, setHover] = useState<string>();
  const hideTimer = useRef<number>(undefined);
  const savedViews = useLayout((s) => s.graphViews).filter((v) => v.slug === slug);
  const validation = useExplorer((s) => s.validation);
  const analysis = useActiveAnalysis();
  const engagement = useEngagement(graph);

  // One object's view, named in the route (seq, chain or flow), when it exists and has the right type.
  const objectOfType = (id: string | undefined, type: string) => (id && graph.get(id) && id.startsWith(`${{ workflow: "wf", state: "st", shape: "shp" }[type]}_`) ? id : undefined);
  const seqId = objectOfType(query.seq, "workflow");
  const chainId = objectOfType(query.chain, "state");
  const flowId = objectOfType(query.flow, "shape");
  const mode: Mode = focusId ? "focus" : seqId ? "sequence" : chainId ? "chain" : flowId ? "flow" : "overview";
  const lens: LensId = mode === "overview" || mode === "focus" ? ((LENSES.find((l) => l.id === query.lens)?.id ?? "default") as LensId) : "default";
  const lensState = lens === "authorization" ? (objectOfType(query.as, "state") ?? graph.states[0]?.id) : undefined;
  const lensWorkflow = lens === "workflow" ? (objectOfType(query.wf, "workflow") ?? graph.workflows[0]?.id) : undefined;

  const view: GraphViewModel = useMemo(() => {
    if (focusId) return focusView(graph, focusId, depth, engagement);
    if (seqId) return sequence(graph, seqId);
    if (chainId) return authChain(graph, chainId);
    if (flowId) return dataFlow(graph, flowId);
    return overview(graph, { expanded, actors, callouts, engagement });
  }, [engagement, graph, focusId, depth, expanded, actors, callouts, seqId, chainId, flowId]);

  const cells = useMemo(() => (lens === "authorization" ? new Map(authzMatrix(graph, engagement).map((r) => [r.interaction.id, r.cells])) : undefined), [graph, lens, engagement]);
  const lensed = useMemo(
    () => lensMarks(graph, view.nodes.filter((n) => !n.group), { lens, stateId: lensState, workflowId: lensWorkflow, findings: validation.byId, analysis, cells, engagement }),
    [engagement, graph, view, lens, lensState, lensWorkflow, validation, analysis, cells],
  );

  // The Interaction filter shared with the Surface Table: in the drawings of the whole model, Interactions
  // it leaves out fade and closed Interfaces count their matches. Views of one object ignore it.
  const [tableFilter, setTableFilter] = useInteractionFilter(slug);
  const tableLayout = useLayout((s) => s.tables.interaction);
  const filterable = mode === "overview" || mode === "focus";
  const matches = useMemo(() => (filterable ? matchingInteractions(graph, validation.byId, tableFilter, tableLayout, engagement) : undefined), [engagement, filterable, graph, validation.byId, tableFilter, tableLayout]);
  const marks = useMemo(() => {
    if (!matches) return lensed;
    const out = new Map(lensed);
    for (const v of view.nodes) {
      const mark = out.get(v.id);
      if (v.group) continue;
      if (v.type === "interaction" && !matches.has(v.id)) out.set(v.id, { ...mark, dim: true });
      else if (v.type === "interface" && v.collapsed !== undefined) {
        const all = graph.interactionsOf(v.id);
        const n = all.filter((i) => matches.has(i.id)).length;
        out.set(v.id, { ...mark, note: `${n} of ${all.length} match${mark?.note ? ` · ${mark.note}` : ""}`, ...(n === 0 ? { dim: true } : {}) });
      }
    }
    return out;
  }, [lensed, matches, view, graph]);

  // Layout in the worker; keep the last drawing until the new one is ready.
  const client = useMemo(() => new LayoutClient(), []);
  useEffect(() => () => client.dispose(), [client]);
  const [placed, setPlaced] = useState<{ view: GraphViewModel; positions: ReturnType<typeof fromElk>; routes: ReturnType<typeof routeEdges>; fitKey: string; mode: Mode; focused: boolean }>();
  const [status, setStatus] = useState<"laying-out" | "ready" | "failed">("laying-out");
  // Fit the drawing when the mode or focus changes, not on every expand.
  const fitKey = `${mode}:${focusId ?? seqId ?? chainId ?? flowId ?? ""}:${depth}:${actors}:${callouts}`;
  useEffect(() => {
    let live = true;
    setStatus("laying-out");
    client
      .layout(toElk(view))
      .then((result) => {
        if (!live) return;
        const positions = fromElk(result);
        setPlaced({ view, positions, routes: routeEdges(view, positions, result), fitKey, mode, focused: !!focusId });
        setStatus("ready");
      })
      .catch((error) => {
        if (live && !(error instanceof Superseded)) setStatus("failed");
      });
    return () => {
      live = false;
    };
  }, [view, client]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus fits the object and its direct neighbours; the rest is a pan away (the minimap shows it).
  const lastFit = useRef<string>(undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!placed || lastFit.current === placed.fitKey) return;
    lastFit.current = placed.fitKey;
    const near = placed.view.nodes.filter((n) => (n.hops ?? 0) <= 1).map((n) => ({ id: n.id }));
    // Padding is in percent of the canvas; a plain number would be pixels.
    // The drawing says how it was made, so a layout that arrives late is fitted for its own mode.
    requestAnimationFrame(() => {
      if (placed.mode === "overview" || placed.mode === "focus") {
        void flow.fitView(placed.focused ? { nodes: near, padding: "5%", maxZoom: 1.1, minZoom: 0.75, duration: 0 } : { padding: "4%", maxZoom: 1.1, minZoom: 0.5, duration: 0 });
        return;
      }
      // A view of one object reads left to right: keep the text readable and start at its left end.
      const canvas = canvasRef.current;
      const bounds = flow.getNodesBounds(placed.view.nodes.map((n) => n.id));
      if (!canvas || !bounds.width) return;
      const { clientWidth: w, clientHeight: h } = canvas;
      const zoom = Math.min(1.1, Math.max(0.8, Math.min((w - 40) / bounds.width, (h - 40) / bounds.height)));
      const x = bounds.width * zoom <= w - 40 ? (w - bounds.width * zoom) / 2 - bounds.x * zoom : 20 - bounds.x * zoom;
      void flow.setViewport({ x, y: h / 2 - (bounds.y + bounds.height / 2) * zoom, zoom }, { duration: 0 });
    });
  }, [placed, flow]);

  const selected = sel ? (graph.observation(sel)?.interaction.id ?? sel) : undefined;
  const active = hover ?? selected;
  const neighbours = useMemo(() => {
    const set = new Set<string>();
    if (!active || !placed) return set;
    set.add(active);
    for (const e of placed.view.edges) {
      if (e.source === active) set.add(e.target);
      if (e.target === active) set.add(e.source);
    }
    return set;
  }, [active, placed]);
  const fade = !!active && neighbours.size > 1;

  const stateNames = useMemo(() => new Map(graph.states.map((s) => [s.id, s.name])), [graph]);
  // Stable callbacks, so memoised nodes are not re-rendered for new function identities.
  const toggle = useCallback(
    (id: string) =>
      setExpanded((e) => {
        const next = new Set(e);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );
  const hold = useCallback((on: boolean) => {
    window.clearTimeout(hideTimer.current);
    if (!on) hideTimer.current = window.setTimeout(() => setHover(undefined), 250);
  }, []);

  // Node objects are reused while nothing about them changed, so hovering re-renders only the
  // nodes whose fading, selection or toolbar actually changes.
  const nodeCache = useRef(new Map<string, { key: string; node: FlowNode }>());
  const nodes: FlowNode[] = useMemo(() => {
    if (!placed) return [];
    const byId = new Map(placed.view.nodes.map((n) => [n.id, n]));
    const cache = nodeCache.current;
    const next = new Map<string, { key: string; node: FlowNode }>();
    const out = placed.positions
      .filter((p) => byId.has(p.id))
      .map((p): FlowNode => {
        const v = byId.get(p.id)!;
        const toolbarFor = v.id === hover || (v.id === selected && !hover);
        const mark = marks.get(v.id);
        const faded = (fade && !neighbours.has(v.id) && !v.frame) || (!active && !!mark?.dim);
        const isSelected = v.id === selected || (!!v.ref && (v.ref === sel || v.ref === selected));
        const target = v.ref ?? v.id;
        const key = `${p.x},${p.y},${p.width},${p.height},${p.parent},${isSelected},${faded},${toolbarFor},${!focusId},${mark?.cls},${mark?.note}`;
        const old = cache.get(v.id);
        if (old && old.key === key && old.node.data.v === v) {
          next.set(v.id, old);
          return old.node;
        }
        const node: FlowNode = {
          id: v.id,
          type: nodeTypeOf(v),
          position: { x: p.x, y: p.y },
          parentId: p.parent,
          width: p.width,
          height: p.height,
          style: v.frame ? { width: p.width, height: p.height } : undefined,
          selected: isSelected,
          zIndex: v.frame ? 0 : 4,
          data: {
            v,
            faded,
            mark,
            stateNames,
            onToggle: mode === "overview" ? toggle : undefined,
            hold,
            toolbar: toolbarFor && graph.has(target) ? actionsFor(target, { graph, slug, select }).filter((a) => a.primary && a.id !== "inspect" && !(focusId === target && a.id === "focus")).slice(0, 3) : undefined,
          },
        };
        next.set(v.id, { key, node });
        return node;
      });
    nodeCache.current = next;
    return out;
  }, [placed, selected, hover, fade, neighbours, stateNames, graph, slug, focusId, marks, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const edges: RoutedEdge[] = useMemo(() => {
    if (!placed) return [];
    return placed.view.edges.flatMap((e) => {
      const route = placed.routes.get(e.id);
      if (!route) return [];
      const lit = !!active && (e.source === active || e.target === active);
      return {
        id: e.id,
        type: "routed",
        source: e.source,
        target: e.target,
        data: { route },
        className: `gedge e-${e.kind}${lit ? " lit" : ""}${fade && !lit ? " faded" : ""}`,
        label: e.label ?? (lit && hover ? e.fields.join(", ") : undefined),
        labelBgPadding: [4, 2] as [number, number],
        // Above the frames, below everything in them.
        zIndex: lit ? 3 : 2,
        focusable: false,
      };
    });
  }, [placed, active, fade, hover]);

  const routeQuery = { sel, focus: focusId, depth: focusId ? String(depth) : undefined, seq: seqId, chain: chainId, flow: flowId, lens: lens === "default" ? undefined : lens, as: lens === "authorization" ? lensState : undefined, wf: lens === "workflow" ? lensWorkflow : undefined };
  const setRoute = (next: Record<string, string | undefined>) => navigate(appHref(slug, "graph", [], { ...routeQuery, ...next }));
  /** Switches mode, keeping the lens; a view of one object starts from the selection when it has the right type. */
  const setMode = (next: Mode) => {
    const clear = { focus: undefined, depth: undefined, seq: undefined, chain: undefined, flow: undefined };
    if (next === "overview") return setRoute(clear);
    if (next === "focus") return selected && setRoute({ ...clear, focus: selected, depth: String(depth) });
    const m = MODES.find((x) => x.mode === next)!;
    const pick = objectOfType(selected, m.type!) ?? (m.type === "state" ? (graph.states.find((s) => s.authSchemeRef) ?? graph.states[0])?.id : m.type === "workflow" ? graph.workflows[0]?.id : graph.shapes[0]?.id);
    if (pick) setRoute({ ...clear, [m.param!]: pick });
  };
  /** Why a mode cannot be shown, when it cannot. */
  const unavailable = (m: Mode): string | undefined => {
    if (m === "focus" && !selected && !focusId) return "Select an object to focus on it";
    if (m === "sequence" && !graph.workflows.length) return "This application has no Workflows";
    if (m === "chain" && !graph.states.length) return "This application has no States";
    if (m === "flow" && !graph.shapes.length) return "This application has no standalone Shapes";
    return undefined;
  };
  /** Clicks, menus and arrow keys on a node act on the object it stands for; a node for something missing stands for nothing. */
  const backingOf = (v: { id: string; ref?: string }) => {
    const id = v.ref ?? v.id;
    return graph.has(id) ? id : undefined;
  };
  const objectOf = (node: FlowNode) => backingOf(node.data.v);
  // The node last clicked or moved to. Several nodes can stand for one object (an auth chain's
  // session values all belong to the login), so the selection alone does not say which one.
  const [cursor, setCursor] = useState<string>();
  const currentNode = useMemo(() => {
    if (!placed || !selected) return undefined;
    const nodes = placed.view.nodes;
    const matches = (v: { id: string; ref?: string }) => {
      const id = backingOf(v);
      return !!id && (id === selected || id === sel);
    };
    const at = cursor ? nodes.find((n) => n.id === cursor) : undefined;
    if (at && matches(at)) return at.id;
    return (nodes.find((n) => n.id === selected) ?? nodes.find(matches))?.id;
  }, [placed, selected, sel, cursor]); // eslint-disable-line react-hooks/exhaustive-deps

  const onNodeEnter: NodeMouseHandler<FlowNode> = (_, node) => {
    window.clearTimeout(hideTimer.current);
    if (!node.data.v.frame) setHover(node.id);
  };
  const onNodeLeave: NodeMouseHandler<FlowNode> = () => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(undefined), 250);
  };

  // Arrow keys move the selection to the neighbour that lies most in that direction.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if (event.key === "Escape" && mode !== "overview") {
      setRoute({ focus: undefined, depth: undefined, seq: undefined, chain: undefined, flow: undefined });
    } else if (event.key.startsWith("Arrow") && currentNode && placed) {
      const current = currentNode;
      const at = (id: string) => flow.getInternalNode(id)?.internals.positionAbsolute;
      const from = at(current);
      if (!from) return;
      // Only nodes that stand for an object can be moved to: moving selects it.
      const backed = new Set(placed.view.nodes.filter((n) => backingOf(n)).map((n) => n.id));
      const step: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
      const [dx, dy] = step[event.key] ?? [0, 0];
      let best: { id: string; score: number } | undefined;
      const candidates = new Set<string>();
      for (const e of placed.view.edges) {
        if (e.source === current && backed.has(e.target)) candidates.add(e.target);
        if (e.target === current && backed.has(e.source)) candidates.add(e.source);
      }
      // Without a linked node that way, any drawn node will do.
      const pool = [...candidates].some((id) => direction(at(id)) > 0) ? candidates : backed;
      function direction(p?: { x: number; y: number }) {
        if (!p || !from) return -1;
        return (p.x - from.x) * dx + (p.y - from.y) * dy;
      }
      for (const id of pool) {
        const p = at(id);
        if (!p || id === current) continue;
        const along = direction(p);
        if (along <= 0) continue;
        const across = Math.abs((p.x - from.x) * dy) + Math.abs((p.y - from.y) * dx);
        const score = along + across * 2;
        if (!best || score < best.score) best = { id, score };
      }
      if (best) {
        const v = placed.view.nodes.find((n) => n.id === best.id)!;
        setCursor(best.id);
        select(backingOf(v)!);
        // Nodes panned out of view are removed, and would take the keyboard focus with them.
        canvasRef.current?.focus();
        const p = at(best.id)!;
        void flow.setCenter(p.x + 100, p.y + 20, { zoom: flow.getZoom(), duration: 150 });
      }
    } else return;
    event.preventDefault();
  };

  const viewItems: Array<MenuItem | "separator"> = [
    ...savedViews.map(
      (v): MenuItem => ({
        label: v.name,
        onSelect: () => {
          setExpanded(new Set(v.expanded));
          setActors(v.actors);
          setCallouts(v.callouts);
          setRoute({ focus: v.focus, depth: v.focus ? String(v.depth) : undefined, seq: undefined, chain: undefined, flow: undefined, lens: undefined, as: undefined, wf: undefined, ...v.query });
        },
      }),
    ),
    ...(savedViews.length ? ["separator" as const] : []),
    {
      label: "Save this view…",
      onSelect: () => {
        const name = window.prompt("Name this view")?.trim();
        const { sel: _sel, focus: _focus, depth: _depth, ...rest } = routeQuery;
        const query = Object.fromEntries(Object.entries(rest).filter((e): e is [string, string] => !!e[1]));
        if (name) layoutStore.getState().saveGraphView({ slug, name, focus: focusId, depth, expanded: [...expanded], actors, callouts, ...(Object.keys(query).length ? { query } : {}) });
      },
    },
    ...savedViews.map((v): MenuItem => ({ label: `Delete “${v.name}”`, onSelect: () => layoutStore.getState().deleteGraphView(slug, v.name) })),
  ];

  const total = graph.interfaces.length;
  const pick = (label: string, value: string | undefined, options: Array<{ id: string; name: string }>, onPick: (id: string) => void) => (
    <label className="inline-field">
      {label}
      <select aria-label={label} value={value ?? ""} onChange={(e) => onPick(e.target.value)} disabled={!options.length}>
        {!options.length && <option value="">none in this application</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
  const legend = legendOf(lens);
  const exportName = `${slug}-${mode}${focusId || seqId || chainId || flowId ? `-${graph.get(focusId ?? seqId ?? chainId ?? flowId ?? "")?.name ?? ""}` : ""}`.replace(/[^\w.-]+/g, "-").replace(/-+$/, "");
  const download = (format: "svg" | "png") => {
    if (!placed) return;
    const drawing = { nodes: placed.view.nodes, edges: placed.view.edges, positions: placed.positions, routes: placed.routes, marks };
    try {
      if (format === "svg") exportSvg(drawing, exportName);
      else exportPng(drawing, exportName).catch((err: unknown) => notify(`The PNG could not be made: ${err instanceof Error ? err.message : String(err)}`));
    } catch (err) {
      notify(`The drawing could not be exported: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return (
    <section className="view graph-view" aria-label="Graph" onKeyDown={onKeyDown}>
      <header className="view-header">
        <div className="segmented" role="radiogroup" aria-label="Graph mode">
          {MODES.map((m) => (
            <button
              key={m.mode}
              role="radio"
              aria-checked={mode === m.mode}
              className={mode === m.mode ? "on" : ""}
              disabled={unavailable(m.mode) !== undefined}
              title={unavailable(m.mode)}
              onClick={() => setMode(m.mode)}
            >
              {m.label}
            </button>
          ))}
        </div>
        {mode === "focus" && (
          <>
            <label className="inline-field">
              Hops
              <select aria-label="Hops from the focus" value={depth} onChange={(e) => setRoute({ depth: e.target.value })}>
                {[1, 2, 3].map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            <span className="muted">
              {view.nodes.filter((n) => !n.group).length} objects{view.omitted > 0 && `, ${view.omitted} more not shown`}
            </span>
          </>
        )}
        {mode === "overview" && (
          <>
            <label className="check">
              <input type="checkbox" checked={actors} onChange={(e) => setActors(e.target.checked)} /> Actors
            </label>
            <label className="check">
              <input type="checkbox" checked={callouts} onChange={(e) => setCallouts(e.target.checked)} /> Controls and Findings
            </label>
            {total > 0 && (
              <button className="btn small" onClick={() => setExpanded(new Set(expanded.size === total ? [] : graph.interfaces.map((i) => i.id)))}>
                {expanded.size === total ? "Collapse all" : "Expand all"}
              </button>
            )}
          </>
        )}
        {mode === "sequence" && pick("Workflow", seqId, graph.workflows, (id) => setRoute({ seq: id }))}
        {mode === "chain" && pick("State", chainId, graph.states, (id) => setRoute({ chain: id }))}
        {mode === "flow" && pick("Shape", flowId, graph.shapes, (id) => setRoute({ flow: id }))}
        {(mode === "overview" || mode === "focus") && (
          <>
            <label className="inline-field">
              Lens
              <select aria-label="Lens" value={lens} onChange={(e) => setRoute({ lens: e.target.value === "default" ? undefined : e.target.value, as: undefined, wf: undefined })}>
                {LENSES.filter((l) => l.id !== "scope" || graph.engagements.length > 0).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            {lens === "authorization" && pick("As State", lensState, graph.states, (id) => setRoute({ as: id }))}
            {(lens === "scope" || lens === "authorization") && <EngagementPicker graph={graph} />}
            {lens === "workflow" && pick("Workflow", lensWorkflow, graph.workflows, (id) => setRoute({ wf: id }))}
            <input className="filter graph-filter" type="search" placeholder="Filter Interactions" aria-label="Filter Interactions" title="The same filter as the Surface Table's Interactions" value={tableFilter.text} onChange={(e) => setTableFilter({ ...tableFilter, text: e.target.value })} />
            {matches && (
              <>
                <span className="muted mono" aria-live="polite">
                  {matches.size} of {graph.interactions.length} match
                </span>
                {/* Column filters are set in the table; the search box clears only its own text. */}
                {Object.values(tableFilter.columns).some(Boolean) && (
                  <>
                    <a className="chip" href={appHref(slug, "surface", [], { sel })} title="Column filters set in the Surface Table">
                      {Object.values(tableFilter.columns).filter(Boolean).length} column filters
                    </a>
                    <button className="icon-btn" title="Clear the column filters" aria-label="Clear the column filters" onClick={() => setTableFilter({ ...tableFilter, columns: {} })}>
                      <X size={14} />
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
        <span className="spacer" />
        {status === "laying-out" && <span className="muted">Laying out…</span>}
        {status === "failed" && <span className="v-error">Layout failed</span>}
        <button className="icon-btn" title="Fit to window" aria-label="Fit to window" onClick={() => void flow.fitView({ padding: "5%", duration: 200 })}>
          <Maximize size={14} />
        </button>
        <button className="icon-btn" title="Zoom to selection" aria-label="Zoom to selection" disabled={!currentNode} onClick={() => currentNode && void flow.fitView({ nodes: [{ id: currentNode }], maxZoom: 1.4, duration: 200 })}>
          <Crosshair size={14} />
        </button>
        <Menu icon={<Bookmark size={14} />} title="Saved views" items={viewItems} align="right" />
        <Menu
          icon={<Download size={14} />}
          title="Export drawing"
          align="right"
          items={[
            { label: "Export as SVG", onSelect: () => download("svg"), disabled: !placed?.view.nodes.length },
            { label: "Export as PNG", onSelect: () => download("png"), disabled: !placed?.view.nodes.length },
          ]}
        />
      </header>
      {legend.length > 0 && (
        <p className="graph-legend" aria-label="Lens legend">
          {legend.map((l) => (
            <span key={l.cls}>
              <span className="swatch" aria-hidden="true" style={{ background: `var(${lensColorVar(l.cls)})` }} />
              {l.label}
            </span>
          ))}
        </p>
      )}
      <div ref={canvasRef} tabIndex={-1} className="graph-canvas" role="application" aria-label={focusId ? `Neighbourhood of ${graph.get(focusId)?.name ?? focusId}` : seqId ? `Steps of ${graph.get(seqId)?.name}` : chainId ? `Auth chain of ${graph.get(chainId)?.name}` : flowId ? `Data flow of ${graph.get(flowId)?.name}` : "Overview of the application"} aria-roledescription="graph">
        <ReactFlow<FlowNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onlyRenderVisibleElements
          nodesConnectable={false}
          nodesDraggable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          minZoom={0.05}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) => {
            const id = objectOf(node);
            setCursor(node.id);
            if (id) select(id);
          }}
          onNodeDoubleClick={(_, node) => {
            const id = objectOf(node);
            if (mode === "overview" && node.data.v.type === "interface") toggle(node.id);
            else if (id) setRoute({ focus: graph.observation(id)?.interaction.id ?? id, depth: String(depth), seq: undefined, chain: undefined, flow: undefined });
          }}
          onNodeContextMenu={(event, node) => {
            event.preventDefault();
            const id = objectOf(node);
            if (id) openContextMenu(id, event.clientX, event.clientY);
          }}
          onNodeMouseEnter={onNodeEnter}
          onNodeMouseLeave={onNodeLeave}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
          <MiniMap pannable zoomable ariaLabel="Minimap" nodeClassName={(n) => `mini-${(n as FlowNode).data.v.family}`} />
          <Controls showInteractive={false} />
        </ReactFlow>
        {status === "ready" && view.nodes.length === 0 && <p className="graph-empty muted">Nothing to draw.</p>}
      </div>
    </section>
  );
}
