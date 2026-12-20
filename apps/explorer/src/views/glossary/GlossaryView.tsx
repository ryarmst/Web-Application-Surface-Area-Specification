import type { Graph, ObjectType } from "@wasms/core";
import { useEffect, useMemo, useState } from "react";
import { Inline } from "../../components/Inline";
import { ObjectLink } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { appHref, formatRoute } from "../../routing";
import { useExplorer } from "../../store/explorer";
import { useActiveAnalysis } from "../../validation/active";
import { definitionOf, glossaryEntries, REGISTRY_FIELDS, type GlossaryEntry, type GlossaryKind } from "./entries";

const KINDS: GlossaryKind[] = ["Concept", "Object type", "Rule", "Vocabulary"];

/**
 * Searchable glossary (plan 9): concepts, object types with their fields and
 * references, every rule, and every vocabulary term, each with the open
 * application's own instances.
 */
export function GlossaryView({ term, sel, field }: { term?: string; sel?: string; field?: string }) {
  const entries = useMemo(glossaryEntries, []);
  const app = useExplorer((s) => s.app);
  const validation = useExplorer((s) => s.validation);
  // Suppressed results are left out, and evidence-check results counted, as in the Validator.
  const analysis = useActiveAnalysis();
  const graph = app?.graph;
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? entries.filter(
        (e) =>
          e.title.toLowerCase().includes(needle) ||
          e.description.toLowerCase().includes(needle) ||
          e.aliases?.some((a) => a.toLowerCase().includes(needle)) ||
          e.fields?.some((f) => f.name.toLowerCase().includes(needle)) ||
          e.values?.some((v) => v.term.toLowerCase().includes(needle)),
      )
    : entries;
  const current = entries.find((e) => e.key === term) ?? shown[0];
  const href = (key: string, extra: Record<string, string> = {}) => formatRoute({ page: "glossary", term: key, query: { ...(sel ? { sel } : {}), ...extra } });
  const link = (key: string) => {
    const target = definitionOf(key)?.entry;
    return target ? (
      <a key={key} href={href(target.key)}>
        {target.title}
      </a>
    ) : null;
  };

  // A field named in the route (from a hover link) is scrolled to.
  useEffect(() => {
    if (field) document.getElementById(`field-${field}`)?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [field, current?.key]);

  return (
    <section className="page glossary-page" aria-label="Glossary">
      <nav className="glossary-index" aria-label="Glossary entries">
        <input className="filter" type="search" placeholder="Search terms and fields" aria-label="Search terms" value={q} onChange={(e) => setQ(e.target.value)} />
        {KINDS.map((kind) => {
          const list = shown.filter((e) => e.kind === kind);
          if (!list.length) return null;
          return (
            <div key={kind}>
              <h2>
                {kind === "Object type" ? "Object types" : kind === "Vocabulary" ? kind : `${kind}s`} <span className="num muted">{list.length}</span>
              </h2>
              <ul>
                {list.map((e) => (
                  <li key={e.key}>
                    <a href={href(e.key)} className={e.key === current?.key ? "on" : ""} aria-current={e.key === current?.key ? "true" : undefined}>
                      {e.title}
                      {e.kind === "Vocabulary" && <span className="muted mono hint">{e.group}</span>}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      <article className="glossary-entry">
        {current ? (
          <>
            <p className="muted">
              {current.kind}
              {current.group && <span className="mono"> · {current.group}</span>}
            </p>
            <h1>{current.title}</h1>
            <p className="lead">{current.description ? <Inline text={current.description} /> : "No description in the spec."}</p>
            {current.body?.map((para, i) => (
              <p key={i}>
                <Inline text={para} />
              </p>
            ))}
            {current.aliases?.length ? (
              <p className="muted">
                Also written as <span className="mono">{current.aliases.join(", ")}</span>
              </p>
            ) : null}
            {current.values && <Values values={current.values} counts={graph ? valueCounts(current.key, graph) : undefined} />}
            {current.fields && current.fields.length > 0 && (
              <section>
                <h2>Fields</h2>
                <table className="data-table glossary-fields">
                  <thead>
                    <tr>
                      <th scope="col">Field</th>
                      <th scope="col">Type</th>
                      <th scope="col">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.fields.map((f) => (
                      <tr key={f.name} id={`field-${f.name}`} className={f.name === field ? "selected" : ""}>
                        <th scope="row" className="mono">
                          {f.name}
                          {f.required && <span className="muted" title="required"> *</span>}
                        </th>
                        <td className="mono muted">{f.type}</td>
                        <td>{f.description ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            {(current.refersTo?.length || current.referredBy?.length) && (
              <section className="glossary-refs">
                {current.refersTo && current.refersTo.length > 0 && (
                  <div>
                    <h2>Refers to</h2>
                    <ul>
                      {current.refersTo.map((r) => (
                        <li key={`${r.field}|${r.type}`}>
                          {r.type === "any" ? "Any object" : <a href={href(`type.${r.type}`)}>{TYPE_META[r.type].label}</a>} <span className="mono muted">{r.field}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {current.referredBy && current.referredBy.length > 0 && (
                  <div>
                    <h2>Referred to by</h2>
                    <ul>
                      {current.referredBy.map((r) => (
                        <li key={`${r.field}|${r.type}`}>
                          <a href={href(`type.${r.type}`)}>{TYPE_META[r.type].label}</a> <span className="mono muted">{r.field}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
            {current.related?.length ? (
              <p className="glossary-related">
                See also: {current.related.map(link).reduce<React.ReactNode[]>((acc, el, i) => (el ? [...acc, ...(acc.length ? [<span key={`s${i}`}> · </span>] : []), el] : acc), [])}
              </p>
            ) : null}
            {current.doc && (
              <p className="muted">
                Source: <span className="mono">{current.doc}</span>
              </p>
            )}
            {graph && app && <Instances entry={current} graph={graph} slug={app.summary.slug} name={graph.application?.name ?? app.summary.slug} results={[...validation.findings, ...analysis]} />}
          </>
        ) : (
          <p className="muted">No entry matches.</p>
        )}
      </article>
    </section>
  );
}

/** A concept's values; with counts, every row says how often the open application uses it. */
function Values({ values, counts }: { values: Array<{ term: string; description: string }>; counts?: Map<string, number> }) {
  return (
    <table className="data-table glossary-values">
      <tbody>
        {values.map((v) => (
          <tr key={v.term}>
            <th scope="row" className="mono">
              {v.term}
            </th>
            <td>{v.description}</td>
            {counts && <td className="num muted">{counts.get(v.term) ?? 0} in this application</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Counts of a concept's values in the open application, for the values the model records directly. */
function valueCounts(key: string, graph: Graph): Map<string, number> | undefined {
  const tally = (values: Array<string | undefined>) => {
    const out = new Map<string, number>();
    for (const v of values) if (v) out.set(v, (out.get(v) ?? 0) + 1);
    return out;
  };
  if (key === "concept.disposition") return tally([...graph.observations.values()].map((o) => o.observation.disposition));
  if (key === "concept.provenance") return tally([...graph.documents.values()].map((d) => (d.doc as { provenance?: { origin?: string } }).provenance?.origin));
  if (key === "concept.safety") return tally(graph.interactions.map((i) => i.safety));
  if (key === "concept.review-status") return tally([...graph.interactions, ...graph.workflows, ...graph.shapes].map((d) => (d as { reviewStatus?: string }).reviewStatus ?? "unreviewed"));
  return undefined;
}

/** The open application's own instances of an entry (plan 9). */
function Instances({ entry, graph, slug, name, results }: { entry: GlossaryEntry; graph: Graph; slug: string; name: string; results: Array<{ rule: string }> }) {
  let ids: string[] = [];
  let heading = "";
  if (entry.objectType) {
    const type = entry.objectType;
    ids = type === "observation" ? [...graph.observations.keys()] : graph.all(type).map((d) => d.id);
    heading = `${ids.length} ${ids.length === 1 ? TYPE_META[type].label : TYPE_META[type].plural}`;
  } else if (entry.kind === "Vocabulary" && entry.group && REGISTRY_FIELDS[entry.group]) {
    const { type, path } = REGISTRY_FIELDS[entry.group]!;
    ids = graph
      .all(type as ObjectType)
      .filter((d) => {
        const value = path.reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], d);
        // Encodings may be written as a name or as { encoding, settings }.
        const term = (x: unknown) => (typeof x === "string" ? x : (x as { encoding?: string } | undefined)?.encoding);
        return Array.isArray(value) ? value.some((x) => term(x) === entry.title) : term(value) === entry.title;
      })
      .map((d) => d.id);
    heading = `${ids.length} ${ids.length === 1 ? TYPE_META[type as ObjectType].label : TYPE_META[type as ObjectType].plural} use it`;
  } else if (entry.rule) {
    const n = results.filter((r) => r.rule === entry.rule).length;
    return (
      <section className="instances">
        <h2>
          In {name}: {n} {n === 1 ? "result" : "results"}
        </h2>
        {n > 0 && <a href={appHref(slug, "validator", [], { rule: entry.rule! })}>Show them in the Validator</a>}
      </section>
    );
  } else return null;
  return (
    <section className="instances">
      <h2>
        In {name}: {heading}
      </h2>
      <ul>
        {ids.slice(0, 50).map((id) => (
          <li key={id}>
            <ObjectLink graph={graph} id={id} />
          </li>
        ))}
      </ul>
      {ids.length > 50 && <p className="muted">and {ids.length - 50} more</p>}
    </section>
  );
}
