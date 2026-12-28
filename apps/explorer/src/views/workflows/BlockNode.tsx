import { Handle, Position, useConnection, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import { Calculator, LogIn, LogOut } from "lucide-react";
import { memo, useEffect, type CSSProperties } from "react";
import { Method } from "../../components/badges";
import { DIVIDER, HEADER, NEW_PORT, ORDER_Y, ROW, exactSource, rowsOf, type Block, type InputPort } from "./model";

export interface BlockData extends Record<string, unknown> {
  block: Block;
  editable: boolean;
  /** Inputs that read a step which has not run yet. */
  late: string;
}
export type BlockFlowNode = Node<BlockData>;

/** An input's value in a few words. */
export function valueText(port: InputPort): string {
  const b = port.binding;
  if (!b) return port.fallback ? `from ${port.fallback}` : port.required ? "not set" : (port.otherwise ?? "");
  if (b.expression !== undefined) return exactSource(b.expression) ? "" : b.expression;
  if (b.computed) return "computed";
  return typeof b.literal === "string" ? `“${b.literal}”` : JSON.stringify(b.literal);
}

export const needsValue = (port: InputPort): boolean => port.required && !port.binding && !port.fallback;

/** A Workflow's inputs, one step, or its outputs, with a port for every value it takes or gives. */
export const BlockNode = memo(function BlockNode({ id, data, selected }: NodeProps<BlockFlowNode>) {
  const { block, editable } = data;
  const rows = rowsOf(block, editable);
  const late = new Set(data.late.split("\n"));
  // While a branch is being drawn, the whole block takes it.
  const branching = useConnection((c) => c.inProgress && !!c.fromHandle?.id?.startsWith("rule:"));
  const update = useUpdateNodeInternals();
  const ports = [...rows.inputs.map((p) => p.name), "|", ...rows.outputs.map((o) => o.name), rows.more, "|", ...rows.rules.map((r) => r.id)].join("\n");
  // Ports move when the rows change, which the canvas cannot see for itself.
  useEffect(() => update(id), [id, ports, update]);
  const Icon = block.kind === "inputs" ? LogIn : LogOut;
  const size = { "--row": `${ROW}px`, "--head": `${HEADER}px`, "--divider": `${DIVIDER}px` } as CSSProperties;
  return (
    <div className={`wblock ${block.kind}${selected ? " selected" : ""}`} data-id={block.id} style={size}>
      <Handle id="order-in" type="target" position={Position.Left} isConnectable={editable && block.kind === "step"} isConnectableStart={false} className={`order-port${branching && block.kind === "step" ? " cover" : ""}`} style={branching ? undefined : { top: ORDER_Y }} />
      <Handle id="order-out" type="source" position={Position.Right} isConnectable={false} className="order-port" style={{ top: ORDER_Y }} />
      <div className="wblock-head">
        <div className="card-line">
          {block.kind === "step" ? <span className="step-badge mono">{block.number}</span> : <Icon size={14} strokeWidth={1.75} className="type-icon" aria-hidden="true" />}
          <strong title={block.title}>{block.title}</strong>
          {block.teardown && <span className="tag">cleanup</span>}
        </div>
        {block.kind === "step" && (
          <div className="wblock-sub" title={`${block.verb ?? ""} ${block.target ?? ""}${block.as ? ` as ${block.as}` : ""}`}>
            {block.verb && <Method verb={block.verb} />}
            {block.step?.computed && <Calculator size={12} strokeWidth={1.75} className="type-icon" aria-hidden="true" />}
            <span className={block.step?.computed ? undefined : "mono"}>{block.target}</span>
          </div>
        )}
      </div>
      {rows.inputs.map((p) => (
        <div key={p.name} className={`port in${needsValue(p) || late.has(p.name) ? " warn" : ""}`}>
          <Handle id={`in:${p.name}`} type="target" position={Position.Left} isConnectable={editable} />
          <span className="mono">{p.name}</span>
          <small title={late.has(p.name) ? "Reads a step that runs later" : valueText(p)}>{late.has(p.name) ? "from a later step" : valueText(p)}</small>
        </div>
      ))}
      {rows.more > 0 && <div className="port muted">{rows.more} more optional</div>}
      {rows.adds === "input" && (
        <div className="port in muted">
          <Handle id={`in:${NEW_PORT}`} type="target" position={Position.Left} />
          New output
        </div>
      )}
      {(rows.outputs.length > 0 || rows.rules.length > 0 || rows.adds === "output" || rows.adds === "rule") && <div className="port-divider" />}
      {rows.outputs.map((o) => (
        <div key={o.name} className={`port out${o.missing ? " warn" : ""}`}>
          {o.missing && <small>not provided</small>}
          <span className="mono">{o.name}</span>
          <Handle id={`out:${o.name}`} type="source" position={Position.Right} isConnectable={editable && !o.missing} />
        </div>
      ))}
      {rows.rules.map((r, i) => (
        <div key={r.id} className={`port out rule${i === 0 && rows.outputs.length ? " first" : ""}${r.problem ? " warn" : ""}`} title={[r.problem, r.condition, `${r.when} → ${r.then}`].filter(Boolean).join("\n")}>
          <small className="mono">{r.when}</small>
          <span className="mono">→ {r.then}</span>
          <Handle id={`rule:${r.id}`} type="source" position={Position.Right} isConnectable={editable} />
        </div>
      ))}
      {rows.adds === "rule" && (
        <div className={`port out rule muted${rows.outputs.length && !rows.rules.length ? " first" : ""}`}>
          New branch
          <Handle id={`rule:${NEW_PORT}`} type="source" position={Position.Right} />
        </div>
      )}
      {rows.adds === "output" && (
        <div className="port out muted">
          New input
          <Handle id={`out:${NEW_PORT}`} type="source" position={Position.Right} />
        </div>
      )}
    </div>
  );
});
