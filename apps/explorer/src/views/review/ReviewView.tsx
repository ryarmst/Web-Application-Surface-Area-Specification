import { type Graph, type Interaction, type ObjectType, type Observation, type Provenance } from "@wasms/core";
import type { MappingProblem } from "@wasms/materialize";
import { MessageSquare } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { DispositionMark, Method } from "../../components/badges";
import { ExchangeView } from "../../components/ExchangeView";
import { EmptyState, ObjectLink, TypeIcon } from "../../components/objects";
import { ShowMore, useRowLimit } from "../../components/ShowMore";
import "../../design/review.css";
import { TYPE_META, TYPE_ORDER } from "../../design/objectTypes";
import { editWith, useWritable } from "../../editors/fields";
import { nameOf, operationOf } from "../../model/describe";
import { evidenceRefs } from "../../model/vocab";
import type { Doc } from "../../model/edit";
import { appHref, navigate } from "../../routing";
import { isTyping, modalOpen } from "../../shell/Shell";
import { useExplorer, type LoadedApp } from "../../store/explorer";
import { accept, brief, canAccept, cardsOf, comment, FILTERS, fieldLabel, fieldsOf, inputsOf, parametersOf, seenIn, shows, withdraw, type Card, type Filter } from "./model";
import { useMapping } from "./useMapping";

const ObjectForm = lazy(() => import("../../editors/ObjectForm").then((m) => ({ default: m.ObjectForm })));

const FILTER_LABEL: Record<Filter, string> = { open: "Needs a person", all: "All unreviewed", rework: "Sent back", accepted: "Accepted" };
const NOTHING: Record<Filter, string> = { open: "Nothing needs a person.", all: "Everything was reviewed.", rework: "No comment waits for an agent.", accepted: "Nothing was accepted yet." };

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The review board (notes/l3-design.md): facts in the model that no person has looked at, one
 * card per document, with the traffic each came from. Changes, beside it, lists what is not in
 * the model yet. Nothing waits for this board; an unreviewed fact is used like any other.
 */
export default function ReviewView({ slug, card, show, type, sel }: { slug: string; card?: string; show?: string; type?: string; sel?: string }) {
  const app = useExplorer((s) => s.app);
  if (!app) return null;
  return <Board app={app} slug={slug} at={card} filter={FILTERS.find((f) => f === show) ?? "open"} type={TYPE_ORDER.find((t) => t === type)} sel={sel} />;
}

