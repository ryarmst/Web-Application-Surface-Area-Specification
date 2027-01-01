// propose_changes: turns a model's short description of a change into documents, checks
// them, and writes them as one changeset. The store decides what waits for a person.
import { Graph, OBJECT_TYPES, canonicalJson, expectedSchemaFor, lintGraph, nameOf, newId, objectTypeInfo, typeOfId, validateDocument, type Interaction, type LintFinding, type Observation, type ObjectType, type Provenance, type WasmsDocument } from "@wasms/core";
import { StoreError, type ApplyResult, type HeldFact } from "@wasms/store";
import type { LoadedApp, ModelSource } from "./source.js";
import { capped, count, label, oneLine } from "./text.js";
import { QueryError, resolve } from "./tools.js";

export interface ChangeRequest {
  action: "create" | "edit" | "delete";
  /** create: the type. */
  type?: string;
  /** create: a name of the caller's for the new object, `new:…`. edit, delete: the object. */
  id?: string;
  /** create observation: its Interaction. */
  in?: string;
  document?: Record<string, unknown>;
  set?: Array<{ path: string; value?: unknown }>;
  remove?: string[];
}

export const CREATABLE = OBJECT_TYPES.filter((t) => (t.exportPath && t.type !== "application") || t.type === "observation").map((t) => t.type);

type Obj = Record<string, unknown>;
const PLACEHOLDER = /^new:[\w.-]{1,60}$/;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The keys of a JSON Pointer. */
function keysOf(path: string): string[] {
  if (!path.startsWith("/")) throw new QueryError(`${JSON.stringify(path)} is not a JSON Pointer; it starts with /, such as /description or /representation/parameters/0.`);
  return path.slice(1).split("/").map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
}

const FIXED = new Set(["id", "$schema", "applicationRef"]);

/** The container a path ends in, and its last key. `make` creates missing objects on the way. */
function locate(root: Obj, path: string, make: boolean): { holder: Obj | unknown[]; key: string } {
  const keys = keysOf(path);
  // Assigning to this key sets an object's prototype instead of a member.
  if ((keys.length === 1 && FIXED.has(keys[0]!)) || keys.includes("__proto__")) throw new QueryError(`${path} cannot be changed.`);
  let at: unknown = root;
  for (const [n, key] of keys.slice(0, -1).entries()) {
    const here = `/${keys.slice(0, n + 1).join("/")}`;
    if (Array.isArray(at)) {
      if (!/^\d+$/.test(key) || Number(key) >= at.length) throw new QueryError(`${here} does not exist: the list has ${count(at.length, "item")}.`);
      at = at[Number(key)];
    } else if (isObj(at)) {
      if (!Object.hasOwn(at, key)) {
        if (!make) throw new QueryError(`${here} does not exist.`);
        at[key] = keys[n + 1] === "-" ? [] : {};
      }
      at = at[key];
    } else throw new QueryError(`${here} is inside a plain value.`);
  }
  if (!Array.isArray(at) && !isObj(at)) throw new QueryError(`${path} is inside a plain value.`);
  return { holder: at, key: keys.at(-1)! };
}

function setAt(root: Obj, path: string, value: unknown): void {
  const { holder, key } = locate(root, path, true);
  if (!Array.isArray(holder)) {
    holder[key] = value;
    return;
  }
  if (key === "-") holder.push(value);
  else if (/^\d+$/.test(key) && Number(key) < holder.length) holder[Number(key)] = value;
  else throw new QueryError(`${path} does not exist: the list has ${count(holder.length, "item")}. End the path with /- to add one.`);
}

/** Removes several paths, all of them given as the object is before any is removed. */
function removeAll(root: Obj, paths: string[]): void {
  const found = paths.map((path) => {
    const at = locate(root, path, false);
    if (Array.isArray(at.holder) ? !/^\d+$/.test(at.key) || Number(at.key) >= at.holder.length : !Object.hasOwn(at.holder, at.key)) throw new QueryError(`${path} does not exist.`);
    return at;
  });
  const items = new Map<unknown[], Set<number>>();
  for (const { holder, key } of found) {
    if (Array.isArray(holder)) items.set(holder, (items.get(holder) ?? new Set()).add(Number(key)));
    else delete holder[key];
  }
  // The last items of a list first, so that the others keep their place.
  for (const [list, at] of items) for (const n of [...at].sort((a, b) => b - a)) list.splice(n, 1);
}

