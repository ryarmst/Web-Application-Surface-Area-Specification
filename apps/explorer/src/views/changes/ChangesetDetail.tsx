import type { Graph, Interaction, WasmsDocument } from "@wasms/core";
import { Check, ChevronDown, ChevronRight, Pencil, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChangeDetail, ChangesetInfo, Verdict } from "../../backends/types";
import { DispositionMark, Operation } from "../../components/badges";
import { Author, ChangesetButton, JsonDiff, when } from "../../components/changes";
import { Exchanges } from "../../components/ExchangeView";
import { ObjectLink, TypeGlyph, TypeIcon } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { useWritable } from "../../editors/fields";
import { nameOf, operationOf } from "../../model/describe";
import type { Doc } from "../../model/edit";
import { evidenceRefs } from "../../model/vocab";
import { appHref } from "../../routing";
import { isTyping, modalOpen } from "../../shell/Shell";
import { ExplorerScope, useExplorer, type LoadedApp } from "../../store/explorer";
import { brief, fieldLabel, fieldsOf, inputsOf, parametersOf } from "../review/model";
import { proposalStore, schemaErrorsOf, setDraft, useDraft } from "./draft";
import * as m from "./model";
import type { Draft, Fact, Group, Item, Line } from "./model";

const ObjectForm = lazy(() => import("../../editors/ObjectForm").then((f) => ({ default: f.ObjectForm })));

const SIGN = { new: "+", changed: "~", removed: "−" } as const;
const MANY = 200;

/** Something that j and k stop at and that a and r decide about: a group, a document or a fact in it. */
interface Unit {
  key: string;
  items: Item[];
  fact?: string;
}

interface Decide {
  draft: Draft;
  toggle(unit: Unit, verdict: Verdict): void;
  edit(item: Item, fact?: string): void;
  undo(item: Item): void;
}