function Board({ app, slug, at, filter, type, sel }: { app: LoadedApp; slug: string; at?: string; filter: Filter; type?: ObjectType; sel?: string }) {
  const { graph } = app;
  const writable = useWritable();
  const mapping = useMapping(app);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** The card with its form open. It keeps its place while its fields change. */
  const [editing, setEditing] = useState<{ id: string; rank: number }>();
  const [writing, setWriting] = useState<{ card: string; fact: string }>();
  /** Exchanges on show, by card and place. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const place = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  const problems = mapping.report?.problems;
  const cards = useMemo(() => cardsOf(graph, problems), [graph, problems]);
  const matching = cards.filter((c) => shows(filter, c) || c.id === editing?.id);
  const types = TYPE_ORDER.filter((t) => t === type || matching.some((c) => c.type === t));
  const shown = matching.filter((c) => !type || c.type === type);
  const moved = editing && shown.find((c) => c.id === editing.id);
  if (moved) {
    shown.splice(shown.indexOf(moved), 1);
    const before = shown.findIndex((c) => c.rank > editing.rank || (c.rank === editing.rank && cards.indexOf(c) > cards.indexOf(moved)));
    shown.splice(before < 0 ? shown.length : before, 0, moved);
  }
  const [limit, setLimit] = useRowLimit(`${filter}|${type}`);
  const visible = shown.slice(0, limit);
  const found = visible.findIndex((c) => c.id === at);
  // A card that was dealt with is gone, and the one after it takes its place.
  const index = found >= 0 ? found : Math.min(place.current, visible.length - 1);
  const current = visible[index];
  const was = useRef<string>(undefined);
  useEffect(() => {
    place.current = Math.max(0, index);
    // The address and the Inspector follow. A card that was never here may still come, once the traffic is compared.
    if (found < 0 && at && was.current === at && current) go({ card: current.id, sel: sel === at ? current.id : sel });
    if (found >= 0) was.current = at;
  });
  const pickable = writable && (filter === "open" || filter === "all");
  const ticked = visible.filter((c) => picked.has(c.id));

  const go = (next: { card?: string; filter?: Filter; type?: string; sel?: string }) =>
    navigate(appHref(slug, "review", next.card ? [next.card] : [], { show: next.filter ?? filter, type: next.type ?? type, sel: next.sel ?? sel }), { replace: true });
  const choose = (id: string) => {
    place.current = visible.findIndex((c) => c.id === id);
    if (id !== at) go({ card: id, sel: id });
  };
  const reset = (next: Parameters<typeof go>[0]) => {
    place.current = 0;
    setPicked(new Set());
    setEditing(undefined);
    setWriting(undefined);
    go(next);
  };
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  const actions = {
    accept(ids: string[]) {
      editWith(ids.length === 1 ? `Accept ${nameOf(graph, ids[0]!)}` : `Accept ${plural(ids.length, "object")}`, (set) => ids.forEach((id) => accept(set, id)));
      setPicked(new Set([...picked].filter((id) => !ids.includes(id))));
      if (editing && ids.includes(editing.id)) setEditing(undefined);
      if (writing && ids.includes(writing.card)) setWriting(undefined);
    },
    send(fact: string, note: string) {
      editWith(`Comment on ${nameOf(graph, fact)}`, (set) => comment(set, fact, note));
      setWriting(undefined);
    },
    withdraw: (id: string, state: "rework" | "accepted") => editWith(state === "rework" ? `Withdraw the comment on ${nameOf(graph, id)}` : `Withdraw the acceptance of ${nameOf(graph, id)}`, (set) => withdraw(set, id, state)),
    edit: (c: Card) => setEditing(editing?.id === c.id ? undefined : { id: c.id, rank: c.rank }),
    write: (c: Card, fact?: string) => setWriting(fact ? { card: c.id, fact } : undefined),
    pick: (id: string) => setPicked(toggle(picked, id)),
    open: (key: string) => setOpened(toggle(opened, key)),
  };

  // j and k move, a accepts, c comments, x ticks. `g a` still goes to the Applications.
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const went = useRef(-Infinity);
  keys.current = (event) => {
    const box = event.target instanceof HTMLInputElement && event.target.type === "checkbox";
    if (event.metaKey || event.ctrlKey || event.altKey || modalOpen() || (isTyping(event.target) && !box)) return;
    if (event.timeStamp - went.current <= 1000) {
      went.current = -Infinity;
      return;
    }
    if (event.key === "g") {
      went.current = event.timeStamp;
      return;
    }
    if (event.key === "j" || event.key === "k") {
      const next = visible[index + (event.key === "j" ? 1 : -1)];
      if (next) choose(next.id);
      [...(list.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].find((el) => el.dataset.card === next?.id)?.scrollIntoView?.({ block: "nearest" });
    } else if (!writable || !current) return;
    else if (event.key === "a" && canAccept(current)) actions.accept([current.id]);
    else if (event.key === "c") actions.write(current, current.questions[0]?.id ?? current.id);
    else if (event.key === "x" && pickable) actions.pick(current.id);
    else return;
    event.preventDefault();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const loose = filter === "open" && !type ? (problems?.filter((p) => !p.interaction) ?? []) : [];
  const split = visible.findIndex((c) => c.rank > 0);
  const asked = split < 0 ? visible : visible.slice(0, split);
  const rest = split < 0 ? [] : visible.slice(split);
  const draw = (c: Card) => (
    <ReviewCard
      key={c.id}
      app={app}
      card={c}
      current={c.id === current?.id}
      writable={writable}
      picked={pickable ? picked.has(c.id) : undefined}
      editing={editing?.id === c.id}
      writing={writing?.card === c.id ? writing.fact : undefined}
      opened={opened}
      actions={actions}
      onChoose={() => choose(c.id)}
    />
  );

  return (
    <section className="view review-view" aria-label="Review">
      <header className="view-header">
        <div className="segmented" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f} className={f === filter ? "on" : ""} aria-pressed={f === filter} onClick={() => reset({ filter: f, type: "" })}>
              {FILTER_LABEL[f]} <span className="num muted">{cards.filter((c) => shows(f, c)).length}</span>
            </button>
          ))}
        </div>
        <select aria-label="Type" value={type ?? ""} onChange={(e) => reset({ type: e.target.value })}>
          <option value="">All types</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {TYPE_META[t].plural}
            </option>
          ))}
        </select>
        {pickable && visible.length > 0 && (
          <span className="toolbar-group">
            <label className="check">
              <input type="checkbox" aria-label="Select every card" checked={ticked.length === visible.length} onChange={() => setPicked(ticked.length === visible.length ? new Set() : new Set(visible.map((c) => c.id)))} />
            </label>
            <button className="btn small" disabled={!ticked.length} onClick={() => actions.accept(ticked.map((c) => c.id))}>
              Accept {ticked.length || ""} selected
            </button>
          </span>
        )}
        <span className="spacer" />
        {mapping.status === "waiting" && app.evidence.length > 0 && (
          <button className="btn small" onClick={mapping.run}>
            Compare with {app.evidence.length} exchanges
          </button>
        )}
        {mapping.status === "running" && <span className="muted">Comparing with the traffic…</span>}
        {mapping.status === "failed" && <span className="v-error">The traffic could not be compared: {mapping.message}</span>}
        {mapping.status === "done" && mapping.report!.exchanges > 0 && (
          <span className="muted" title="Captured exchanges that belong to one Interaction, are modelled in full and can be rebuilt from the model">
            {mapping.report!.passed} of {mapping.report!.exchanges} exchanges match the model
          </span>
        )}
      </header>
      {/* Keyed, so that another filter starts at the top. */}
      <div key={`${filter} ${type}`} className="review-list" ref={list}>
        {asked.map(draw)}
        {loose.length > 0 && <Traffic app={app} problems={loose} opened={opened} onOpen={actions.open} />}
        {rest.map(draw)}
        {!visible.length && !loose.length && mapping.status !== "running" && (
          <EmptyState
            action={
              filter === "open" && cards.some((c) => shows("all", c)) ? (
                <button className="btn" onClick={() => reset({ filter: "all", type: "" })}>
                  Show all unreviewed
                </button>
              ) : undefined
            }
          >
            {NOTHING[filter]}
          </EmptyState>
        )}
        <ShowMore shown={visible.length} total={shown.length} noun="cards" onShow={setLimit} />
      </div>
    </section>
  );
}