/** Provenance for something a language model adds, unless it says otherwise. */
const modelProvenance = (given: unknown): Obj => ({ origin: "inferred", verified: false, confidence: 0.5, source: "llm", ...(isObj(given) ? given : {}) });

const holds = (own: Provenance | undefined, inherited: Provenance | undefined): Partial<Provenance> => {
  const { evidence: _e, corroboratedBy: _c, notes: _n, ...rest } = (own ?? inherited ?? {}) as Provenance;
  return rest;
};
/** As the review rule compares facts: the order of members does not count. */
const text = (v: unknown) => canonicalJson(v);

/**
 * Fills in what the write rules need: a new Observation gets provenance of its own, a changed
 * fact stops being verified, and an unchanged Observation keeps what it inherited although its
 * Interaction's provenance changed. A rule of intended access that the write adds to an existing
 * Interaction gets provenance of its own too, so that it does not pass for the Interaction's author's.
 */
export function settleProvenance(before: WasmsDocument | undefined, after: Obj): void {
  const observations = (doc: unknown) => ((doc as Partial<Interaction> | undefined)?.observations ?? []) as Observation[];
  const list = Array.isArray(after.observations) ? (after.observations as Obj[]).filter(isObj) : [];
  if (!before) {
    after.provenance = modelProvenance(after.provenance);
    for (const o of list) o.provenance = modelProvenance(o.provenance);
    return;
  }
  const without = (doc: object) => text({ ...doc, observations: undefined, provenance: undefined });
  const old = (before as { provenance?: Provenance }).provenance;
  const own = after.provenance as Provenance | undefined;
  if (own?.verified && text(own) === text(old) && without(before) !== without(after)) after.provenance = { ...own, verified: false };
  const now = after.provenance as Provenance | undefined;
  const prior = new Map(observations(before).map((o) => [o.id, o]));
  // A question can be put on a result that has no provenance of its own.
  for (const o of list) if (isObj(o.provenance) && Object.keys(o.provenance).join() === "review") o.provenance = { ...holds(undefined, now ?? old), ...o.provenance };
  for (const o of list) {
    const was = prior.get(String(o.id));
    if (!was) {
      o.provenance = modelProvenance(o.provenance);
      continue;
    }
    const inherited = holds(was.provenance, old);
    const changed = without(was) !== without(o);
    if (text(o.provenance) !== text(was.provenance)) continue;
    if (changed && inherited.verified) o.provenance = { ...(was.provenance ?? inherited), verified: false };
    else if (!was.provenance && text(inherited) !== text(holds(undefined, now))) o.provenance = inherited;
  }
  // A rule is known again by what it says. One that says something new and names no provenance is the model's.
  const says = (rule: unknown) => text({ ...(rule as Obj), provenance: undefined });
  const had = new Set(((before as Partial<Interaction>).intendedAccess ?? []).map(says));
  if (Array.isArray(after.intendedAccess)) for (const rule of (after.intendedAccess as Obj[]).filter(isObj)) if (rule.provenance === undefined && !had.has(says(rule))) rule.provenance = modelProvenance(undefined);
}

interface Draft {
  /** Documents to write, as they will be. */
  put: Map<string, WasmsDocument>;
  /** Documents to delete. */
  remove: Set<string>;
  /** What each change did, for the answer. */
  done: string[];
  /** The changes that touched each document. */
  by: Map<string, number[]>;
  minted: Map<string, string>;
}