export function ChangesetDetail({ slug, id, version, onGone }: { slug: string; id: string; version: number; onGone: () => void }) {
  const app = useExplorer((s) => s.app)!;
  const [detail, setDetail] = useState<{ changeset: ChangesetInfo; changes: ChangeDetail[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    app.backend.getChangeset!(slug, id).then(
      (d) => live && setDetail(d),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [app.backend, slug, id, version]);
  if (error) return <p className="v-error changeset-detail">{error}</p>;
  if (!detail) return <p className="muted changeset-detail">Loading {id}…</p>;
  return <Detail app={app} slug={slug} changeset={detail.changeset} changes={detail.changes} onGone={onGone} />;
}

function Detail({ app, slug, changeset: c, changes, onGone }: { app: LoadedApp; slug: string; changeset: ChangesetInfo; changes: ChangeDetail[]; onGone: () => void }) {
  const pending = c.status === "pending";
  const writable = useWritable() && pending;
  const saved = useDraft(c.id);
  const edits = pending ? saved.edits : m.NO_DRAFT.edits;
  const graph = useMemo(() => m.proposedGraph(app.graph, changes, edits), [app.graph, changes, edits]);
  const items = useMemo(() => m.itemsOf(graph, changes, edits), [graph, changes, edits]);
  const draft = useMemo(() => (pending ? m.prune(saved, items) : m.NO_DRAFT), [pending, saved, items]);
  const groups = useMemo(() => m.groupsOf(items), [items]);
  const totals = useMemo(() => m.tally(items), [items]);
  const missing = useMemo(() => m.missing(graph, draft, items), [graph, draft, items]);

  /** What was opened or closed by hand, by unit key. */
  const [open, setOpen] = useState<Record<string, boolean>>(() => (items.length <= 3 ? Object.fromEntries(items.map((i) => [i.id, true])) : {}));
  const [form, setForm] = useState<{ item: string; fact: string }>();
  const [at, setAt] = useState<string>();
  const [more, setMore] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const isOpen = (group: Group) => open[group.key] ?? !group.folded;
  const shownOf = (group: Group) => (more.has(group.key) ? group.items : group.items.slice(0, MANY));

  const units = groups.flatMap((g): Unit[] => {
    const head: Unit[] = g.folded ? [{ key: g.key, items: g.items }] : [];
    if (!isOpen(g)) return head;
    return [
      ...head,
      ...shownOf(g).flatMap((i): Unit[] => {
        const facts = m.factsOf(i).filter((f) => f !== i.id || i.kind === "changed");
        return [{ key: i.id, items: [i] }, ...(open[i.id] && facts.length > 1 ? facts.map((f) => ({ key: `${i.id} ${f}`, items: [i], fact: f })) : [])];
      }),
    ];
  });
  const found = units.findIndex((u) => u.key === at);
  const index = found < 0 ? 0 : found;
  const current = units[index];

  const save = (next: Draft) => setDraft(c.id, next);
  const decide: Decide = {
    draft,
    toggle(unit, verdict) {
      setAt(unit.key);
      save(unit.items.length === 1 ? m.mark(draft, unit.items[0]!, verdict, unit.fact) : m.markAll(draft, unit.items, verdict));
    },
    edit(item, fact = item.id) {
      setForm(form?.item === item.id && form.fact === fact ? undefined : { item: item.id, fact });
      setOpen({ ...open, [item.id]: true });
    },
    undo: (item) => save(m.undoEdit(draft, item.id)),
  };
  const toggleOpen = (key: string, now: boolean) => {
    setAt(key);
    setOpen({ ...open, [key]: !now });
  };
  const everything = [...groups.filter((g) => g.folded).map((g) => g.key), ...items.map((i) => i.id)];
  const allOpen = everything.every((key) => open[key]);

  // j and k move, a accepts, r rejects, o opens. `g r` still goes to Review.
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const went = useRef(-Infinity);
  const scroll = useRef(false);
  keys.current = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || modalOpen() || isTyping(event.target)) return;
    if (event.timeStamp - went.current <= 1000) {
      went.current = -Infinity;
      return;
    }
    if (event.key === "g") {
      went.current = event.timeStamp;
      return;
    }
    if (!current) return;
    const move = (by: number) => {
      const next = units[index + by];
      if (!next) return;
      setAt(next.key);
      scroll.current = true;
    };
    if (event.key === "j" || event.key === "k") move(event.key === "j" ? (found < 0 ? 0 : 1) : -1);
    else if (event.key === "o") toggleOpen(current.fact ? current.items[0]!.id : current.key, current.items.length > 1 || groups.some((g) => g.key === current.key) ? !!open[current.key] : !!open[current.items[0]!.id]);
    else if (writable && (event.key === "a" || event.key === "r")) {
      const verdict = event.key === "a" ? "accept" : "reject";
      const off = current.items.every((i) => m.verdictOf(draft, i, current.fact) === verdict);
      decide.toggle(current, verdict);
      if (!off) move(1);
    } else return;
    event.preventDefault();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!scroll.current) return;
    scroll.current = false;
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  });

  const conflicts = pending ? changes.filter((ch) => ch.conflict) : [];
  const marks = m.countMarks(draft, items);
  const decided = marks.accept + marks.reject;
  const broken = items.filter((i) => i.edited && m.verdictOf(draft, i) !== "reject" && schemaErrorsOf(i.after!).length);
  const invalid = broken.length ? `Your edit of ${nameOf(graph, broken[0]!.id)} does not match the schema yet` : undefined;
  // A decision about everything that nobody changed goes the short way.
  const whole = !decided && !Object.keys(draft.edits).length;
  const settled = (rest?: Verdict) => () => {
    setDraft(c.id, m.NO_DRAFT);
    setForm(undefined);
    // What was accepted stays on show, with the button to revert it.
    if (!marks.accept && (rest ? rest === "reject" || !marks.open : !marks.open)) onGone();
  };
  const button = (rest: Verdict) => (
    <ChangesetButton
      action={rest}
      id={c.id}
      label={`${rest === "accept" ? "Accept" : "Reject"} ${whole ? "all" : "the rest"}`}
      primary={rest === "accept"}
      danger={rest === "reject"}
      disabled={invalid}
      onDone={settled(rest)}
      {...(!whole && { decision: m.decisionOf(draft, items, rest) })}
    />
  );

  const row = (item: Item) => (
    <ItemRow
      key={item.id}
      app={app}
      graph={graph}
      item={item}
      open={!!open[item.id]}
      at={current && at ? current.key : undefined}
      decide={writable ? decide : undefined}
      onOpen={() => toggleOpen(item.id, !!open[item.id])}
      form={
        form?.item === item.id && (
          <EditForm key={form.fact} graph={graph} item={item} fact={form.fact} onEdit={(doc) => save(m.edit(draft, item, form.fact, doc))} onClose={() => setForm(undefined)} />
        )
      }
    />
  );

  return (
    <article className="changeset-detail" aria-label={`Changeset ${c.id}`}>
      <header>
        <h3>
          {c.message || "Changeset"} <span className={`tag status-${c.status}`}>{c.status}</span>
        </h3>
        <p className="changeset-meta">
          <span className="mono">{c.id}</span> · <span className="mono muted">{when(c.at)}</span> · <Author c={c} />
        </p>
        {c.revertOf && (
          <p className="muted">
            Reverts <a href={appHref(slug, "changes", [c.revertOf], { status: "all" })}>{c.revertOf}</a>.
          </p>
        )}
        {c.revertedBy && (
          <p className="muted">
            Reverted by <a href={appHref(slug, "changes", [c.revertedBy], { status: "all" })}>{c.revertedBy}</a>.
          </p>
        )}
        <dl className="changeset-tally" aria-label="Summary">
          {totals.map(({ kind, text }) => (
            <div key={kind}>
              <dt>{kind}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        {conflicts.length > 0 && (
          <p className="notice error">
            {conflicts.length === 1 ? "1 document has" : `${conflicts.length} documents have`} changed since this changeset was made; accepting it would overwrite {conflicts.length === 1 ? "that change" : "those changes"}.
          </p>
        )}
        {missing.length > 0 && (
          <div className="notice warn review-ask">
            <p>
              What you accepted refers to {missing.length === 1 ? "something new that is" : `${missing.length} new objects that are`} not accepted: {missing.slice(0, 5).map((i) => nameOf(graph, i.id)).join(", ")}
              {missing.length > 5 && ` and ${missing.length - 5} more`}.
            </p>
            <button className="btn small" onClick={() => save(missing.reduce((d, i) => (m.verdictOf(d, i) === "accept" ? d : m.mark(d, i, "accept")), draft))}>
              Accept {missing.length === 1 ? "it" : "them"} too
            </button>
          </div>
        )}
      </header>
      <div className="changeset-actions">
        {writable && decided > 0 && marks.open > 0 && <ChangesetButton action="accept" id={c.id} label={`Apply ${decided} ${decided === 1 ? "decision" : "decisions"}`} disabled={invalid} decision={m.decisionOf(draft, items)} onDone={settled()} />}
        {writable && (marks.open > 0 || !decided) && button("accept")}
        {writable && (marks.open > 0 || !decided) && button("reject")}
        {writable && decided > 0 && !marks.open && <ChangesetButton action="accept" id={c.id} label="Apply" primary disabled={invalid} decision={m.decisionOf(draft, items)} onDone={settled()} />}
        {writable && decided > 0 && (
          <span className="muted" role="status">
            {marks.accept} accepted, {marks.reject} rejected, {marks.open} undecided
          </span>
        )}
        {c.status === "applied" && <RevertButton id={c.id} />}
        <span className="spacer" />
        {items.length > 1 && (
          <button className="btn small" onClick={() => setOpen(Object.fromEntries(everything.map((key) => [key, !allOpen])))}>
            {allOpen ? "Close all" : "Open all"}
          </button>
        )}
      </div>
      <div className="change-groups" ref={list}>
        {groups.map((g) => (
          <section key={g.key} aria-label={g.title}>
            {g.folded ? (
              <div className={rowClass(writable ? groupVerdict(draft, g) : undefined, current?.key === g.key && !!at)} aria-current={(current?.key === g.key && !!at) || undefined}>
                <OpenButton name={g.title} open={isOpen(g)} onClick={() => toggleOpen(g.key, isOpen(g))} />
                {g.key !== "quiet" && <TypeGlyph type={g.items[0]!.type} />}
                <strong>
                  {g.items.length} {g.title}
                </strong>
                <span className="change-summary">{isOpen(g) ? "" : g.items.map((i) => nameOf(graph, i.id)).join(", ")}</span>
                {writable && <Toggles name={`${g.items.length} ${g.title}`} verdict={groupVerdict(draft, g)} onToggle={(v) => decide.toggle({ key: g.key, items: g.items }, v)} />}
              </div>
            ) : (
              groups.length > 1 && g.items.length > 1 && <h4>{g.title}</h4>
            )}
            {isOpen(g) && (
              <ul className="change-list" aria-label={g.title}>
                {shownOf(g).map(row)}
                {shownOf(g).length < g.items.length && (
                  <li>
                    <button className="link" onClick={() => setMore(new Set([...more, g.key]))}>
                      {g.items.length - MANY} more
                    </button>
                  </li>
                )}
              </ul>
            )}
          </section>
        ))}
      </div>
    </article>
  );
}

const RevertButton = ({ id }: { id: string }) => {
  const writable = useWritable();
  return writable ? <ChangesetButton action="revert" id={id} label="Revert" danger /> : null;
};

const groupVerdict = (draft: Draft, g: Group): Verdict | "part" | undefined => {
  const all = g.items.map((i) => m.verdictOf(draft, i));
  return all.every((v) => v === all[0]) ? all[0] : "part";
};

const rowClass = (verdict: Verdict | "part" | undefined, current: boolean) => `change-row${verdict ? ` is-${verdict}` : ""}${current ? " current" : ""}`;

function OpenButton({ name, open, onClick }: { name: string; open: boolean; onClick(): void }) {
  return (
    <button className="icon-btn tiny" aria-expanded={open} aria-label={`${open ? "Close" : "Open"} ${name}`} onClick={onClick}>
      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
    </button>
  );
}

function Toggles({ name, verdict, onToggle }: { name: string; verdict: Verdict | "part" | undefined; onToggle(v: Verdict): void }) {
  return (
    <span className="change-toggles">
      <button className="icon-btn accept" aria-label={`Accept ${name}`} title="Accept (a)" aria-pressed={verdict === "accept"} onClick={() => onToggle("accept")}>
        <Check size={14} />
      </button>
      <button className="icon-btn reject" aria-label={`Reject ${name}`} title="Reject (r)" aria-pressed={verdict === "reject"} onClick={() => onToggle("reject")}>
        <X size={14} />
      </button>
    </span>
  );
}

interface ItemProps {
  app: LoadedApp;
  graph: Graph;
  item: Item;
  open: boolean;
  at?: string;
  decide?: Decide;
  onOpen(): void;
  form: ReactNode;
}

function ItemRow({ app, graph, item, open, at, decide, onOpen, form }: ItemProps) {
  const name = nameOf(graph, item.id);
  const verdict = decide && m.verdictOf(decide.draft, item);
  const summary = m.summaryOf(graph, item);
  const doc = (item.after ?? item.before)!;
  const interaction = item.type === "interaction" ? (doc as Interaction) : undefined;
  // Imported Interactions are named for their operation, which is there already.
  const { verb, target } = interaction ? operationOf(interaction) : { verb: "", target: "" };
  const plain = !!target && name === `${verb} ${target}`;
  const conflict = item.change.conflict && (
    <span className="tag v-error" title={`Made against revision ${item.change.baseRevision}; the document is now at revision ${item.change.currentRevision}.`}>
      conflict
    </span>
  );
  return (
    <li data-doc={item.id}>
      <div className={rowClass(verdict, at === item.id)} aria-current={at === item.id || undefined}>
        <OpenButton name={name} open={open} onClick={onOpen} />
        <span className={`change-sign change-${item.kind}`} title={item.kind}>
          {SIGN[item.kind]}
        </span>
        {interaction ? <Operation interaction={interaction} /> : <TypeIcon id={item.id} />}
        {plain ? null : app.graph.has(item.id) ? <ObjectLink graph={app.graph} id={item.id} bare children={name} /> : <strong>{name}</strong>}
        <span className="change-summary" title={summary}>{summary}</span>
        {conflict}
        {item.edited && <span className="tag">edited</span>}
        {decide && <Toggles name={name} verdict={verdict} onToggle={(v) => decide.toggle({ key: item.id, items: [item] }, v)} />}
      </div>
      {open && <ItemBody app={app} graph={graph} item={item} at={at} decide={decide} form={form} />}
    </li>
  );
}

function ItemBody({ app, graph, item, at, decide, form }: Pick<ItemProps, "app" | "graph" | "item" | "at" | "decide" | "form">) {
  const [json, setJson] = useState(false);
  const doc = item.after;
  const interaction = item.type === "interaction" ? (doc as Interaction | null) : undefined;
  const name = nameOf(graph, item.id);
  // With Observations beside it, a change to the Interaction itself is decided about separately.
  const separate = decide && item.kind === "changed" && item.own?.proposed && m.factsOf(item).length > 1;
  const key = `${item.id} ${item.id}`;
  const review = doc?.provenance?.review;
  return (
    <div className="change-body">
      {item.kind === "new" && doc && (
        <>
          {review?.note && <p className="notice warn review-note">{review.note}</p>}
          {doc.description && <p>{doc.description}</p>}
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
              <div key={field}>
                <dt>{fieldLabel(field)}</dt>
                <dd>
                  <span className="review-value">{brief(graph, value)}</span>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {item.own && item.own.lines.length > 0 && (
        <div className={separate ? rowClass(m.verdictOf(decide.draft, item, item.id), at === key) : undefined} aria-current={(separate && at === key) || undefined}>
          <Lines lines={item.own.lines} />
          {separate && <Toggles name={`the change to ${name} itself`} verdict={m.verdictOf(decide.draft, item, item.id)} onToggle={(v) => decide.toggle({ key, items: [item], fact: item.id }, v)} />}
        </div>
      )}
      {item.results.length > 0 && (
        <ul className="change-results" aria-label={`Results of ${name}`}>
          {item.results.map((r) => (
            <ResultRow key={r.id} app={app} graph={graph} item={item} fact={r} current={at === `${item.id} ${r.id}`} decide={decide} />
          ))}
        </ul>
      )}
      {form}
      {json && <JsonDiff before={item.before} after={item.after} />}
      <div className="change-more">
        {decide && doc && !form && (
          <button className="btn small" onClick={() => decide.edit(item)}>
            Edit
          </button>
        )}
        {decide && item.edited && (
          <button className="btn small" onClick={() => decide.undo(item)}>
            Undo your edit
          </button>
        )}
        <button className="btn small" aria-expanded={json} onClick={() => setJson(!json)}>
          JSON
        </button>
        {item.change.path && <span className="mono muted">{item.change.path}</span>}
      </div>
    </div>
  );
}

/** One Observation: who sent the request, and what the answer is said to mean. */
function ResultRow({ app, graph, item, fact, current, decide }: { app: LoadedApp; graph: Graph; item: Item; fact: Fact; current: boolean; decide?: Decide }) {
  const [shown, setShown] = useState(false);
  const o = m.resultIn(item, fact.id)!;
  const inputs = inputsOf(graph, o);
  const hashes = evidenceRefs(o as unknown as Doc);
  const state = nameOf(graph, o.stateRef);
  const name = `${state} ${o.disposition ?? ""}`.trim();
  const verdict = decide && m.verdictOf(decide.draft, item, fact.id);
  const review = o.provenance?.review;
  return (
    <li>
      <div className={rowClass(verdict, current)} aria-current={current || undefined}>
        <span className={`change-sign change-${fact.kind}`} title={fact.kind}>
          {SIGN[fact.kind]}
        </span>
        <span>{state}</span>
        <DispositionMark value={o.disposition} />
        <span className="mono num">{o.response?.status}</span>
        <span className="change-summary">
          {!o.name?.startsWith(state) && o.name} {inputs && <span className="mono">{inputs}</span>}
        </span>
        {hashes.length > 0 && (
          <button className="btn small" aria-expanded={shown} aria-label={`Traffic of ${name}`} onClick={() => setShown(!shown)}>
            {hashes.length === 1 ? "Exchange" : `${hashes.length} exchanges`}
          </button>
        )}
        {decide && fact.kind !== "removed" && (
          <button className="icon-btn" aria-label={`Edit ${name}`} title="Edit this result" onClick={() => decide.edit(item, fact.id)}>
            <Pencil size={12} />
          </button>
        )}
        {decide && fact.proposed && <Toggles name={name} verdict={verdict} onToggle={(v) => decide.toggle({ key: `${item.id} ${fact.id}`, items: [item], fact: fact.id }, v)} />}
      </div>
      {review?.note && <p className="notice warn review-note">{review.note}</p>}
      {fact.lines.length > 0 && <Lines lines={fact.lines} />}
      {shown && <Exchanges app={app} hashes={hashes} />}
    </li>
  );
}

/** What differs. Bookkeeping takes one line, until it is asked for. */
function Lines({ lines }: { lines: Line[] }) {
  const [all, setAll] = useState(false);
  const quiet = lines.filter((l) => l.quiet);
  const shown = all ? lines : lines.filter((l) => !l.quiet);
  return (
    <ul className="change-lines">
      {shown.map((l, n) => (
        <li key={n}>
          <span className="muted">{l.label}</span> {l.was !== undefined && <del>{l.was}</del>} {l.now !== undefined && <ins>{l.now}</ins>}
        </li>
      ))}
      {quiet.length > 0 && !all && (
        <li>
          <button className="link muted" onClick={() => setAll(true)}>
            {[...new Set(quiet.map((l) => l.label))].join(", ")}
          </button>
        </li>
      )}
    </ul>
  );
}

function EditForm({ graph, item, fact, onEdit, onClose }: { graph: Graph; item: Item; fact: string; onEdit(doc: WasmsDocument): void; onClose(): void }) {
  const latest = useRef(onEdit);
  latest.current = onEdit;
  // The form keeps its own state while it is open. What is typed comes back through onEdit.
  const [store] = useState(() => proposalStore(graph, item.id, (doc) => latest.current(doc)));
  return (
    <div className="review-form">
      <div className="change-more">
        <strong>{fact === item.id ? `Edit this ${TYPE_META[item.type].label}` : `Edit ${nameOf(graph, fact)}`}</strong>
        <span className="muted">Your changes are recorded as yours, on top of what was proposed.</span>
        <span className="spacer" />
        <button className="btn small" onClick={onClose}>
          Close the form
        </button>
      </div>
      <ExplorerScope value={store}>
        <Suspense fallback={<p className="muted">Loading the form…</p>}>
          <ObjectForm id={fact} />
        </Suspense>
      </ExplorerScope>
    </div>
  );
}