interface Actions {
  accept(ids: string[]): void;
  send(fact: string, note: string): void;
  withdraw(id: string, state: "rework" | "accepted"): void;
  edit(card: Card): void;
  write(card: Card, fact?: string): void;
  pick(id: string): void;
  open(key: string): void;
}

interface CardProps {
  app: LoadedApp;
  card: Card;
  current: boolean;
  writable: boolean;
  /** Absent where cards cannot be ticked. */
  picked?: boolean;
  editing: boolean;
  /** The fact being commented on. */
  writing?: string;
  opened: ReadonlySet<string>;
  actions: Actions;
  onChoose(): void;
}

function ReviewCard({ app, card, current, writable, picked, editing, writing, opened, actions, onChoose }: CardProps) {
  const { graph } = app;
  const doc = graph.get(card.id)!;
  const name = nameOf(graph, card.id);
  const interaction = card.type === "interaction" ? (doc as Interaction) : undefined;
  const key = current && <kbd aria-hidden="true">a</kbd>;
  // A link inside the card selects what it names; anything else on the card selects the card.
  const onClick = (event: MouseEvent) => !event.defaultPrevented && onChoose();
  const about = (id: string) => (id === card.id ? null : <strong>{nameOf(graph, id)}: </strong>);
  return (
    <article className={`review-card${current ? " current" : ""}`} aria-label={name} aria-current={current || undefined} data-card={card.id} onClick={onClick}>
      <header>
        {picked !== undefined && <input type="checkbox" aria-label={`Select ${name}`} checked={picked} onChange={() => actions.pick(card.id)} />}
        {interaction ? <Operation interaction={interaction} /> : <TypeIcon id={card.id} />}
        <h2>
          <ObjectLink graph={graph} id={card.id} bare />
        </h2>
        <span className="muted">{TYPE_META[card.type].label}</span>
        <span className="spacer" />
        <Source provenance={doc.provenance} unsure={card.rank === 3 ? card.confidence : undefined} />
      </header>
      {card.questions.map((q) => (
        <div key={q.id} className="notice warn review-ask">
          <p>
            {about(q.id)}
            {q.text}
          </p>
          {writable && (
            <button className="btn small" onClick={() => actions.write(card, q.id)}>
              Answer
            </button>
          )}
        </div>
      ))}
      {card.comments.map((c) => (
        <div key={c.id} className="notice review-ask">
          <p>
            {about(c.id)}
            {c.text}
          </p>
        </div>
      ))}
      {card.problems.map((p, n) => (
        <Problem key={n} app={app} problem={p} place={`${card.id} ${n}`} opened={opened} onOpen={actions.open} />
      ))}
      {doc.description && <p className="review-description">{doc.description}</p>}
      <dl className="review-fields">
        {interaction && parametersOf(interaction).length > 0 && (
          <div className="wide">
            <dt>Takes</dt>
            <dd>
              {parametersOf(interaction).map((p, n) => (
                <span key={n}>
                  <span className="mono">{p.name}</span> {p.where && <span className="muted">{p.where}</span>}
                </span>
              ))}
            </dd>
          </div>
        )}
        {fieldsOf(doc).map(([field, value]) => (
          <FieldRow key={field} graph={graph} name={field} value={value} />
        ))}
      </dl>
      {interaction ? <Results app={app} card={card} interaction={interaction} writable={writable} opened={opened} actions={actions} /> : <SeenIn app={app} id={card.id} opened={opened} onOpen={actions.open} />}
      {editing && (
        <div className="review-form">
          <Suspense fallback={<p className="muted">Loading the form…</p>}>
            <ObjectForm id={card.id} />
          </Suspense>
        </div>
      )}
      {writing && <CommentBox key={writing} fact={writing === card.id ? undefined : nameOf(graph, writing)} answers={card.questions.some((q) => q.id === writing)} onSend={(note) => actions.send(writing, note)} onCancel={() => actions.write(card)} />}
      {writable && !writing && (
        <footer>
          {canAccept(card) && (
            <button className="btn small primary" onClick={() => actions.accept([card.id])}>
              Accept {key}
            </button>
          )}
          <button className="btn small" aria-expanded={editing} onClick={() => actions.edit(card)}>
            {editing ? "Close the form" : "Edit"}
          </button>
          <button className="btn small" onClick={() => actions.write(card, card.id)}>
            Comment {current && <kbd aria-hidden="true">c</kbd>}
          </button>
          {card.comments.length > 0 && (
            <button className="btn small" onClick={() => actions.withdraw(card.id, "rework")}>
              Withdraw {card.comments.length === 1 ? "the comment" : "the comments"}
            </button>
          )}
          {!card.unreviewed && card.accepted && (
            <button className="btn small" onClick={() => actions.withdraw(card.id, "accepted")}>
              Withdraw acceptance
            </button>
          )}
        </footer>
      )}
    </article>
  );
}