function draft(graph: Graph, changes: ChangeRequest[]): Draft {
  const applicationId = graph.application?.id;
  const out: Draft = { put: new Map(), remove: new Set(), done: [], by: new Map(), minted: new Map() };
  const fail = (n: number, message: string) => new QueryError(`Change ${n + 1}: ${message} Nothing was written.`);

  // New ids first, so that changes can refer to each other in any order.
  changes.forEach((c, n) => {
    if (c.action !== "create") return;
    if (!c.type || !CREATABLE.includes(c.type as ObjectType)) throw fail(n, `create needs a type: ${CREATABLE.join(", ")}.`);
    if (!isObj(c.document)) throw fail(n, "create needs a document.");
    if (c.id === undefined) return;
    if (!PLACEHOLDER.test(c.id)) throw fail(n, `a new object's id is made by the server. Give one of your own such as new:orders to refer to it, or none.`);
    if (out.minted.has(c.id)) throw fail(n, `${c.id} is used twice.`);
    out.minted.set(c.id, newId(c.type as ObjectType));
  });
  const fill = (value: unknown, key = ""): unknown => {
    if (typeof value === "string") {
      const id = out.minted.get(value);
      if (id) return id;
      if (PLACEHOLDER.test(value) && /(Refs?|^id)$/.test(key)) throw new QueryError(`${value} is not created by this call.`);
      return value;
    }
    if (Array.isArray(value)) return value.map((v) => fill(v, key));
    if (!isObj(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, k)]));
  };
  const target = (ref: string | undefined, types?: readonly ObjectType[]) => {
    if (!ref) throw new QueryError("say which object with id.");
    const id = out.minted.get(ref.trim());
    if (id) {
      if (types && !types.includes(typeOfId(id)!)) throw new QueryError(`${ref} is a ${typeOfId(id)}; this needs a ${types.join(" or ")}.`);
      return id;
    }
    if (PLACEHOLDER.test(ref.trim())) throw new QueryError(`${ref} is not created by this call.`);
    return resolve(graph, ref, types);
  };
  /** The working copy of a document. */
  const working = (id: string, n: number): Obj => {
    if (out.remove.has(id)) throw new QueryError(`${id} is deleted by another change of this call.`);
    (out.by.get(id) ?? out.by.set(id, []).get(id)!).push(n + 1);
    const held = out.put.get(id);
    if (held) return held as unknown as Obj;
    const doc = structuredClone(graph.get(id));
    if (!doc) throw new QueryError(`${id} must be created by an earlier change of this call.`);
    out.put.set(id, doc as WasmsDocument);
    return doc as unknown as Obj;
  };
  const observationsOf = (doc: Obj): Obj[] => (Array.isArray(doc.observations) ? doc.observations : (doc.observations = [])) as Obj[];

  /** Gives Observations written without an id one of their own. */
  const mintObservations = (doc: Obj) => {
    if (!Array.isArray(doc.observations)) return;
    for (const o of doc.observations as unknown[]) if (isObj(o) && o.id === undefined) o.id = newId("observation");
  };

  // Creations first: an Observation can be added to an Interaction that a later change creates.
  const order = changes.map((c, n) => ({ c, n })).sort((a, b) => rank(a.c) - rank(b.c) || a.n - b.n);
  const lines: Array<{ n: number; text: string }> = [];
  for (const { c, n } of order) {
    try {
      if (c.action === "create") {
        const type = c.type as ObjectType;
        const id = (c.id && out.minted.get(c.id)) || newId(type);
        const given = fill(c.document) as Obj;
        if (given.id !== undefined && given.id !== id) throw new QueryError("a new object's id is made by the server; leave it out of document.");
        if (type === "observation") {
          if (!c.in) throw new QueryError("an observation needs in: the Interaction it belongs to.");
          const owner = target(c.in, ["interaction"]);
          observationsOf(working(owner, n)).push({ id, ...given });
          lines.push({ n, text: `add observation ${id} ${oneLine(String(given.name ?? ""), 80)}` });
        } else {
          const doc: Obj = { $schema: expectedSchemaFor(id), id, ...(objectTypeInfo(type).parentRef === "applicationRef" ? { applicationRef: applicationId } : {}), ...given };
          mintObservations(doc);
          out.put.set(id, doc as unknown as WasmsDocument);
          out.by.set(id, [n + 1]);
          lines.push({ n, text: `create ${type} ${id} ${oneLine(String(given.name ?? ""), 80)}` });
        }
      } else if (c.action === "edit") {
        if (!c.set?.length && !c.remove?.length) throw new QueryError("edit needs set or remove.");
        const id = target(c.id);
        const seen = graph.get(id) || out.put.has(id) ? undefined : graph.observation(id);
        const doc = working(seen ? seen.interaction.id : typeOfId(id) === "observation" ? ownerOfNew(out.put, id) : id, n);
        const at = typeOfId(id) === "observation" ? observationsOf(doc).find((o) => o.id === id) : doc;
        if (!at) throw new QueryError(`${id} is deleted by another change of this call.`);
        for (const s of c.set ?? []) {
          if (s.value === undefined) throw new QueryError(`set ${s.path} needs a value; use remove to delete it.`);
          setAt(at, s.path, fill(s.value, keysOf(s.path).filter((k) => !/^(\d+|-)$/.test(k)).at(-1)));
        }
        if (c.remove?.length) removeAll(at, c.remove);
        mintObservations(doc);
        lines.push({ n, text: `edit ${typeOfId(id)} ${id} ${oneLine(String(at.name ?? ""), 80)}: ${oneLine([...(c.set ?? []).map((s) => s.path), ...(c.remove ?? []).map((p) => `remove ${p}`)].join(", "), 300)}` });
      } else {
        const id = target(c.id);
        if (out.minted.has(c.id!.trim())) throw new QueryError(`${c.id} is created by this call.`);
        if (typeOfId(id) === "observation") {
          const doc = working(graph.observation(id)!.interaction.id, n);
          doc.observations = observationsOf(doc).filter((o) => o.id !== id);
        } else {
          if (id === applicationId) throw new QueryError("the Application cannot be deleted.");
          if (out.put.has(id)) throw new QueryError(`${label(graph, id)} is also changed by this call.`);
          out.remove.add(id);
        }
        lines.push({ n, text: `delete ${typeOfId(id)} ${label(graph, id)}` });
      }
    } catch (err) {
      if (err instanceof QueryError) throw fail(n, err.message);
      throw err;
    }
  }
  out.done = lines.sort((a, b) => a.n - b.n).map((l) => l.text);
  for (const [id, doc] of out.put) settleProvenance(graph.get(id) as WasmsDocument | undefined, doc as unknown as Obj);
  return out;
}

