import { ArrowUpFromLine, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { navigate, useRoute, withSelection } from "../routing";
import { locate, promoteShape, type Doc } from "../model/edit";
import { explorerStore, useScope } from "../store/explorer";
import { RefPicker } from "./RefPicker";
import { OpenSelectField, SelectField, TextField } from "./fields";
import { JsonText } from "./values";
import { PRESENCE } from "../model/vocab";

export const SHAPE_KINDS = [
  "string",
  "integer",
  "number",
  "boolean",
  "uuid",
  "datetime",
  "enum",
  "json-object",
  "json-array",
  "jwt",
  "binary",
  "opaque",
  "null",
  "delimited-list",
  "urlencoded-form",
  "multipart-form",
  "xml-element",
] as const;


/**
 * A value's Shape (plan 6.1): inline or a reference to a standalone Shape, with
 * the kind's own fields, nested properties for objects and arrays, and
 * "Promote to standalone". `objectId` and `path` say where the holder lives, for promotion.
 */
export function ShapeEditor({ holder, onChange, objectId, path, name }: { holder: Doc; onChange(next: Doc): void; objectId?: string; path?: Array<string | number>; name: string }) {
  const route = useRoute();
  const [linking, setLinking] = useState(false);
  const inline = holder.shape as Doc | undefined;
  const ref = holder.shapeRef as string | undefined;
  const setHolder = (key: "shape" | "shapeRef", value: unknown) => {
    const next = { ...holder };
    delete next.shape;
    delete next.shapeRef;
    if (value !== undefined) next[key] = value;
    onChange(next);
  };
  // A new document cannot be added to somebody else's proposal.
  const proposed = !!useScope();
  const promote = () => {
    const state = explorerStore().getState();
    if (!state.app || !objectId || !path) return;
    const { ownerId, prefix } = locate(state.app.graph, objectId);
    const { changes, shapeId } = promoteShape(state.app.graph, ownerId, [...prefix, ...path], name);
    if (state.edit(`Promote ${name} to a Shape`, changes)) navigate(withSelection(route, shapeId), { replace: true });
  };
  return (
    <div className="shape-editor">
      <div className="shape-mode">
        <div className="segmented" role="group" aria-label="Shape source">
          <button className={inline || (!ref && !linking) ? "on" : ""} aria-pressed={!!inline}
            onClick={() => {
              // Back from choosing a standalone Shape: an inline Shape that is still there stays.
              setLinking(false);
              if (!inline) setHolder("shape", { kind: "string" });
            }}
          >
            Inline
          </button>
          <button className={ref || linking ? "on" : ""} aria-pressed={!!ref} onClick={() => setLinking(true)}>
            Standalone
          </button>
        </div>
        {inline && objectId && path && !proposed && (
          <button className="btn small" onClick={promote} title="Move this Shape into its own document and refer to it">
            <ArrowUpFromLine size={12} /> Promote to standalone
          </button>
        )}
      </div>
      {ref || linking ? (
        <RefPicker
          label="Shape"
          types={["shape"]}
          value={ref}
          required
          onChange={(id) => {
            setLinking(false);
            if (id) setHolder("shapeRef", id);
          }}
        />
      ) : inline ? (
        <InlineShape shape={inline} onChange={(s) => setHolder("shape", s)} objectId={objectId} path={path ? [...path, "shape"] : undefined} />
      ) : (
        <span className="muted">No Shape.</span>
      )}
    </div>
  );
}

export function InlineShape({ shape, onChange, objectId, path }: { shape: Doc; onChange(next: Doc): void; objectId?: string; path?: Array<string | number> }) {
  const [raw, setRaw] = useState(false);
  const kind = String(shape.kind ?? "");
  const patch = (key: string, value: unknown) => {
    const next = { ...shape };
    if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) delete next[key];
    else next[key] = value;
    onChange(next);
  };
  const num = (key: string) => (
    <TextField label={key} type="number" className="narrow" placeholder={key} value={shape[key] as number | undefined} onCommit={(v) => patch(key, v === "" ? undefined : Number(v))} />
  );
  const properties = (shape.properties as Doc[] | undefined) ?? [];
  return (
    <div className="inline-shape">
      <div className="shape-line">
        <OpenSelectField label="Kind" value={kind} options={SHAPE_KINDS} placeholder="x-protobuf" onChange={(k) => k && onChange({ kind: k, ...(shape.description ? { description: shape.description } : {}) , ...(k === "enum" ? { values: [] } : {}), ...(k === "json-array" ? { items: { shape: { kind: "string" } } } : {}) })} />
        {kind === "string" && (
          <>
            <TextField label="Format" placeholder="format" value={shape.format as string | undefined} options={["email", "uri", "date", "hostname", "ipv4", "ipv6"]} onCommit={(v) => patch("format", v)} />
            <TextField label="Pattern" placeholder="pattern" mono value={shape.pattern as string | undefined} onCommit={(v) => patch("pattern", v)} />
            {num("minLength")}
            {num("maxLength")}
          </>
        )}
        {(kind === "integer" || kind === "number") && (
          <>
            {num("minimum")}
            {num("maximum")}
          </>
        )}
        {kind === "enum" && <JsonText label="Values" placeholder='["a", "b"]' value={shape.values} onCommit={(v) => patch("values", v)} />}
        <button className="btn small" onClick={() => setRaw((r) => !r)} aria-pressed={raw}>
          JSON
        </button>
      </div>
      {raw && <JsonText label="Inline Shape JSON" multiline value={shape} onCommit={(v) => v && typeof v === "object" && onChange(v as Doc)} />}
      {kind === "json-object" && (
        <ul className="shape-children">
          {properties.map((p, i) => (
            <li key={i}>
              <div className="shape-line">
                <TextField label="Key" mono className="key" value={String(p.key ?? "")} onCommit={(v) => patch("properties", properties.map((x, j) => (j === i ? { ...x, key: v } : x)))} />
                <SelectField label="Presence" empty="presence" value={p.presence as string | undefined} options={PRESENCE} onChange={(v) => patch("properties", properties.map((x, j) => (j === i ? withKey(x, "presence", v) : x)))} />
                <button className="icon-btn tiny" aria-label={`Remove ${String(p.key)}`} onClick={() => patch("properties", properties.filter((_, j) => j !== i))}>
                  <Trash2 size={11} />
                </button>
              </div>
              <ShapeEditor
                holder={p}
                name={String(p.key ?? "value")}
                objectId={objectId}
                path={path ? [...path, "properties", i] : undefined}
                onChange={(next) => patch("properties", properties.map((x, j) => (j === i ? next : x)))}
              />
            </li>
          ))}
          <li>
            <button className="btn small" onClick={() => patch("properties", [...properties, { key: `field${properties.length + 1}`, shape: { kind: "string" } }])}>
              <Plus size={12} /> Property
            </button>
          </li>
        </ul>
      )}
      {kind === "json-array" && (
        <div className="shape-children">
          <span className="muted">Items</span>
          <ShapeEditor holder={(shape.items as Doc) ?? {}} name="item" objectId={objectId} path={path ? [...path, "items"] : undefined} onChange={(next) => patch("items", next)} />
        </div>
      )}
    </div>
  );
}

const withKey = (obj: Doc, key: string, value: unknown): Doc => {
  const next = { ...obj };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
};
