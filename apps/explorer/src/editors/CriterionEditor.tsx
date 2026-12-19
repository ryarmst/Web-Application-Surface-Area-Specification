import { criterionError, evaluateCriterion, parseExpression, resolveExpression, scopeFromExchange, type Criterion, type ExpressionScope, type HarEntry } from "@wasms/core";
import { Check, FlaskConical, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { parseResponse, responseEntry } from "../capture/parse";
import { useExplorer } from "../store/explorer";
import { SelectField, TextField } from "./fields";
import { EXPRESSION_HINTS } from "./values";

const TYPES = ["simple", "regex", "jsonpath", "xpath"] as const;

/**
 * A list of Criteria (plan 6.1) with a syntax check per row and the live
 * tester (plan 6, item 2): pick a linked exchange or paste a response and see
 * which Criteria hold, with the values their expressions resolved to.
 */
export function CriterionEditor({ value, onChange, evidence = [], label }: { value: Criterion[]; onChange(next: Criterion[]): void; evidence?: string[]; label: string }) {
  const [testing, setTesting] = useState(false);
  const [scope, setScope] = useState<ExpressionScope>();
  const update = (i: number, patch: Partial<Criterion>) =>
    onChange(
      value.map((c, j) => {
        if (j !== i) return c;
        const next: Record<string, unknown> = { ...c, ...patch };
        for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k];
        if (next.type === "simple") delete next.type;
        return next as unknown as Criterion;
      }),
    );
  return (
    <div className="criteria" aria-label={label}>
      {value.length === 0 && <p className="muted">No criteria.</p>}
      <ol>
        {value.map((c, i) => {
          const syntax = c.condition ? criterionError(c) : "A condition is required.";
          const result = scope && !syntax ? safeEvaluate(c, scope) : undefined;
          return (
            <li key={i} className={`criterion${syntax ? " invalid" : ""}`}>
              <div className="criterion-line">
                {result && (
                  <span className={`verdict ${result.matched ? "pass" : "fail"}`} title={result.note ?? (result.matched ? "Holds" : "Does not hold")}>
                    {result.matched ? <Check size={12} aria-label="holds" /> : <X size={12} aria-label="does not hold" />}
                  </span>
                )}
                <SelectField label={`Criterion ${i + 1} type`} value={c.type ?? "simple"} options={TYPES} onChange={(t) => update(i, { type: (t ?? "simple") as Criterion["type"] })} />
                {(c.type ?? "simple") !== "simple" || c.context ? (
                  <TextField label={`Criterion ${i + 1} context`} mono placeholder="context, e.g. $response.body" value={c.context} options={EXPRESSION_HINTS} onCommit={(v) => update(i, { context: v })} />
                ) : null}
                <TextField label={`Criterion ${i + 1} condition`} mono className="grow" placeholder="$statusCode == 200" value={c.condition} options={EXPRESSION_HINTS} onCommit={(v) => update(i, { condition: v })} />
                <button className="icon-btn tiny" aria-label={`Remove criterion ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                  <Trash2 size={11} />
                </button>
              </div>
              {syntax && <span className="field-error">{syntax}</span>}
              {result && <Resolved criterion={c} scope={scope!} note={result.note} />}
            </li>
          );
        })}
      </ol>
      <div className="criteria-actions">
        <button className="btn small" onClick={() => onChange([...value, { condition: "$statusCode == 200" }])}>
          <Plus size={12} /> Criterion
        </button>
        <button className={`btn small${testing ? " on" : ""}`} aria-pressed={testing} onClick={() => setTesting((t) => !t)}>
          <FlaskConical size={12} /> Test
        </button>
      </div>
      {testing && <Tester evidence={evidence} onScope={setScope} criteria={value} scope={scope} />}
    </div>
  );
}

/** Expressions inside a condition or template, outside quoted strings. */
function findExpressions(text: string): ReturnType<typeof parseExpression>[] {
  const unquoted = text.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, " ");
  const out: ReturnType<typeof parseExpression>[] = [];
  for (const m of unquoted.matchAll(/\$[A-Za-z]+(?:\.[A-Za-z0-9_-]+)*(?:#\/[^\s'"}]*)?/g)) {
    try {
      out.push(parseExpression(m[0]));
    } catch {
      // Not an expression root; criterionError reports it.
    }
  }
  return out;
}

function safeEvaluate(c: Criterion, scope: ExpressionScope) {
  try {
    return evaluateCriterion(c, scope);
  } catch (err) {
    return { matched: false, unresolved: [], note: (err as Error).message };
  }
}

/** The values a Criterion's expressions resolved to. */
function Resolved({ criterion, scope, note }: { criterion: Criterion; scope: ExpressionScope; note?: string }) {
  const sources = [...(criterion.context ? findExpressions(criterion.context) : []), ...((criterion.type ?? "simple") === "simple" ? findExpressions(criterion.condition) : [])];
  const seen = new Set<string>();
  const shown = sources.filter((e) => !seen.has(e.source) && seen.add(e.source));
  if (!shown.length && !note) return null;
  return (
    <ul className="resolved">
      {shown.map((e) => {
        const v = resolveExpression(e, scope);
        const text = v === undefined ? "unresolved" : typeof v === "string" ? JSON.stringify(v.length > 120 ? `${v.slice(0, 117)}…` : v) : JSON.stringify(v)?.slice(0, 120);
        return (
          <li key={e.source} className="mono">
            {e.source} <span className={v === undefined ? "v-mapped" : "muted"}>= {text}</span>
          </li>
        );
      })}
      {note && <li className="v-mapped">{note}</li>}
    </ul>
  );
}

function Tester({ evidence, onScope, criteria, scope }: { evidence: string[]; onScope(scope: ExpressionScope | undefined): void; criteria: Criterion[]; scope?: ExpressionScope }) {
  const app = useExplorer((s) => s.app);
  const [chosen, setSource] = useState<string>(evidence[0] ?? "paste");
  // Evidence can change under the tester (an undo, another window): fall back to the first exchange.
  const source = chosen === "paste" || evidence.includes(chosen) ? chosen : (evidence[0] ?? "paste");
  const [pasted, setPasted] = useState("");
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    let live = true;
    setMessage(undefined);
    if (source === "paste") {
      if (!pasted.trim()) {
        onScope(undefined);
        return;
      }
      try {
        onScope(scopeFromExchange(responseEntry(parseResponse(pasted))));
      } catch (err) {
        onScope(undefined);
        setMessage((err as Error).message);
      }
      return;
    }
    if (!app) return;
    app.backend.getExchange(app.summary.slug, source).then(
      (e) => {
        if (!live) return;
        if (!e) {
          onScope(undefined);
          setMessage("This exchange is not stored with the application.");
        } else onScope(scopeFromExchange(e.entry as HarEntry));
      },
      (err) => live && setMessage(String(err)),
    );
    return () => {
      live = false;
    };
  }, [source, pasted, app]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onScope(undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  const results = scope ? criteria.map((c) => (criterionError(c) ? undefined : safeEvaluate(c, scope))) : [];
  const all = scope && criteria.length > 0 && results.every((r) => r?.matched);
  return (
    <div className="tester">
      <div className="tester-source">
        <label>
          <span className="muted">Test against</span>{" "}
          <select aria-label="Test against" value={source} onChange={(e) => setSource(e.target.value)}>
            {evidence.map((h) => (
              <option key={h} value={h}>
                exchange {h.slice(7, 19)}…
              </option>
            ))}
            <option value="paste">a pasted response</option>
          </select>
        </label>
        {scope && (
          <strong className={all ? "pass" : "fail"} role="status">
            {all ? "All criteria hold" : `${results.filter((r) => r?.matched).length} of ${criteria.length} hold`}
          </strong>
        )}
      </div>
      {source === "paste" && <textarea aria-label="Response to test" className="mono" rows={6} placeholder={"HTTP/1.1 403 Forbidden\nContent-Type: application/json\n\n{\"error\": \"forbidden\"}"} value={pasted} onChange={(e) => setPasted(e.target.value)} />}
      {message && <p className="field-error">{message}</p>}
    </div>
  );
}
