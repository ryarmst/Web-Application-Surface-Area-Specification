import type { Exchange, Interaction, Observation } from "@wasms/core";
import { useEffect, useMemo, useState } from "react";
import { notify } from "../actions/notice";
import { Dialog, openDialog } from "../components/Dialog";
import { CheckField, SelectField } from "../editors/fields";
import { evidenceRefs } from "../model/vocab";
import { nameOf } from "../model/describe";
import { Changeset, type Doc } from "../model/edit";
import { explorerStore, useExplorer } from "../store/explorer";

export interface DiffRow {
  section: "status" | "header" | "body";
  key: string;
  a?: string;
  b?: string;
}

/** Leaf values of a JSON document by JSON Pointer; containers are listed too, so a missing object shows once. */
export function flattenJson(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (value !== null && typeof value === "object") {
    if (prefix) out.set(prefix, Array.isArray(value) ? `[${value.length}]` : "{…}");
    for (const [k, v] of Object.entries(value)) flattenJson(v, `${prefix}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, out);
  } else out.set(prefix || "/", JSON.stringify(value));
  return out;
}

const parseJson = (text: string | undefined) => {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** Status, header and JSON field differences between two exchanges' responses (plan 6, item 3). */
export function diffExchanges(a: Exchange, b: Exchange): { rows: DiffRow[]; json: boolean } {
  const rows: DiffRow[] = [];
  const ra = a.entry.response;
  const rb = b.entry.response;
  rows.push({ section: "status", key: "status", a: ra ? String(ra.status) : undefined, b: rb ? String(rb.status) : undefined });
  const headers = (r: typeof ra) => {
    const m = new Map<string, string>();
    for (const h of r?.headers ?? []) {
      const k = h.name.toLowerCase();
      m.set(k, m.has(k) ? `${m.get(k)}, ${h.value}` : h.value);
    }
    return m;
  };
  const ha = headers(ra);
  const hb = headers(rb);
  for (const k of [...new Set([...ha.keys(), ...hb.keys()])].sort()) rows.push({ section: "header", key: k, a: ha.get(k), b: hb.get(k) });
  const ja = parseJson(ra?.content?.text);
  const jb = parseJson(rb?.content?.text);
  const json = ja !== undefined && jb !== undefined;
  if (json) {
    const fa = flattenJson(ja);
    const fb = flattenJson(jb);
    for (const k of [...new Set([...fa.keys(), ...fb.keys()])].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))) rows.push({ section: "body", key: k, a: fa.get(k), b: fb.get(k) });
  } else {
    const ta = ra?.content?.text ?? "";
    const tb = rb?.content?.text ?? "";
    rows.push({ section: "body", key: "body", a: ta ? `${ta.length} characters` : undefined, b: tb ? `${tb.length} characters` : undefined });
    if (ta !== tb && ta.length === tb.length) rows.at(-1)!.b += " (different)";
  }
  return { rows, json };
}

/** Records which response fields each Observation's exchange had (fieldAccess.response). */
export function recordFieldAccess(set: Changeset, observationId: string, path: string, observed: "present" | "absent"): void {
  set.update(observationId, (o) => {
    const access = (o.fieldAccess as Doc | undefined) ?? {};
    const response = ((access.response as Doc[] | undefined) ?? []).filter((e) => e.path !== path);
    response.push({ path, observed });
    o.fieldAccess = { ...access, response };
  });
}

export function openEvidenceDiff(interactionId: string, a?: string, b?: string): void {
  openDialog((close) => <EvidenceDiff interactionId={interactionId} initialA={a} initialB={b} onClose={close} />);
}

function EvidenceDiff({ interactionId, initialA, initialB, onClose }: { interactionId: string; initialA?: string; initialB?: string; onClose(): void }) {
  const app = useExplorer((s) => s.app)!;
  const writable = !app.backend.readOnly;
  const interaction = app.graph.get(interactionId) as Interaction | undefined;
  const withEvidence = (interaction?.observations ?? []).filter((o) => evidenceRefs(o as unknown as Doc).length);
  const [a, setA] = useState(initialA ?? withEvidence[0]?.id);
  const [b, setB] = useState(initialB ?? withEvidence.find((o) => o.id !== (initialA ?? withEvidence[0]?.id))?.id);
  const [showAll, setShowAll] = useState(false);
  const [exchanges, setExchanges] = useState<{ a?: Exchange | null; b?: Exchange | null }>({});
  const hashOf = (id: string | undefined) => {
    const o = interaction?.observations?.find((x) => x.id === id);
    return o ? evidenceRefs(o as unknown as Doc)[0] : undefined;
  };
  useEffect(() => {
    let live = true;
    const load = (h: string | undefined) => (h ? app.backend.getExchange(app.summary.slug, h).then((e) => e ?? null, () => null) : Promise.resolve(null));
    setExchanges({});
    void Promise.all([load(hashOf(a)), load(hashOf(b))]).then(([ea, eb]) => live && setExchanges({ a: ea, b: eb }));
    return () => {
      live = false;
    };
  }, [a, b]); // eslint-disable-line react-hooks/exhaustive-deps
  const diff = useMemo(() => (a !== b && exchanges.a && exchanges.b ? diffExchanges(exchanges.a, exchanges.b) : undefined), [a, b, exchanges]);
  const access = (id: string | undefined) => new Map((((interaction?.observations?.find((o) => o.id === id) as Observation | undefined)?.fieldAccess?.response ?? []) as Array<{ path: string; observed: string }>).map((e) => [e.path, e.observed]));
  const accessA = access(a);
  const accessB = access(b);

  const record = (row: DiffRow) => {
    const set = new Changeset(explorerStore().getState().app!.graph);
    recordFieldAccess(set, a!, row.key, row.a !== undefined ? "present" : "absent");
    recordFieldAccess(set, b!, row.key, row.b !== undefined ? "present" : "absent");
    if (explorerStore().getState().edit(`Record field access for ${row.key}`, set)) notify(`Recorded ${row.key} in both Observations' field access`);
  };

  const options = (interaction?.observations ?? []).map((o) => ({ value: o.id, label: `${o.name ?? nameOf(app.graph, o.stateRef)} · ${o.disposition ?? "?"}${evidenceRefs(o as unknown as Doc).length ? "" : " (no evidence)"}` }));
  const rows = diff ? diff.rows.filter((r) => showAll || r.a !== r.b) : [];
  return (
    <Dialog wide title={`Compare evidence · ${interaction?.name ?? ""}`} onClose={onClose}>
      <div className="diff-pickers">
        <SelectField label="First Observation" value={a} options={options} onChange={setA} />
        <span className="muted">with</span>
        <SelectField label="Second Observation" value={b} options={options} onChange={setB} />
        <span className="spacer" />
        <CheckField label="Show equal fields" checked={showAll} onChange={setShowAll} />
      </div>
      {withEvidence.length < 2 && (
        <p className="muted">
          Comparing needs two Observations with evidence on this Interaction; {withEvidence.length === 0 ? "none has any" : "only one has some"}.
        </p>
      )}
      {a && a === b && <p className="v-mapped">Choose two different Observations.</p>}
      {(exchanges.a === null || exchanges.b === null) && <p className="v-mapped">{exchanges.a === null ? "The first" : "The second"} Observation has no stored exchange.</p>}
      {diff && (
        <table className="diff-table" aria-label="Differences">
          <thead>
            <tr>
              <th>Field</th>
              <th>{nameOf(app.graph, a!)}</th>
              <th>{nameOf(app.graph, b!)}</th>
              <th aria-label="Field access" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  The responses do not differ{diff.json ? "" : " in status or headers; the bodies are not JSON"}.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const oneSided = r.section === "body" && diff.json && (r.a === undefined) !== (r.b === undefined);
              // Recorded only when both Observations have it; Record writes both.
              const recorded = accessA.has(r.key) && accessB.has(r.key);
              return (
                <tr key={`${r.section}:${r.key}`} className={r.a === r.b ? "same" : oneSided ? "one-sided" : "changed"}>
                  <td className="mono">
                    <span className="muted">{r.section === "body" || r.section === r.key ? "" : `${r.section} `}</span>
                    {r.key}
                  </td>
                  <td className="mono">{r.a ?? <span className="muted">absent</span>}</td>
                  <td className="mono">{r.b ?? <span className="muted">absent</span>}</td>
                  <td>
                    {oneSided &&
                      (recorded ? (
                        <span className="muted" title={`Field access: ${accessA.get(r.key) ?? "?"} / ${accessB.get(r.key) ?? "?"}`}>
                          recorded
                        </span>
                      ) : writable ? (
                        <button className="btn small" onClick={() => record(r)} title="Record which Observation saw this field (fieldAccess.response)">
                          Record
                        </button>
                      ) : null)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}
