import { registries } from "@wasms/core";
import { Inline } from "../../components/Inline";
import { matchesEntry, type GlossaryEntry } from "./entries";

export type ListPage = "rules" | "vocabulary";

const RULE_GROUPS: Record<string, { title: string; note: string }> = {
  error: { title: "Error", note: "The model is broken: a tool cannot rely on it." },
  mapped: { title: "Mapped", note: "Missing for a complete map." },
  "scan-ready": { title: "Scan-ready", note: "Missing for an automated scan." },
  analysis: { title: "Analysis", note: "Heuristics that suggest security problems or gaps in testing." },
};

/** "auth-scheme-types" → "Auth scheme types". */
const registryTitle = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");

function groupInfo(page: ListPage, group: string): { title: string; note: string } {
  if (page === "rules") return RULE_GROUPS[group] ?? { title: group, note: "" };
  return { title: registryTitle(group), note: (registries as Record<string, { description?: string }>)[group]?.description ?? "" };
}

/** Every rule, or every vocabulary term, by group, with a search and a group filter that are kept in the address. */
export function TermList({
  page,
  entries,
  q,
  group,
  href,
  onFilter,
}: {
  page: ListPage;
  entries: GlossaryEntry[];
  q: string;
  group: string;
  href(key: string): string;
  onFilter(next: { q: string; group: string }): void;
}) {
  const all = entries.filter((e) => e.kind === (page === "rules" ? "Rule" : "Vocabulary"));
  const groups = [...new Set(all.map((e) => e.group!))];
  const found = all.filter((e) => matchesEntry(e, q));
  const shown = found.filter((e) => !group || e.group === group);
  const noun = page === "rules" ? "rules" : "terms";
  return (
    <article className="glossary-entry glossary-list">
      <h1>{page === "rules" ? "Rules" : "Vocabulary"}</h1>
      <p className="lead">{page === "rules" ? "What the Validator checks in a model." : "The standard terms that fields such as a Control's type or a Shape's semantic can use."}</p>
      <div className="glossary-search">
        <input className="filter" type="search" placeholder={`Search ${noun}`} aria-label={`Search ${page}`} value={q} onChange={(e) => onFilter({ q: e.target.value, group })} />
        <select className="type-select" aria-label={page === "rules" ? "Level" : "List"} value={group} onChange={(e) => onFilter({ q, group: e.target.value })}>
          <option value="">
            {page === "rules" ? "All levels" : "All lists"} ({found.length})
          </option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {groupInfo(page, g).title} ({found.filter((e) => e.group === g).length})
            </option>
          ))}
        </select>
      </div>
      {!shown.length && <p className="muted">No {noun} match.</p>}
      {groups.map((g) => {
        const list = shown.filter((e) => e.group === g);
        if (!list.length) return null;
        const { title, note } = groupInfo(page, g);
        return (
          <section key={g} aria-label={title}>
            <h2>
              {title} <span className="muted">{note}</span>
            </h2>
            <table className="data-table">
              <tbody>
                {list.map((e) => (
                  <tr key={e.key}>
                    <th scope="row" className="mono">
                      <a href={href(e.key)}>{e.rule ?? e.title}</a>
                    </th>
                    <td>
                      {e.rule ? e.title.slice(e.rule.length + 1) : <Inline text={e.description} />}
                      {e.aliases?.length ? <span className="muted"> Also {e.aliases.join(", ")}.</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </article>
  );
}
