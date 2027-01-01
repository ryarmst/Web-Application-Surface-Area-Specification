import { registries } from "@wasms/core";
import { useState } from "react";
import type { Doc } from "../model/edit";
import { useExplorer } from "../store/explorer";
import { RefPicker } from "./RefPicker";
import { CheckField, SelectField, TextField } from "./fields";

interface VocabEntry {
  term: string;
  description?: string;
  aliases?: string[];
}

export function vocabulary(name: string): VocabEntry[] {
  return ((registries as Record<string, { entries?: unknown[] }>)[name]?.entries ?? []) as VocabEntry[];
}

/**
 * A registry term (plan 6.1): suggests the registry's terms, says when a value
 * is an alias, and accepts `x-` extension terms.
 */
export function VocabCombobox({ registry, value, onCommit, label }: { registry: string; value: string | undefined; onCommit(value: string | undefined): void; label: string }) {
  const entries = vocabulary(registry);
  const entry = entries.find((e) => e.term === value);
  const aliasOf = !entry && value ? entries.find((e) => e.aliases?.includes(value)) : undefined;
  const note = !value
    ? undefined
    : entry
      ? entry.description
      : aliasOf
        ? `Alias of ${aliasOf.term}`
        : value.startsWith("x-")
          ? "Extension term"
          : `Not in the ${registry} registry: use a listed term or an x- term`;
  return (
    <span className="vocab">
      <TextField label={label} value={value} mono options={entries.map((e) => e.term)} onCommit={(v) => onCommit(v.trim() || undefined)} />
      {note && <small className={entry || aliasOf || value?.startsWith("x-") ? "muted" : "v-mapped"}>{note}</small>}
    </span>
  );
}

const ORIGINS = ["observed", "documented", "inferred", "manual"] as const;

/** Origin, verification, confidence, source and evidence on one line (plan 6.1). */
export function ProvenanceEditor({ value, onChange }: { value: Doc | undefined; onChange(next: Doc): void }) {
  const p = value ?? { origin: "manual", verified: false, confidence: 1 };
  const stored = useExplorer((s) => s.app?.evidence ?? []);
  const evidence = (p.evidence as string[] | undefined) ?? [];
  const change = (key: string, v: unknown) => {
    const next = { ...p };
    if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete next[key];
    else next[key] = v;
    onChange(next);
  };
  return (
    <div className="provenance-editor">
      <SelectField label="Origin" value={String(p.origin ?? "manual")} options={ORIGINS} onChange={(v) => change("origin", v ?? "manual")} />
      <CheckField label="Verified" checked={p.verified === true} onChange={(v) => change("verified", v)} />
      <label className="inline">
        <span className="muted">confidence</span>
        <TextField
          label="Confidence"
          type="number"
          className="narrow"
          value={Number(p.confidence ?? 1)}
          onCommit={(v) => {
            const n = Number(v);
            if (Number.isFinite(n)) change("confidence", Math.min(1, Math.max(0, n)));
          }}
        />
      </label>
      <TextField label="Source" placeholder="source" value={p.source as string | undefined} onCommit={(v) => change("source", v.trim())} />
      <details className="evidence-picker">
        <summary>
          {evidence.length} {evidence.length === 1 ? "exchange" : "exchanges"}
        </summary>
        <ul>
          {[...new Set([...evidence, ...stored])].map((hash) => (
            <li key={hash}>
              <CheckField
                label={`${hash.slice(7, 19)}…${stored.includes(hash) ? "" : " (not stored)"}`}
                checked={evidence.includes(hash)}
                onChange={(on) => change("evidence", on ? [...evidence, hash] : evidence.filter((h) => h !== hash))}
              />
            </li>
          ))}
          {!stored.length && !evidence.length && <li className="muted">No exchanges are stored with this application.</li>}
        </ul>
      </details>
    </div>
  );
}

export const VALUE_SOURCES = ["literal", "expression", "computed", "roleRelative", "generated", "fuzz", "external", "variable"] as const;
export type ValueSourceKind = (typeof VALUE_SOURCES)[number];

const SOURCE_LABEL: Record<ValueSourceKind, string> = {
  literal: "Literal",
  expression: "Expression",
  computed: "Computed",
  roleRelative: "Role-relative",
  generated: "Generated",
  fuzz: "Fuzz",
  external: "External",
  variable: "Variable",
};

const DEFAULTS: Record<ValueSourceKind, unknown> = {
  literal: "",
  expression: "$inputs.",
  computed: { fn: "extract" },
  roleRelative: { ownership: "self" },
  generated: { strategy: "uuid" },
  fuzz: {},
  external: {},
  variable: "value",
};

/** Completions for expressions (docs/expressions.md). */
export const EXPRESSION_HINTS = [
  "$inputs.",
  "$session.",
  "$principal.username",
  "$principal.attributes.",
  "$secrets.",
  "$vars.",
  "$steps.",
  "$workflows.",
  "$request.header.",
  "$request.body",
  "$response.body",
  "$response.body#/",
  "$response.header.",
  "$response.cookie.",
  "$response.status",
  "$statusCode",
  "$url",
  "$method",
];

export function sourceKind(holder: Doc): ValueSourceKind | undefined {
  return VALUE_SOURCES.find((k) => k in holder);
}

/** The sources a parameter's default is edited with here. The others a default may have are shown and kept. */
export const DEFAULT_SOURCES: readonly ValueSourceKind[] = ["literal", "expression", "roleRelative"];

