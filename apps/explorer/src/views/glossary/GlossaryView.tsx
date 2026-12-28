import type { Graph, ObjectType } from "@wasms/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Inline } from "../../components/Inline";
import { ObjectLink, TypeGlyph } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { appHref, formatRoute, navigate } from "../../routing";
import { useExplorer } from "../../store/explorer";
import { useActiveAnalysis } from "../../validation/active";
import { definitionOf, glossaryEntries, matchesEntry, REGISTRY_FIELDS, type GlossaryEntry } from "./entries";
import { Overview, TYPE_SECTIONS } from "./Overview";
import { TermList, type ListPage } from "./TermList";

const LISTS: Array<{ page: ListPage; label: string; kind: GlossaryEntry["kind"] }> = [
  { page: "rules", label: "Rules", kind: "Rule" },
  { page: "vocabulary", label: "Vocabulary", kind: "Vocabulary" },
];

/**
 * Searchable glossary (plan 9). `#/glossary` is an overview; the index lists
 * object types and concepts, and opens the rules and the vocabulary as pages of
 * their own. Each entry shows the open application's own instances.
 */
export function GlossaryView({ term, query }: { term?: string; query: Record<string, string> }) {
  const { sel, field } = query;
  const entries = useMemo(glossaryEntries, []);
  const app = useExplorer((s) => s.app);
  const validation = useExplorer((s) => s.validation);
  // Suppressed results are left out, and evidence-check results counted, as in the Validator.
  const analysis = useActiveAnalysis();
  const graph = app?.graph;
  const [q, setQ] = useState("");
  const shown = entries.filter((e) => matchesEntry(e, q));
  const current = entries.find((e) => e.key === term);
  const list = LISTS.find((l) => l.page === term);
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

  const types = TYPE_SECTIONS.flatMap((s) => s.types).map((t) => entries.find((e) => e.objectType === t)!);
  const parent = LISTS.find((l) => l.kind === current?.kind);

  let body: ReactNode;
  if (list) {
    body = (
      <TermList
        key={list.page}
        page={list.page}
        entries={entries}
        q={query.q ?? ""}
        group={query.group ?? ""}
        href={href}
        onFilter={(next) => navigate(href(list.page, next), { replace: true })}
      />
    );
  } else if (!term) body = <Overview entries={entries} href={href} />;
  else if (!current)
    body = (
      <article className="glossary-entry">
        <p className="muted">The Glossary has no entry named {term}.</p>
      </article>
    );
  else
    body = (
      <article className="glossary-entry">
        <p className="muted">
          {parent ? <a href={href(parent.page)}>{parent.label}</a> : current.kind}
          {current.group && <span className="mono"> · {current.group}</span>}
        </p>
        <h1>
          {current.objectType && <TypeGlyph type={current.objectType} size={18} />}
          {current.title}
        </h1>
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
      </article>
    );

  return (
    <section className="page glossary-page" aria-label="Glossary">
      <nav className="glossary-index" aria-label="Glossary entries">
        <input className="filter" type="search" placeholder="Search terms and fields" aria-label="Search terms" value={q} onChange={(e) => setQ(e.target.value)} />
        <a href={formatRoute({ page: "glossary", query: sel ? { sel } : {} })} className={term ? "" : "on"} aria-current={term ? undefined : "page"}>
          Overview
        </a>
        <div className="glossary-boxes">
          {LISTS.map((l) => {
            const count = shown.filter((e) => e.kind === l.kind).length;
            const on = list === l || current?.kind === l.kind;
            return (
              <a key={l.page} href={href(l.page, q.trim() ? { q: q.trim() } : {})} className={on ? "on" : ""} aria-current={list === l ? "page" : undefined}>
                {l.label}
                <span className="num muted">
                  {count}
                  {q.trim() ? " found" : ""}
                </span>
              </a>
            );
          })}
        </div>
        <IndexGroup title="Object types" entries={types.filter((e) => shown.includes(e))} current={current} href={href} />
        <IndexGroup title="Concepts" entries={shown.filter((e) => e.kind === "Concept")} current={current} href={href} />
      </nav>
      {body}
    </section>
  );
}

/** One heading of the index with its entries; nothing when a search leaves none. */
function IndexGroup({ title, entries, current, href }: { title: string; entries: GlossaryEntry[]; current?: GlossaryEntry; href(key: string): string }) {
  if (!entries.length) return null;
  return (
    <div>
      <h2>
        {title} <span className="num muted">{entries.length}</span>
      </h2>
      <ul>
        {entries.map((e) => (
          <li key={e.key}>
            <a href={href(e.key)} className={e === current ? "on" : ""} aria-current={e === current ? "page" : undefined}>
              {e.objectType && <TypeGlyph type={e.objectType} />}
              {e.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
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
