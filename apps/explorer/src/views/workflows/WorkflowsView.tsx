import { typeOfId, type Graph, type Workflow } from "@wasms/core";
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, useReactFlow, MarkerType } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { Calculator, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { openContextMenu } from "../../actions/ContextMenu";
import { notify } from "../../actions/notice";
import { Method } from "../../components/badges";
import { openCreate } from "../../dialogs/lazy";
import { editWith, useWritable } from "../../editors/fields";
import { operationOf } from "../../model/describe";
import { appHref, navigate } from "../../routing";
import { EDGE_TYPES, type RoutedEdge } from "../graph/edges";
import { BlockNode, type BlockFlowNode } from "./BlockNode";
import { BlockSettings, type Edit, type SettingsTab } from "./BlockSettings";
import { BLOCK_WIDTH, NEW_PORT, addComputation, addStep, blocksOf, connect, isLate, moveStep, orderId, place, removeStep, ruleId, setInput, type BlockId } from "./model";
import { addRule, removeRule, setTarget, type Outcome } from "./rules";

const NODE_TYPES = { block: BlockNode };
const DRAG_TYPE = "application/x-wasms-interaction";
/** Dragged in place of an Interaction id. */
const COMPUTATION = "computation";

interface Props {
  graph: Graph;
  slug: string;
  workflowId?: string;
  blockId?: string;
  sel?: string;
}

/** The Workflow editor: Interactions as blocks in running order, with lines from outputs to the inputs they fill. */
export default function WorkflowsView(props: Props) {
  const { graph, slug, workflowId, sel } = props;
  // A Workflow selected anywhere, such as in the Model pane, is the one shown.
  const id = [sel, workflowId, graph.workflows[0]?.id].find((x) => x && typeOfId(x) === "workflow" && graph.has(x));
  const wf = id ? (graph.get(id) as Workflow) : undefined;
  const writable = useWritable();
  const create = writable && (
    <button className="btn small" disabled={!graph.interactions.length} title={graph.interactions.length ? undefined : "Add an Interaction first"} onClick={() => openCreate("workflow")}>
      <Plus size={12} /> New Workflow
    </button>
  );
  return (
    <section className="view workflows-view" aria-label="Workflows">
      <header className="view-header">
        <h1>Workflows</h1>
        {wf && (
          <select aria-label="Workflow" value={wf.id} onChange={(e) => navigate(appHref(slug, "workflows", [e.target.value], { sel: e.target.value }))}>
            {graph.workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        )}
        {create}
        {wf?.description && <span className="muted workflow-description" title={wf.description}>{wf.description}</span>}
      </header>
      {wf ? (
        <ReactFlowProvider key={wf.id}>
          <Editor {...props} wf={wf} editable={writable} />
        </ReactFlowProvider>
      ) : (
        <p className="empty-state muted">This application has no Workflows.</p>
      )}
    </section>
  );
}

function Editor({ graph, slug, blockId, wf, editable }: Props & { wf: Workflow; editable: boolean }) {
  const flow = useReactFlow();
  const canvas = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<string>();
  const [tab, setTab] = useState<SettingsTab>("values");
  const [drag, setDrag] = useState<{ id: BlockId; x: number; y: number }>();
  const { blocks, links } = useMemo(() => {
    const all = blocksOf(graph, wf);
    // Without inputs or outputs, those blocks only help while editing.
    return editable ? all : { ...all, blocks: all.blocks.filter((b) => b.kind === "step" || b.inputs.length || b.outputs.length) };
  }, [graph, wf, editable]);
  const placed = useMemo(() => place(blocks, links, editable), [blocks, links, editable]);
  const current = blocks.find((b) => b.id === blockId);

  const open = (id: BlockId | undefined) => {
    const ref = blocks.find((b) => b.id === id)?.ref;
    navigate(appHref(slug, "workflows", [wf.id], { step: id, sel: ref ?? wf.id }), { replace: true });
  };
  const edit: Edit = (label, change) => {
    editWith(label, (set) => set.update(wf.id, (doc) => change(doc as unknown as Workflow)));
  };
  const show = (id: BlockId, ref?: string) => navigate(appHref(slug, "workflows", [wf.id], { step: id, sel: ref ?? wf.id }), { replace: true });

  // Start at the left end, at a readable size.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = canvas.current;
      const boxes = [...placed.boxes.values()];
      const last = boxes.at(-1);
      if (!el || !last) return;
      const first = boxes[0]!.x;
      const width = last.x + last.width - first;
      const zoom = Math.min(1, Math.max(0.75, (el.clientWidth - 40) / width));
      void flow.setViewport({ x: 20 - first * zoom, y: 60, zoom }, { duration: 0 });
    });
    return () => cancelAnimationFrame(frame);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The place in the order for a block dropped with its centre at x, leaving out the block being moved. */
  const indexAt = (x: number, list: "steps" | "teardown", except?: BlockId) =>
    blocks.filter((b) => b.id.startsWith(`${list}/`) && b.id !== except && placed.boxes.get(b.id)!.x + BLOCK_WIDTH / 2 < x).length;

  const add = (interactionId: string, at: number) => {
    const interaction = graph.interactions.find((i) => i.id === interactionId);
    if (!interaction && interactionId !== COMPUTATION) return;
    let id = "";
    edit(`Add ${interaction?.name ?? "computation"}`, (w) => (id = interaction ? addStep(w, interaction, at) : addComputation(w, at)));
    if (!id) return;
    setTab("values");
    show(id, interaction?.id);
    // Bring the new block into view once it is drawn.
    setTimeout(() => {
      const node = flow.getNode(id);
      const el = canvas.current;
      if (!node || !el) return;
      const { x, y, zoom } = flow.getViewport();
      const left = node.position.x * zoom + x;
      if (left < 0 || left + BLOCK_WIDTH * zoom > el.clientWidth) void flow.setViewport({ x: el.clientWidth / 2 - (node.position.x + BLOCK_WIDTH / 2) * zoom, y, zoom }, { duration: 120 });
    }, 50);
  };
  const move = (id: BlockId, to: number) => {
    let next = id;
    edit("Move step", (w) => (next = moveStep(w, id, to)));
    show(next, blocks.find((b) => b.id === id)?.ref);
  };
  const remove = (id: BlockId) => {
    const block = blocks.find((b) => b.id === id);
    if (!block?.step || (!block.teardown && wf.steps.length === 1)) return;
    let gone = 0;
    edit(`Remove ${block.title}`, (w) => (gone = removeStep(w, id)));
    open(undefined);
    notify(`Removed ${block.title}${gone ? ` and ${gone} ${gone === 1 ? "connection" : "connections"} to it` : ""}`);
  };
  const branches = blocks.flatMap((b) => b.rules.flatMap((r) => (r.to ? [{ id: ruleId(b.id, r.id), from: b, rule: r, to: r.to }] : [])));
  const disconnect = (linkId: string) => {
    const branch = branches.find((b) => b.id === linkId);
    if (branch) {
      const [outcome, at] = branch.rule.id.split("/") as [Outcome, string];
      edit("Remove branch", (w) => removeRule(w, branch.from.id, outcome, Number(at)));
      return setPicked(undefined);
    }
    const link = links.find((l) => l.id === linkId);
    if (!link) return;
    if (!link.exact) return notify(`${link.input} uses this value inside an expression. Change it in the settings.`);
    edit(`Disconnect ${link.input}`, (w) => setInput(w, link.to, link.input, undefined));
    setPicked(undefined);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const el = event.target as HTMLElement;
    if (el.matches("input, select, textarea")) return;
    if (event.key === "Escape" && (picked || current)) {
      setPicked(undefined);
      open(undefined);
    } else if (editable && (event.key === "Delete" || event.key === "Backspace")) {
      // Never the application-wide Delete, which would remove the step's Interaction from the model.
      if (picked) disconnect(picked);
      else if (current) remove(current.id);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const nodes: BlockFlowNode[] = blocks.map((block) => {
    const box = placed.boxes.get(block.id)!;
    const moving = drag?.id === block.id;
    return {
      id: block.id,
      type: "block",
      position: moving ? { x: drag.x, y: drag.y } : { x: box.x, y: box.y },
      width: box.width,
      height: box.height,
      selected: block.id === current?.id,
      draggable: editable && block.kind === "step",
      zIndex: moving ? 10 : 4,
      ariaLabel: block.kind === "step" ? `Step ${block.number}: ${block.title}` : block.title,
      data: { block, editable, late: links.filter((l) => l.late && l.to === block.id).map((l) => l.input).join("\n") },
    };
  });
  const edges: RoutedEdge[] = [
    ...placed.order.map(
      (i): RoutedEdge => ({ id: orderId(i), type: "routed", source: blocks[i - 1]!.id, sourceHandle: "order-out", target: blocks[i]!.id, targetHandle: "order-in", data: { route: placed.routes.get(orderId(i))! }, className: `gedge e-order${drag ? " faded" : ""}`, zIndex: 1 }),
    ),
    ...branches.map((b): RoutedEdge => {
      const lit = picked === b.id || (!!current && !picked && (b.from.id === current.id || b.to === current.id));
      return {
        id: b.id,
        type: "routed",
        source: b.from.id,
        sourceHandle: `rule:${b.rule.id}`,
        target: b.to,
        targetHandle: "order-in",
        data: { route: placed.routes.get(b.id)! },
        markerEnd: { type: MarkerType.ArrowClosed, color: lit ? "var(--accent)" : "var(--fg-3)", width: 14, height: 14 },
        className: `gedge e-order e-branch${lit ? " lit" : ""}${drag ? " faded" : ""}`,
        zIndex: lit ? 3 : 2,
      };
    }),
    ...links.map((l): RoutedEdge => {
      const lit = picked === l.id || (!!current && !picked && (l.from === current.id || l.to === current.id));
      return {
        id: l.id,
        type: "routed",
        source: l.from,
        sourceHandle: `out:${l.output}`,
        target: l.to,
        targetHandle: `in:${l.input}`,
        data: { route: placed.routes.get(l.id)! },
        className: `gedge e-value${lit ? " lit" : ""}${l.late ? " late" : ""}${drag ? " faded" : ""}`,
        zIndex: lit ? 3 : 2,
      };
    }),
  ];

  // Where a block being moved would land.
  const dropX = useMemo(() => {
    if (!drag) return undefined;
    const list = drag.id.startsWith("teardown/") ? "teardown" : "steps";
    const others = blocks.filter((b) => b.id.startsWith(`${list}/`) && b.id !== drag.id);
    const at = others.filter((b) => placed.boxes.get(b.id)!.x + BLOCK_WIDTH / 2 < drag.x + BLOCK_WIDTH / 2).length;
    const next = others[at];
    if (next) return placed.boxes.get(next.id)!.x - 10;
    const last = others.at(-1);
    return last ? placed.boxes.get(last.id)!.x + BLOCK_WIDTH + 10 : undefined;
  }, [drag, blocks, placed]);
  const nodesAndMark = dropX === undefined ? nodes : [...nodes, { id: "drop", type: "default", className: "drop-mark", position: { x: dropX - 1, y: -8 }, width: 2, height: 120, draggable: false, selectable: false, zIndex: 9, data: {} as BlockFlowNode["data"] }];

  const order = new Map(blocks.map((b, i) => [b.id, i]));
  const late = isLate(blocks);
  const at = current?.step && !current.teardown ? Number(current.id.split("/")[1]) + 1 : wf.steps.length;
  return (
    <div className={`workflow-layout${editable ? "" : " reading"}`} onKeyDown={onKeyDown}>
      {editable && <Palette graph={graph} onAdd={(id) => add(id, at)} />}
      <div className="workflow-main">
        <div
          ref={canvas}
          className="graph-canvas workflow-canvas"
          role="application"
          aria-label={`Steps of ${wf.name}`}
          tabIndex={-1}
          onDragOver={(e) => {
            if (!editable || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            if (!editable || !id) return;
            e.preventDefault();
            add(id, indexAt(flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }).x, "steps"));
          }}
        >
          <ReactFlow<BlockFlowNode, RoutedEdge>
            nodes={nodesAndMark}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            nodesConnectable={editable}
            nodesDraggable={editable}
            nodeDragThreshold={4}
            edgesFocusable={false}
            elementsSelectable
            deleteKeyCode={null}
            minZoom={0.2}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_, node) => {
              setPicked(undefined);
              canvas.current?.focus();
              open(node.id);
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              const ref = (node.data as Partial<BlockFlowNode["data"]>).block?.ref;
              if (ref) openContextMenu(ref, event.clientX, event.clientY);
            }}
            onEdgeClick={(_, e) => {
              if (e.id.startsWith("order:")) return;
              canvas.current?.focus();
              setPicked(e.id);
            }}
            onPaneClick={() => {
              setPicked(undefined);
              canvas.current?.focus();
              if (current) open(undefined);
            }}
            onNodeDrag={(_, node) => setDrag({ id: node.id, x: node.position.x, y: node.position.y })}
            onNodeDragStop={(_, node) => {
              setDrag(undefined);
              const to = indexAt(node.position.x + BLOCK_WIDTH / 2, node.id.startsWith("teardown/") ? "teardown" : "steps", node.id);
              if (to !== Number(node.id.split("/")[1])) move(node.id, to);
            }}
            isValidConnection={(c) => {
              const [output, input] = [c.sourceHandle, c.targetHandle];
              // A branch goes to another step of the same list: cleanup steps run on their own.
              if (output?.startsWith("rule:")) return input === "order-in" && c.source !== c.target && c.source.split("/")[0] === c.target.split("/")[0];
              if (!output?.startsWith("out:") || !input?.startsWith("in:") || (output === `out:${NEW_PORT}` && input === `in:${NEW_PORT}`)) return false;
              // A value can only come from a block that has already run.
              return c.source !== c.target && !late(order.get(c.source)!, order.get(c.target)!);
            }}
            onConnect={(c) => {
              const handle = c.sourceHandle!;
              if (handle.startsWith("rule:")) {
                const target = `step:${blocks.find((b) => b.id === c.target)!.title}`;
                const [outcome, at] = handle.slice(5).split("/") as [Outcome, string];
                if (handle === `rule:${NEW_PORT}`) edit("Add branch", (w) => addRule(w, c.source, "onSuccess", target));
                else edit("Move branch", (w) => setTarget(w, c.source, outcome, Number(at), target));
                // Its condition is written in the settings.
                setPicked(undefined);
                setTab("next");
                return open(c.source);
              }
              edit(`Connect ${c.targetHandle!.slice(3)}`, (w) => connect(w, c.source, c.sourceHandle!.slice(4), c.target, c.targetHandle!.slice(3)));
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
          {picked && editable && (
            <button className="btn small workflow-disconnect" onClick={() => disconnect(picked)}>
              {picked.startsWith("rule:") ? "Remove branch" : `Disconnect ${links.find((l) => l.id === picked)?.input ?? ""}`}
            </button>
          )}
        </div>
        {current && (
          <BlockSettings
            key={current.id}
            graph={graph}
            slug={slug}
            wf={wf}
            block={current}
            blocks={blocks}
            editable={editable}
            edit={edit}
            onMove={(id, by) => move(id, Number(id.split("/")[1]) + by)}
            onRemove={remove}
            onClose={() => open(undefined)}
            tab={tab}
            onTab={setTab}
          />
        )}
      </div>
    </div>
  );
}

/** What can become a step, a computation or an Interaction: click to add after the selected step, or drag to a place. */
function Palette({ graph, onAdd }: { graph: Graph; onAdd(id: string): void }) {
  const [text, setText] = useState("");
  const start = (e: DragEvent, id: string) => {
    e.dataTransfer.setData(DRAG_TYPE, id);
    e.dataTransfer.effectAllowed = "copy";
  };
  const q = text.trim().toLowerCase();
  const found = graph.interactions
    .map((i) => ({ i, ...operationOf(i) }))
    .filter(({ i, verb, target }) => !q || `${i.name} ${verb} ${target}`.toLowerCase().includes(q));
  return (
    <aside className="workflow-palette" aria-label="Steps to add">
      <h2>Add a step</h2>
      <p className="muted">Click to add, or drag into place.</p>
      <button className="step-item" draggable onClick={() => onAdd(COMPUTATION)} onDragStart={(e) => start(e, COMPUTATION)}>
        <span className="name">
          <Calculator size={12} strokeWidth={1.75} className="type-icon" aria-hidden="true" /> Computation
        </span>
        <span className="muted">Change a value between steps</span>
      </button>
      <h2>Interactions</h2>
      <input type="search" className="filter" placeholder="Filter" aria-label="Filter Interactions" value={text} onChange={(e) => setText(e.target.value)} />
      <ul>
        {found.slice(0, 100).map(({ i, verb, target }) => (
          <li key={i.id}>
            <button
              className="step-item"
              draggable
              title={`Add ${i.name}`}
              onClick={() => onAdd(i.id)}
              onDragStart={(e) => start(e, i.id)}
            >
              <span className="name">{i.name}</span>
              <span className="op">
                <Method verb={verb} />
                <span className="mono">{target}</span>
              </span>
            </button>
          </li>
        ))}
        {!found.length && <li className="muted">No matches</li>}
        {found.length > 100 && <li className="muted">{found.length - 100} more: filter to find them</li>}
      </ul>
    </aside>
  );
}