function Operation({ interaction }: { interaction: Interaction }) {
  const { verb, target } = operationOf(interaction);
  return (
    <span className="review-operation">
      <Method verb={verb} /> {target !== interaction.name && <span className="mono">{target}</span>}
    </span>
  );
}

/** Who recorded it. Confidence is shown where it is why the card is here. */
function Source({ provenance: p, unsure }: { provenance?: Provenance; unsure?: number }) {
  if (!p) return null;
  return (
    <span className="muted" title={`confidence ${p.confidence}`}>
      {p.origin}
      {p.source && ` by ${p.source}`}
      {p.verified && " · verified"}
      {unsure !== undefined && (
        <span className="v-mapped">
          {" "}
          · confidence <span className="mono">{unsure}</span>
        </span>
      )}
    </span>
  );
}

function FieldRow({ graph, name, value }: { graph: Graph; name: string; value: unknown }) {
  const ids = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string" && graph.has(v));
  const links = ids.length > 0 && ids.length === (Array.isArray(value) ? value.length : 1);
  const text = links ? "" : brief(graph, value);
  return (
    <div>
      <dt>{fieldLabel(name)}</dt>
      <dd>{links ? ids.map((id) => <ObjectLink key={id} graph={graph} id={id} />) : <span className="review-value">{text}</span>}</dd>
    </div>
  );
}