/**
 * Where an Input's value comes from (plan 6.1): a switch between the eight
 * value sources, each with its own fields. Switching replaces the old source.
 * With `kinds`, only those are offered, and a source outside them is shown as JSON and kept
 * until another is chosen. With `empty`, the source can be removed.
 */
export function ValueSourceEditor({ holder, onChange, kinds = VALUE_SOURCES, empty, label = "Value source" }: { holder: Doc; onChange(next: Doc): void; kinds?: readonly ValueSourceKind[]; empty?: string; label?: string }) {
  const kind = sourceKind(holder);
  const editable = !kind || kinds.includes(kind);
  const clear = () => {
    const next: Doc = { ...holder };
    for (const s of VALUE_SOURCES) delete next[s];
    onChange(next);
  };
  const with_ = (k: ValueSourceKind, value: unknown) => {
    const next: Doc = { ...holder };
    for (const s of VALUE_SOURCES) delete next[s];
    next[k] = value;
    onChange(next);
  };
  const value = kind ? holder[kind] : undefined;
  const obj = (value && typeof value === "object" ? value : {}) as Doc;
  const patch = (key: string, v: unknown) => {
    const next = { ...obj };
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    with_(kind!, next);
  };
  return (
    <div className="value-source">
      <SelectField
        label={label}
        value={kind}
        empty={empty}
        options={[...kinds.map((k) => ({ value: k, label: SOURCE_LABEL[k] })), ...(kind && !editable ? [{ value: kind, label: `${SOURCE_LABEL[kind]} (edit as JSON)` }] : [])]}
        onChange={(k) => (k ? k !== kind && with_(k as typeof kind & string, structuredClone(DEFAULTS[k as keyof typeof DEFAULTS])) : kind && clear())}
      />
      {kind && !editable && <code className="mono muted source-json">{JSON.stringify(value)}</code>}
      {editable && <SourceFields kind={kind} value={value} obj={obj} with_={with_} patch={patch} />}
    </div>
  );
}

function SourceFields({ kind, value, obj, with_, patch }: { kind: ValueSourceKind | undefined; value: unknown; obj: Doc; with_(k: ValueSourceKind, value: unknown): void; patch(key: string, v: unknown): void }) {
  return (
    <>
      {kind === "literal" && <LiteralEditor value={value} onChange={(v) => with_("literal", v)} />}
      {kind === "expression" && <TextField label="Expression" mono value={String(value ?? "")} options={EXPRESSION_HINTS} onCommit={(v) => with_("expression", v)} />}
      {kind === "variable" && <TextField label="Variable name" mono value={String(value ?? "")} onCommit={(v) => with_("variable", v)} />}
      {kind === "computed" && (
        <>
          <TextField label="Function" mono value={String(obj.fn ?? "")} options={vocabulary("computed-functions").map((e) => e.term)} onCommit={(v) => patch("fn", v)} />
          <JsonText label="Arguments" value={obj.args} onCommit={(v) => patch("args", v)} placeholder='{"value": {"expression": "$inputs.x"}}' />
        </>
      )}
      {kind === "roleRelative" && (
        <>
          <SelectField label="Ownership" value={String(obj.ownership ?? "self")} options={["self", "other", "any"]} onChange={(v) => patch("ownership", v ?? "self")} />
          <RefPicker label="Entity" types={["entity"]} value={obj.entityRef as string | undefined} onChange={(v) => patch("entityRef", v)} />
        </>
      )}
      {kind === "generated" && <TextField label="Strategy" value={String(obj.strategy ?? "")} options={["uuid", "random", "unique-email", "sequence"]} onCommit={(v) => patch("strategy", v)} />}
      {kind === "fuzz" && <TextField label="Payload set" value={obj.payloadSet as string | undefined} placeholder="e.g. sqli" options={["sqli", "xss", "path-traversal", "command-injection", "ssti", "ssrf"]} onCommit={(v) => patch("payloadSet", v)} />}
      {kind === "external" && <TextField label="Prompt" value={obj.prompt as string | undefined} placeholder="Shown to the tester, e.g. Enter the OTP" onCommit={(v) => patch("prompt", v)} />}
    </>
  );
}

/** A literal as text, or as JSON for numbers, booleans, objects and arrays. */
function LiteralEditor({ value, onChange }: { value: unknown; onChange(value: unknown): void }) {
  const [json, setJson] = useState(typeof value !== "string");
  return (
    <span className="literal">
      <select aria-label="Literal type" value={json ? "json" : "text"} onChange={(e) => setJson(e.target.value === "json")}>
        <option value="text">text</option>
        <option value="json">JSON</option>
      </select>
      {json ? <JsonText label="Literal" value={value} onCommit={onChange} /> : <TextField label="Literal" mono value={typeof value === "string" ? value : JSON.stringify(value)} onCommit={onChange} />}
    </span>
  );
}

/** A JSON value in a text box; invalid JSON is shown, not committed. */
export function JsonText({ value, onCommit, label, placeholder, multiline = false }: { value: unknown; onCommit(value: unknown): void; label: string; placeholder?: string; multiline?: boolean }) {
  const [error, setError] = useState<string>();
  return (
    <span className="json-text">
      <TextField
        label={label}
        mono
        multiline={multiline}
        placeholder={placeholder}
        value={value === undefined ? "" : JSON.stringify(value, null, multiline ? 2 : undefined)}
        onCommit={(text) => {
          if (!text.trim()) {
            setError(undefined);
            onCommit(undefined);
            return;
          }
          try {
            onCommit(JSON.parse(text));
            setError(undefined);
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      />
      {error && <span className="field-error">{error}</span>}
    </span>
  );
}
