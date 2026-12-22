// Provenance write rules (notes/m5-plan.md, "S5 as built"; ADR 0011). The store
// applies them to every document a changeset writes, by the changeset's source:
//
// | source              | may mark a fact verified                                  |
// | ------------------- | --------------------------------------------------------- |
// | manual, explorer    | yes: a person decides                                     |
// | cli                 | yes: a person runs the command (wasms verify, folders)    |
// | import              | yes, as the file records it: a folder import carries a    |
// |                     | model as authored. The traffic and OpenAPI importers      |
// |                     | themselves always write verified: false.                  |
// | scan                | only facts that already exist (a replay confirms them),   |
// |                     | never facts it creates in the same write                  |
// | llm                 | never: every fact it creates or changes is unverified     |
//
// A fact is a document or an object with a WASMS id inside one (an Observation). Its
// verified flag is its own provenance's, or else the one it inherits. Ids in free-form
// values and in links to other systems (externalTests) belong to the fact that holds them.
import { canonicalJson, isId, type Provenance, type WasmsDocument } from "@wasms/core";
import type { ChangeSource } from "./types.js";

export interface RuleViolation {
  /** The fact: the document or the Observation inside it. */
  id: string;
  /** JSON Pointer of the fact in the document. */
  path: string;
  message: string;
}

interface Fact {
  path: string;
  /** Own or inherited. */
  verified: boolean;
  /** The fact's content without the facts nested in it. */
  content: string;
}

/** Members that hold free-form values: an id inside one is data, not a fact's. */
const FREE_FORM = new Set(["provenance", "extensions", "examples", "literal"]);

/** Facts in a document by id: the document itself and every object with a WASMS id inside it. */
function factsOf(doc: WasmsDocument): Map<string, Fact> {
  const out = new Map<string, Fact>();
  const visit = (value: unknown, path: string, inherited: boolean, isFact: boolean) => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => visit(v, `${path}/${i}`, inherited, false));
      return;
    }
    if (!value || typeof value !== "object") return;
    const obj = value as Record<string, unknown>;
    const id = isId(obj.id) ? obj.id : undefined;
    const own = obj.provenance as Provenance | undefined;
    const verified = typeof own?.verified === "boolean" ? own.verified : inherited;
    if (isFact || id) {
      out.set(id ?? doc.id, { path, verified, content: canonicalJson(withoutNested(obj)) });
    }
    for (const [k, v] of Object.entries(obj)) {
      if (FREE_FORM.has(k)) continue;
      visit(v, `${path}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, verified, false);
    }
  };
  visit(doc, "", false, true);
  return out;
}

/** A copy without the facts nested in it. Free-form values stay whole. */
function withoutNested(obj: Record<string, unknown>): unknown {
  const nested = (v: unknown) => !!v && typeof v === "object" && isId((v as { id?: unknown }).id);
  const strip = (v: unknown, top: boolean): unknown => {
    if (Array.isArray(v)) return v.filter((x) => !nested(x)).map((x) => strip(x, false));
    if (!v || typeof v !== "object") return v;
    if (!top && nested(v)) return undefined;
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, FREE_FORM.has(k) ? x : strip(x, false)]));
  };
  return strip(obj, true);
}

/**
 * The rule violations of one document write: `before` is the current document
 * (absent when the write creates it), `after` the document written.
 */
export function checkWriteRules(source: ChangeSource, before: WasmsDocument | undefined, after: WasmsDocument): RuleViolation[] {
  if (source !== "llm" && source !== "scan") return [];
  const old = before ? factsOf(before) : new Map<string, Fact>();
  const out: RuleViolation[] = [];
  for (const [id, fact] of factsOf(after)) {
    if (!fact.verified) continue;
    const prior = old.get(id);
    if (source === "llm" && (!prior || prior.content !== fact.content || !prior.verified)) {
      out.push({ id, path: fact.path, message: prior ? "a language-model write changes it and leaves it verified; set provenance.verified to false" : "a language-model write creates it as verified; set provenance.verified to false" });
    } else if (source === "scan" && !prior) {
      out.push({ id, path: fact.path, message: "a scan creates it as verified; a scan may verify only facts recorded before it" });
    }
  }
  return out;
}