/** What each State got: who sent the request and what the answer was taken to mean, which no check can judge. */
function Results({ app, card, interaction, writable, opened, actions }: Pick<CardProps, "app" | "card" | "writable" | "opened" | "actions"> & { interaction: Interaction }) {
  const { graph } = app;
  const observations = interaction.observations ?? [];
  if (!observations.length) return <p className="muted">No results are recorded.</p>;
  return (
    <ul className="review-results" aria-label="Results">
      {observations.map((o: Observation) => {
        const hashes = evidenceRefs(o as unknown as Doc);
        const open = opened.has(o.id);
        const inputs = inputsOf(graph, o);
        return (
          <li key={o.id}>
            <div className="review-result">
              <ObjectLink graph={graph} id={o.stateRef} />
              <DispositionMark value={o.disposition} />
              <span className="mono num">{o.response?.status}</span>
              <span className="review-what">
                <ObjectLink graph={graph} id={o.id} bare />
                {inputs && (
                  <span className="muted mono" title={inputs}>
                    {inputs}
                  </span>
                )}
              </span>
              {hashes.length > 0 ? (
                <button className="btn small" aria-expanded={open} aria-label={`Traffic of ${nameOf(graph, o.id)}`} onClick={() => actions.open(o.id)}>
                  {hashes.length === 1 ? "Exchange" : plural(hashes.length, "exchange")}
                </button>
              ) : (
                <span className="muted">no exchange</span>
              )}
              {writable && (
                <button className="icon-btn" aria-label={`Comment on ${nameOf(graph, o.id)}`} title="Comment on this result" onClick={() => actions.write(card, o.id)}>
                  <MessageSquare size={13} />
                </button>
              )}
            </div>
            {open && <Exchanges app={app} hashes={hashes} />}
          </li>
        );
      })}
    </ul>
  );
}

/** Several exchanges of one fact: the first, and the others on request. */
function Exchanges({ app, hashes }: { app: LoadedApp; hashes: string[] }) {
  const [at, setAt] = useState(0);
  return (
    <div className="review-exchange">
      {hashes.length > 1 && (
        <div className="segmented" role="group" aria-label="Exchange">
          {hashes.map((h, n) => (
            <button key={h} className={n === at ? "on" : ""} aria-pressed={n === at} title={h} onClick={() => setAt(n)}>
              {n + 1}
            </button>
          ))}
        </div>
      )}
      <ExchangeView app={app} hash={hashes[at] ?? hashes[0]!} />
    </div>
  );
}

