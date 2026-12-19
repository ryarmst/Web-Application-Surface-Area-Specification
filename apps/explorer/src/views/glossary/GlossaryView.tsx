import { useMemo, useState } from "react";
import { ObjectLink } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { formatRoute } from "../../routing";
import { useExplorer } from "../../store/explorer";
import { glossaryEntries, type GlossaryEntry } from "./entries";

/** Searchable glossary generated from the spec (replaces the tutorial). */
export function GlossaryView({ term, sel }: { term?: string; sel?: string }) {
  const entries = useMemo(glossaryEntries, []);
  const graph = useExplorer((s) => s.app?.graph);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? entries.filter((e) => e.title.toLowerCase().includes(needle) || e.description.toLowerCase().includes(needle) || e.aliases?.some((a) => a.includes(needle)))
    : entries;
  const current = entries.find((e) => e.key === term) ?? shown[0];
  const kinds: Array<GlossaryEntry["kind"]> = ["Object type", "Rule", "Vocabulary"];
  const href = (key: string) => formatRoute({ page: "glossary", term: key, query: sel ? { sel } : {} });

  return (
    <section className="page glossary-page" aria-label="Glossary">
      <nav className="glossary-index" aria-label="Glossary entries">
        <input className="filter" type="search" placeholder="Search terms" aria-label="Search terms" value={q} onChange={(e) => setQ(e.target.value)} />
        {kinds.map((kind) => {
          const list = shown.filter((e) => e.kind === kind);
          if (!list.length) return null;
          return (
            <div key={kind}>
              <h2>
                {kind} <span className="num muted">{list.length}</span>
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
            <p>{current.description || "No description in the spec."}</p>
            {current.aliases?.length ? (
              <p className="muted">
                Also written as <span className="mono">{current.aliases.join(", ")}</span>
              </p>
            ) : null}
            {current.objectType && graph && instances(current.objectType)}
          </>
        ) : (
          <p className="muted">No entry matches.</p>
        )}
      </article>
    </section>
  );

  function instances(type: NonNullable<GlossaryEntry["objectType"]>) {
    const items = type === "observation" ? [...graph!.observations.keys()] : graph!.all(type).map((d) => d.id);
    const app = graph!.application?.name;
    return (
      <section className="instances">
        <h2>
          In {app}: {items.length} {items.length === 1 ? TYPE_META[type].label : TYPE_META[type].plural}
        </h2>
        <ul>
          {items.slice(0, 50).map((id) => (
            <li key={id}>
              <ObjectLink graph={graph!} id={id} />
            </li>
          ))}
        </ul>
      </section>
    );
  }
}