const rank = (c: ChangeRequest) => (c.action === "create" ? (c.type === "observation" ? 1 : 0) : 2);

function ownerOfNew(put: Map<string, WasmsDocument>, id: string): string {
  for (const [doc, d] of put) if ((d as Partial<Interaction>).observations?.some((o) => o.id === id)) return doc;
  throw new QueryError(`${id} is not in this model.`);
}

const lintKey = (f: LintFinding) => `${f.rule}|${f.id}|${f.message}`;

/** Results of `after` that `before` does not have, however often each occurs. */
export function introduced(before: LintFinding[], after: LintFinding[]): LintFinding[] {
  const had = new Map<string, number>();
  for (const f of before) had.set(lintKey(f), (had.get(lintKey(f)) ?? 0) + 1);
  return after.filter((f) => {
    const left = had.get(lintKey(f)) ?? 0;
    if (left) had.set(lintKey(f), left - 1);
    return !left;
  });
}

const REASONS: Record<HeldFact["reason"], string> = { verified: "is verified", manual: "was entered by a person", accepted: "was accepted by a person", edited: "was edited by a person, or changed with a person's agreement" };

export const heldLines = (graph: Graph, held: HeldFact[]) => held.slice(0, 30).map((h) => `- ${label(graph, h.id)} ${REASONS[h.reason]}`);

