import type { ObjectType } from "@wasms/core";
import { TypeGlyph } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import type { GlossaryEntry } from "./entries";

/** Object types in reading order: what is exposed, who calls it, what moves, what was learned. */
export const TYPE_SECTIONS: Array<{ title: string; note: string; types: ObjectType[] }> = [
  { title: "Surface", note: "What is exposed.", types: ["application", "targetScope", "interface", "interaction", "observation"] },
  { title: "Actors", note: "Who is calling, and how they sign in.", types: ["principal", "role", "state", "authScheme", "context"] },
  { title: "Workflows and data", note: "Sequences of requests, and the values that move between them.", types: ["workflow", "shape", "entity"] },
  { title: "Controls, Technologies and Findings", note: "What pushed back, what the application runs on, and what was learned.", types: ["control", "technology", "finding"] },
  { title: "Engagements", note: "What one test may cover. The rest of the model does not depend on it.", types: ["engagement"] },
];

const USES: Array<{ title: string; text: string }> = [
  { title: "Browse the surface", text: "Surface lists every Interaction with its outcome for each State. Graph draws how the objects connect." },
  { title: "Find what is untested", text: "Matrix sets Interactions against States, so a missing Observation shows as a gap. Choose an Engagement to leave out what it does not cover." },
  { title: "Build a request", text: "Right-click an Interaction and choose Send to Composer, then fill in its request for a State and copy it. Nothing is sent to the application." },
  { title: "Check the model", text: "Validator reports errors, gaps and likely security problems, each under a rule." },
];

/** The Glossary's landing page: what a model is, how to use one, and every object type with its icon. */
export function Overview({ entries, href }: { entries: GlossaryEntry[]; href(key: string): string }) {
  const description = (type: ObjectType) => entries.find((e) => e.objectType === type)?.description ?? "";
  const link = (key: string, text: string) => <a href={href(key)}>{text}</a>;
  return (
    <article className="glossary-entry glossary-overview">
      <h1>How WASMS describes an application</h1>
      <p className="lead">A WASMS model records what a web application exposes and how it actually behaves for different users, as seen in testing rather than as designed.</p>
      <section>
        <h2>The main idea</h2>
        <p>
          An {link("type.application", "Application")} is reachable at one or more {link("type.targetScope", "Target Scopes")}. Each has {link("type.interface", "Interfaces")}, such as a REST API, and each Interface has{" "}
          {link("type.interaction", "Interactions")}, such as <code>GET /orders/{"{orderId}"}</code>.
        </p>
        <p>
          The same request can behave differently depending on who sends it. A {link("type.state", "State")} says who is calling and with which session. An {link("type.observation", "Observation")} records what happened when that State tried an
          Interaction, summed up as a {link("concept.disposition", "disposition")} such as <code>allowed</code> or <code>denied</code>.
        </p>
        <p>
          {link("concept.provenance", "Provenance")} says where each fact came from, and {link("concept.evidence", "evidence")} keeps the HTTP exchanges behind it.
        </p>
      </section>
      <section>
        <h2>Using a model</h2>
        <dl className="glossary-uses">
          {USES.map((u) => (
            <div key={u.title}>
              <dt>{u.title}</dt>
              <dd>{u.text}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h2>Object types</h2>
        <p className="muted">These icons mark each type throughout the explorer.</p>
        {TYPE_SECTIONS.map((s) => (
          <div key={s.title} className="glossary-types">
            <h3>
              {s.title} <span className="muted">{s.note}</span>
            </h3>
            <ul>
              {s.types.map((type) => (
                <li key={type}>
                  <TypeGlyph type={type} size={18} />
                  <div>
                    <a href={href(`type.${type}`)}>{TYPE_META[type].label}</a>
                    <p>{description(type)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </article>
  );
}
