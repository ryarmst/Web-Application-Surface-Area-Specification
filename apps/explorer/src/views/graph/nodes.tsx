import { Handle, NodeToolbar, Position, useViewportStore, type Node, type NodeProps } from "@xyflow/react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { memo, type CSSProperties } from "react";
import { Method } from "../../components/badges";
import { TYPE_META } from "../../design/objectTypes";
import type { Action } from "../../actions/actions";
import type { Cell } from "../../model/describe";
import { lensColorVar, type LensMark } from "./lenses";
import { dotClass, type VNode } from "./model";

export interface NodeData extends Record<string, unknown> {
  v: VNode;
  faded?: boolean;
  /** The active lens's colour and note for this node. */
  mark?: LensMark;
  /** Primary actions, shown in the hover toolbar. */
  toolbar?: Action[];
  /** Overview only: open or close an Interface. */
  onToggle?(id: string): void;
  /** Keeps the hover toolbar open while the pointer is on it. */
  hold?(on: boolean): void;
  stateNames: Map<string, string>;
}

export type FlowNode = Node<NodeData>;

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

function Toolbar({ data }: { data: NodeData }) {
  if (!data.toolbar?.length) return null;
  return (
    <NodeToolbar isVisible position={Position.Top} align="start" className="node-toolbar" onMouseEnter={() => data.hold?.(true)} onMouseLeave={() => data.hold?.(false)}>
      {data.toolbar.map((a) => (
        <button
          key={a.id}
          className="btn small"
          onClick={(e) => {
            e.stopPropagation();
            void a.run();
          }}
        >
          {a.label}
        </button>
      ))}
    </NodeToolbar>
  );
}

/** Links of a hub that focus mode did not follow; double-click focuses on the hub to see them. */
function More({ v }: { v: VNode }) {
  if (!v.more) return null;
  return (
    <span className="more mono" title={`${v.more} more linked objects; double-click to focus here`}>
      +{v.more}
    </span>
  );
}

/** Below this zoom text is unreadable, so nodes draw as plain outlines (far fewer elements to paint while panning). */
export const DETAIL_ZOOM = 0.35;
const useDetail = () => useViewportStore((s) => s.transform[2] >= DETAIL_ZOOM);
const METHOD_CLASS = new Set(["get", "post", "put", "patch", "delete"]);

/** A State's results on an Interaction, in words. */
function cellText(cell: Cell): string {
  if (cell.kind === "untested") return "untested";
  if (cell.kind === "not-applicable") return "not applicable";
  if (cell.kind === "out-of-scope") return "out of scope";
  return [...new Set(cell.dispositions.map((d) => d ?? "no disposition"))].join(", ");
}

const cls = (base: string, data: NodeData, selected: boolean) =>
  `gnode ${base}${selected ? " selected" : ""}${data.faded ? " faded" : ""}${data.v.unverified ? " unverified" : ""}${data.v.hops === 0 ? " focus" : ""}${data.mark?.cls ? ` lens ${data.mark.cls}` : ""}${data.v.status ? ` st-${data.v.status}` : ""}`;

/** The lens colour, as a custom property the stylesheet reads. */
const lensStyle = (data: NodeData) => (data.mark?.cls ? ({ "--lens": `var(${lensColorVar(data.mark.cls)})` } as CSSProperties) : undefined);

/** A lens's note, or a chain node's own note. */
const noteOf = (data: NodeData) => data.mark?.note ?? data.v.note;

function Icon({ v }: { v: VNode }) {
  const I = TYPE_META[v.type].icon;
  return <I size={14} strokeWidth={1.75} className="type-icon" aria-hidden="true" />;
}