export async function proposeChanges(
  source: ModelSource,
  open: () => Promise<LoadedApp>,
  args: { message: string; changes: ChangeRequest[]; dryRun?: boolean; review?: boolean },
  actor?: string,
): Promise<string> {
  // The edits are applied to the current state each time, so a write by someone else in between costs a retry, not their work.
  for (let attempt = 1; ; attempt++) {
    const app = await open();
    if (!source.write || !(await source.writable?.(app.slug))) throw new QueryError(`${app.slug} is served read-only. Only applications in a store can be changed (wasms store import copies a folder into one).`);
    const { graph } = app;
    const plan = draft(graph, args.changes);

    const problems: string[] = [];
    for (const [id, doc] of plan.put) {
      for (const e of validateDocument(doc).errors) problems.push(`- change ${[...new Set(plan.by.get(id))].sort((a, b) => a - b).join(", ")}, ${oneLine(String((doc as { name?: string }).name ?? id), 80)} ${e.path}: ${oneLine(e.message, 300)}`);
    }
    if (problems.length) throw new QueryError(capped(`Nothing was written: the result does not match the schema. describe_type shows it.\n${problems.slice(0, 60).join("\n")}`, "Send fewer changes at once."));

    const evidence = new Set(await source.evidence(app.slug));
    const next = new Graph([...graph.documents.values()].filter((e) => !plan.remove.has(e.doc.id) && !plan.put.has(e.doc.id)).concat([...plan.put.values()].map((doc) => ({ doc }))));
    const fresh = introduced(lintGraph(graph, { level: "scan-ready", evidence, skipSchema: true }), lintGraph(next, { level: "scan-ready", evidence, skipSchema: true }));
    // A new object has its id only once it is written; until then it goes by its name.
    const exists = (id: string) => !!(graph.get(id) || graph.observation(id));
    const say = (f: LintFinding, written = false) => `- ${f.rule} ${!f.id ? app.slug : written || exists(f.id) ? label(next, f.id) : `new ${typeOfId(f.id)} ${oneLine(nameOf(next, f.id), 80)}`}${f.path ?? ""}: ${oneLine(f.message, 300)}${f.suggestion ? ` (${oneLine(f.suggestion)})` : ""}`;
    const errors = fresh.filter((f) => f.level === "error");
    if (errors.length) throw new QueryError(`Nothing was written: the change would break the model.\n${errors.slice(0, 40).map((f) => say(f)).join("\n")}${errors.length > 40 ? `\n… ${errors.length - 40} more` : ""}`);

    // Without a value the document is known to be absent.
    const expected = Object.fromEntries([...plan.put.keys(), ...plan.remove].map((id) => [id, (graph.get(id) as WasmsDocument | undefined) ?? null]));
    let result: ApplyResult;
    try {
      result = await source.write(
        app.slug,
        { put: [...plan.put.values()], delete: [...plan.remove] },
        { source: "llm", tool: "wasms mcp", message: args.message.trim(), ...(actor && { actor }) },
        { expected, ...(args.dryRun && { dryRun: true }), ...(args.review && { pending: true }) },
      );
    } catch (err) {
      if (!(err instanceof StoreError)) throw err;
      if (err.code === "conflict" && attempt < 4) continue;
      if (err.code === "review") {
        const { held, free } = err.details as { held: HeldFact[]; free: string[] };
        throw new QueryError(
          `Nothing was written: these need a person's agreement, and the other changes do not.\n${heldLines(graph, held).join("\n")}\nSend the other changes on their own (${free.slice(0, 10).map((id) => oneLine(nameOf(next, id), 60)).join(", ")}${free.length > 10 ? ", …" : ""}), then these. If they depend on each other, send everything with review: true.`,
        );
      }
      const details = Array.isArray(err.details) ? (err.details as Array<{ id: string; errors?: Array<{ path: string; message: string }> }>) : [];
      throw new QueryError(`Nothing was written: ${err.message}${details.flatMap((d) => (d.errors ?? []).map((e) => `\n- ${label(next, d.id)}${e.path}: ${e.message}`)).join("")}`);
    }

    const waits = args.dryRun ? !!(args.review || result.held?.length || source.reviewAll) : result.changeset?.status === "pending";
    const out: string[] = [];
    if (!args.dryRun && !result.changeset) return "Nothing to write: the model already says this.";
    if (args.dryRun) out.push(waits ? "Dry run: this would wait for review. Nothing was written." : "Dry run: this would be applied. Nothing was written.");
    else if (waits) out.push(`Waiting for review as ${result.changeset!.id}. The model does not have these changes until a person accepts them under Changes in the explorer.`);
    else out.push(`Applied as ${result.changeset!.id}. A person can revert it in the explorer.`);
    if (result.held?.length) out.push("It changes facts that need a person's agreement:", ...heldLines(graph, result.held));
    // The ids made in a dry run are thrown away, so they are not shown.
    out.push(...plan.done.map((d) => (args.dryRun ? `would ${d.replace(/^(create \w+|add observation) \S+/, "$1")}` : d)));
    if (!args.dryRun && plan.minted.size) out.push(`New ids: ${[...plan.minted].map(([name, id]) => `${name} = ${id}`).join(", ")}`);
    const touched = new Set([...plan.put.keys(), ...plan.remove]);
    const others = ((await source.waiting?.(app.slug)) ?? []).filter((w) => w.id !== result.changeset?.id && w.documents.some((id) => touched.has(id)));
    if (others.length) out.push(`Also waiting for review, for some of the same objects: ${others.map((w) => w.id).join(", ")}. If they change the same part, whichever is accepted second is reported as a conflict.`);
    // An Observation that only had its inherited provenance written out (settleProvenance) lacks no more than before.
    const spelledOut = (f: LintFinding) => {
      const at = /^\/observations\/(\d+)\/provenance$/.exec(f.path ?? "");
      const o = at && (plan.put.get(f.id!) as Partial<Interaction> | undefined)?.observations?.[Number(at[1])];
      const was = o && graph.observation(o.id)?.observation;
      return !!was && !was.provenance;
    };
    const notes = fresh.filter((f) => f.id && touched.has(f.id) && f.rule !== "WASMS-L103" && !spelledOut(f));
    if (notes.length) out.push("Still missing or worth checking:", ...notes.slice(0, 15).map((f) => say(f, !args.dryRun)), ...(notes.length > 15 ? [`… ${notes.length - 15} more; use check.`] : []));
    return capped(out.join("\n"), "");
  }
}