/** An Observation is named for its State and result, so its Interaction says where that was. */
function whereOf(graph: Graph, id: string): string {
  const found = graph.observation(id);
  return found ? `${nameOf(graph, found.interaction.id)} · ${nameOf(graph, id)}` : nameOf(graph, id);
}

/** The traffic behind an object that has no results of its own. */
function SeenIn({ app, id, opened, onOpen }: { app: LoadedApp; id: string; opened: ReadonlySet<string>; onOpen(key: string): void }) {
  const { graph } = app;
  const seen = useMemo(() => seenIn(graph, id), [graph, id]);
  const [all, setAll] = useState(false);
  if (!seen.length) return null;
  return (
    <ul className="review-results" aria-label="Seen in">
      {(all ? seen : seen.slice(0, 4)).map(({ hash, via }) => {
        const key = `${id} ${hash}`;
        return (
          <li key={hash}>
            <div className="review-result">
              <span className="review-what">{via ? <ObjectLink graph={graph} id={via}>{whereOf(graph, via)}</ObjectLink> : <span className="mono muted">{hash.slice(7, 19)}…</span>}</span>
              <button className="btn small" aria-expanded={opened.has(key)} onClick={() => onOpen(key)}>
                Exchange
              </button>
            </div>
            {opened.has(key) && <Exchanges app={app} hashes={[hash]} />}
          </li>
        );
      })}
      {!all && seen.length > 4 && (
        <li>
          <button className="link" onClick={() => setAll(true)}>
            {seen.length - 4} more
          </button>
        </li>
      )}
    </ul>
  );
}

function Problem({ app, problem, place, opened, onOpen }: { app: LoadedApp; problem: MappingProblem; place: string; opened: ReadonlySet<string>; onOpen(key: string): void }) {
  const key = `${place} traffic`;
  return (
    <div className="review-problem">
      <div className="review-result">
        <span className={`badge v-${problem.level === "error" ? "error" : "mapped"}`} title={problem.rule}>
          {problem.level}
        </span>
        <span className="review-what">{problem.message}</span>
        <button className="btn small" aria-expanded={opened.has(key)} onClick={() => onOpen(key)}>
          {problem.exchanges.length === 1 ? "Exchange" : plural(problem.exchanges.length, "exchange")}
        </button>
      </div>
      {opened.has(key) && <Exchanges app={app} hashes={problem.exchanges} />}
    </div>
  );
}

/** Traffic that belongs to no single object, such as requests that no protocol fits. There is nothing to accept yet. */
function Traffic({ app, problems, opened, onOpen }: { app: LoadedApp; problems: MappingProblem[]; opened: ReadonlySet<string>; onOpen(key: string): void }) {
  return (
    <article className="review-card" aria-label="Traffic the model does not explain">
      <header>
        <h2>Traffic the model does not explain</h2>
      </header>
      {problems.map((p, n) => (
        <Problem key={n} app={app} problem={p} place={`traffic ${n}`} opened={opened} onOpen={onOpen} />
      ))}
    </article>
  );
}

function CommentBox({ fact, answers, onSend, onCancel }: { fact?: string; answers: boolean; onSend(note: string): void; onCancel(): void }) {
  const [text, setText] = useState("");
  const label = `${answers ? "Your answer" : "What should change"}${fact ? ` (${fact})` : ""}`;
  const send = () => text.trim() && onSend(text.trim());
  return (
    <form
      className="review-comment"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label>
        {label}
        <textarea
          autoFocus
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel();
            else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      </label>
      <div className="toolbar-group">
        <button className="btn small primary" type="submit" disabled={!text.trim()}>
          Send back
        </button>
        <button className="btn small" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