/** Zone frame: Target Scope or Interface; a container when open, a compact block with a count when collapsed. */
export const ZoneNode = memo(function ZoneNode({ data, selected, width }: NodeProps<FlowNode>) {
  const { v } = data;
  const collapsible = !!data.onToggle && v.type === "interface" && (v.collapsed ?? 1) > 0;
  const detail = useDetail();
  const header = (
    <div className="zone-header">
      {collapsible && (
        <button
          className="icon-btn tiny nodrag"
          aria-label={v.collapsed !== undefined ? `Expand ${v.label}` : `Collapse ${v.label}`}
          onClick={(e) => {
            e.stopPropagation();
            data.onToggle?.(v.id);
          }}
        >
          {v.collapsed !== undefined ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </button>
      )}
      <Icon v={v} />
      <span className="mono zone-title">
        {v.sub ? `${v.sub} · ` : ""}
        {v.label}
      </span>
      {v.collapsed !== undefined && <span className="mono muted">{v.collapsed}</span>}
      <More v={v} />
    </div>
  );
  const note = v.collapsed !== undefined && detail ? noteOf(data) : undefined;
  // Far out, an open frame's title is drawn at screen size in the layer above all nodes, so the
  // drawing keeps its landmarks: Interface titles inside their frame's top edge, Target Scopes above theirs.
  const landmark = v.frame && !detail;
  // Zone nodes are few (one per Target Scope and Interface), so following the zoom here is cheap.
  const zoom = useViewportStore((s) => s.transform[2]);
  return (
    <div className={cls(`zone${v.frame ? " frame" : " closed"}${v.group ? " group" : ""}`, data, selected)} data-id={v.id} style={lensStyle(data)} title={v.label}>
      <Handles />
      {landmark ? (
        <NodeToolbar isVisible position={Position.Top} align="start" offset={v.type === "interface" ? -20 : 4} className="zone-landmark mono" style={{ maxWidth: Math.max(24, (width ?? 0) * zoom - 6) }}>
          {v.label}
        </NodeToolbar>
      ) : (
        header
      )}
      {note && <div className="zone-note mono">{note}</div>}
      <Toolbar data={data} />
    </div>
  );
});

/** Operation bar: method badge, path, one dot per State, a warning glyph for risky operations. */
export const OperationNode = memo(function OperationNode({ data, selected }: NodeProps<FlowNode>) {
  const { v } = data;
  const detail = useDetail();
  if (!detail) {
    const m = v.verb?.toLowerCase() ?? "";
    return (
      <div className={`${cls("operation lod", data, selected)} ${METHOD_CLASS.has(m) ? `m-${m}` : ""}`} data-id={v.id} style={lensStyle(data)}>
        <Handles />
      </div>
    );
  }
  return (
    <div className={cls("operation", data, selected)} data-id={v.id} style={lensStyle(data)} title={`${v.label}\n${v.verb} ${v.target}${noteOf(data) ? `\n${noteOf(data)}` : ""}`}>
      <Handles />
      <Method verb={v.verb ?? ""} />
      <span className="mono op-target">{v.target || v.label}</span>
      {v.risky && <AlertTriangle size={12} className="risky" aria-label="destructive or external effect" />}
      <More v={v} />
      {v.dots && (
        <span className="dots" aria-label={v.dots.map((d) => `${data.stateNames.get(d.state)}: ${cellText(d.cell)}`).join("; ")}>
          {v.dots.map((d) => (
            <span key={d.state} className={`dot ${dotClass(d.cell)}`} title={`${data.stateNames.get(d.state)}: ${cellText(d.cell)}`} />
          ))}
        </span>
      )}
      <Toolbar data={data} />
    </div>
  );
});

/** Actor rail, data block and Application: icon, name, one secondary line. */
export const CardNode = memo(function CardNode({ data, selected }: NodeProps<FlowNode>) {
  const { v } = data;
  const detail = useDetail();
  if (!detail) {
    return (
      <div className={cls(`${v.family} lod`, data, selected)} data-id={v.id} style={lensStyle(data)}>
        <Handles />
      </div>
    );
  }
  return (
    <div className={cls(v.family, data, selected)} data-id={v.id} style={lensStyle(data)} title={[v.label, v.sub, noteOf(data)].filter(Boolean).join("\n")}>
      <Handles />
      <div className="card-line">
        {v.badge ? <span className="step-badge mono">{v.badge}</span> : <Icon v={v} />}
        <span className="card-name">{v.label}</span>
        <More v={v} />
      </div>
      {/* A lens's note takes the secondary line, so the node keeps the size it was laid out with. */}
      {(data.mark?.note ?? v.sub) && <div className="card-sub mono">{data.mark?.note ?? v.sub}</div>}
      {v.note && <div className={`card-note${v.status ? ` st-${v.status}` : ""}`}>{v.note}</div>}
      <Toolbar data={data} />
    </div>
  );
});

/** Callout tag: Controls, and Findings with a severity stripe. */
export const CalloutNode = memo(function CalloutNode({ data, selected }: NodeProps<FlowNode>) {
  const { v } = data;
  return (
    <div className={cls(`callout${v.severity ? ` sev-stripe-${v.severity}` : ""}`, data, selected)} data-id={v.id} style={lensStyle(data)} title={[v.label, noteOf(data)].filter(Boolean).join("\n")}>
      <Handles />
      <Icon v={v} />
      <span className="card-name">{v.label}</span>
      <More v={v} />
      <Toolbar data={data} />
    </div>
  );
});

export const NODE_TYPES = { zone: ZoneNode, operation: OperationNode, card: CardNode, callout: CalloutNode };

export function nodeTypeOf(v: VNode): keyof typeof NODE_TYPES {
  if (v.family === "zone") return "zone";
  if (v.family === "operation") return "operation";
  if (v.family === "callout") return "callout";
  return "card";
}
