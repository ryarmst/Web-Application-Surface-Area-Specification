import { ANALYSIS_RULES, LINT_RULES, OBJECT_TYPES, registries, schemas, SCHEMA_BASE, type ObjectType } from "@wasms/core";
import analysisDoc from "../../../../../docs/analysis-rules.md?raw";
import glossaryDoc from "../../../../../docs/glossary.json";
import lintDoc from "../../../../../docs/lint-rules.md?raw";
import { TYPE_META } from "../../design/objectTypes";

/**
 * The Glossary (plan 9). Object types, vocabulary terms and rules are built
 * from the schemas, registries and the rule tables in docs/, so they cannot
 * drift from the spec; concepts are written by hand in docs/glossary.json.
 */

export type GlossaryKind = "Concept" | "Object type" | "Rule" | "Vocabulary";

/** What a reference field points at: one object type, or `any` (a Finding's targets). */
export type RefTarget = ObjectType | "any";

export interface GlossaryField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface GlossaryEntry {
  key: string;
  kind: GlossaryKind;
  title: string;
  /** One or two sentences: the hover definition. */
  description: string;
  /** Further paragraphs, for concepts and rules. */
  body?: string[];
  /** The values a concept names, with their meanings (dispositions, origins…). */
  values?: Array<{ term: string; description: string }>;
  /** Registry name for vocabulary terms, prefix for types, level or "analysis" for rules. */
  group?: string;
  aliases?: string[];
  objectType?: ObjectType;
  fields?: GlossaryField[];
  /** Object types: the fields that refer to other types, and the types whose fields refer to this one. */
  refersTo?: Array<{ field: string; type: RefTarget }>;
  referredBy?: Array<{ field: string; type: ObjectType }>;
  related?: string[];
  /** The document that explains it, as a repository path. */
  doc?: string;
  rule?: string;
}

// ----- schemas -----

type Schema = Record<string, unknown> & {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  allOf?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  description?: string;
  additionalProperties?: boolean | Schema;
};

const ID_REF = /meta\/ids\.json#\/\$defs\/([A-Za-z]+)$/;

function schemaFor(type: ObjectType): { schema: Schema; base: string } | undefined {
  const t = OBJECT_TYPES.find((x) => x.type === type);
  const rel = t?.schema ?? (type === "observation" ? "core/observation.json" : undefined);
  const base = rel ? `${SCHEMA_BASE}${rel}` : undefined;
  const schema = base ? (schemas[base] as Schema | undefined) : undefined;
  if (!schema || !base) return undefined;
  // A Shape's schema picks one kind with if/then; the fields every kind shares are in shape-base.json.
  if (type === "shape") return { schema: { description: schema.description, allOf: [schema, { $ref: "../kinds/shape-base.json" }] }, base };
  return { schema, base };
}

const isObjectType = (name: string): name is ObjectType => name in TYPE_META;

/** A `$ref` resolved against the schema it appears in. */
function resolve(ref: string, base: string): { schema: Schema; base: string } | undefined {
  const url = new URL(ref, base);
  const file = `${url.origin}${url.pathname}`;
  let node = schemas[file] as Schema | undefined;
  for (const part of url.hash.replace(/^#\/?/, "").split("/").filter(Boolean)) node = (node as Record<string, Schema> | undefined)?.[decodeURIComponent(part)];
  return node ? { schema: node, base: file } : undefined;
}

/** Properties of a schema, through allOf; `if`/`then` branches are left out. */
function propertiesOf(schema: Schema, base: string, seen = new Set<string>()): { props: Map<string, { schema: Schema; base: string }>; required: Set<string> } {
  const props = new Map<string, { schema: Schema; base: string }>();
  const required = new Set<string>(schema.required ?? []);
  for (const [name, s] of Object.entries(schema.properties ?? {})) props.set(name, { schema: s, base });
  for (const part of schema.allOf ?? []) {
    let target: { schema: Schema; base: string } | undefined = { schema: part, base };
    if (part.$ref) {
      const key = new URL(part.$ref, base).href;
      if (seen.has(key)) continue;
      seen.add(key);
      target = resolve(part.$ref, base);
    }
    if (!target) continue;
    const inner = propertiesOf(target.schema, target.base, seen);
    for (const [name, p] of inner.props) if (!props.has(name)) props.set(name, p);
    for (const r of inner.required) required.add(r);
  }
  return { props, required };
}

/** A short type for a field: `string`, `State id`, `input[]`, `safe | destructive`… */
function typeLabel(schema: Schema, depth = 0): string {
  if (schema.$ref) {
    const id = ID_REF.exec(schema.$ref);
    if (id) return `${TYPE_META[id[1] as ObjectType]?.label ?? id[1]} id`;
    const file = schema.$ref.split("#")[0]!.split("/").pop()!.replace(/\.json$/, "");
    return file || schema.$ref.split("/").pop()!;
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.length <= 6 ? schema.enum.map(String).join(" | ") : `${schema.enum.slice(0, 5).map(String).join(" | ")} | …`;
  if (schema.type === "array" && schema.items && depth < 3) return `${typeLabel(schema.items, depth + 1)}[]`;
  const variants = schema.oneOf ?? schema.anyOf;
  if (variants && depth < 3) return variants.map((v) => typeLabel(v, depth + 1)).join(" or ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  return schema.type ?? "any";
}

/**
 * Fields of a type that refer to other types, with their path
 * (`establishedBy.workflowRef`, `observations.stateRef`). Definitions in other
 * schema files (`$ref`) and `allOf` parts are followed; `if`/`then` branches are not.
 */
function referencesOf(schema: Schema, base: string): Array<{ field: string; type: RefTarget }> {
  const out: Array<{ field: string; type: RefTarget }> = [];
  const visit = (node: Schema | undefined, at: string, path: string[], depth: number, stack: Set<string>) => {
    if (!node || depth > 10) return;
    if (node.$ref) {
      const id = ID_REF.exec(node.$ref);
      if (id) {
        const name = id[1]!;
        if (path.length && path.at(-1) !== "id" && (name === "any" || isObjectType(name))) out.push({ field: path.join("."), type: name as RefTarget });
        return;
      }
      // Another definition: follow it once per path, so recursive Shapes end.
      const key = new URL(node.$ref, at).href;
      if (stack.has(key)) return;
      const target = resolve(node.$ref, at);
      if (target) visit(target.schema, target.base, path, depth + 1, new Set([...stack, key]));
    }
    if (node.items) visit(node.items, at, path, depth + 1, stack);
    for (const [name, child] of Object.entries(node.properties ?? {})) visit(child, at, [...path, name], depth + 1, stack);
    for (const part of [...(node.allOf ?? []), ...(node.oneOf ?? []), ...(node.anyOf ?? [])]) visit(part, at, path, depth + 1, stack);
    if (node.additionalProperties && typeof node.additionalProperties === "object") visit(node.additionalProperties, at, [...path, "*"], depth + 1, stack);
  };
  visit(schema, base, [], 0, new Set([base]));
  const seen = new Set<string>();
  return out.filter((r) => {
    const key = `${r.field}|${r.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** For an undocumented reference field: what it points at. */
function referenceDescription(schema: Schema): string | undefined {
  const many = schema.type === "array" && schema.items;
  const id = ID_REF.exec((many ? schema.items!.$ref : schema.$ref) ?? "")?.[1];
  if (!id) return undefined;
  const meta = isObjectType(id) ? TYPE_META[id] : undefined;
  if (!meta) return many ? "References to objects of any type." : "A reference to an object of any type.";
  return many ? `References to ${meta.plural}.` : `A reference to a${/^[AEIOU]/.test(meta.label) ? "n" : ""} ${meta.label}.`;
}

function fieldsOf(schema: Schema, base: string): GlossaryField[] {
  const { props, required } = propertiesOf(schema, base);
  return [...props]
    .filter(([name]) => name !== "$schema")
    .map(([name, p]) => {
      // A field defined elsewhere ($ref) takes that definition's description when it has none of its own.
      const target = p.schema.$ref && !ID_REF.test(p.schema.$ref) ? resolve(p.schema.$ref, p.base) : undefined;
      const description = p.schema.description ?? target?.schema.description ?? referenceDescription(p.schema);
      return { name, type: typeLabel(p.schema), required: required.has(name), ...(description ? { description } : {}) };
    });
}

// ----- rule tables in docs/ -----

/** Rows of markdown tables whose first cell is a rule id: id → the last cell (its details). */
export function ruleDetails(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of markdown.split("\n")) {
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    if (cells.length < 4 || !/^WASMS-[LA]\d{3}$/.test(cells[1] ?? "")) continue;
    out.set(cells[1]!, cells[cells.length - 2]!.replace(/\\\|/g, "|"));
  }
  return out;
}

// ----- vocabulary in use -----

/** The field each registry's terms are used in, for listing a term's instances (plan 9). */
export const REGISTRY_FIELDS: Record<string, { type: ObjectType; path: string[] }> = {
  "auth-scheme-types": { type: "authScheme", path: ["type"] },
  "control-types": { type: "control", path: ["type"] },
  "context-dimensions": { type: "context", path: ["dimension"] },
  "credential-types": { type: "principal", path: ["credential", "type"] },
  "finding-codes": { type: "finding", path: ["code"] },
  technologies: { type: "technology", path: ["product"] },
  "technology-categories": { type: "technology", path: ["category"] },
  semantics: { type: "shape", path: ["semantic"] },
  "standard-flows": { type: "workflow", path: ["standardFlow"] },
  encodings: { type: "shape", path: ["encodings"] },
};

interface Concept {
  id: string;
  title: string;
  summary: string;
  body?: string[];
  values?: Array<{ term: string; description: string }>;
  related?: string[];
  doc?: string;
}

let cache: GlossaryEntry[] | undefined;

export function glossaryEntries(): GlossaryEntry[] {
  if (cache) return cache;
  const out: GlossaryEntry[] = [];
  for (const c of (glossaryDoc as { concepts: Concept[] }).concepts) {
    out.push({ key: `concept.${c.id}`, kind: "Concept", title: c.title, description: c.summary, body: c.body, values: c.values, related: c.related, doc: c.doc });
  }

  const referredBy = new Map<ObjectType, Array<{ field: string; type: ObjectType }>>();
  const types: GlossaryEntry[] = [];
  for (const t of OBJECT_TYPES) {
    const found = schemaFor(t.type);
    // Every document names its Application, so applicationRef says nothing about a type.
    const refs = (found ? referencesOf(found.schema, found.base) : []).filter((r) => r.field !== "applicationRef");
    for (const r of refs) if (r.type !== "any") (referredBy.get(r.type) ?? referredBy.set(r.type, []).get(r.type)!).push({ field: r.field, type: t.type });
    types.push({
      key: `type.${t.type}`,
      kind: "Object type",
      title: TYPE_META[t.type].label,
      description: (found?.schema.description as string | undefined) ?? "",
      objectType: t.type,
      group: t.prefix,
      fields: found ? fieldsOf(found.schema, found.base) : [],
      refersTo: refs,
    });
  }
  for (const e of types) e.referredBy = referredBy.get(e.objectType!) ?? [];
  out.push(...types);

  const lint = ruleDetails(lintDoc);
  for (const [rule, { level, title }] of Object.entries(LINT_RULES)) {
    out.push({ key: `rule.${rule}`, kind: "Rule", rule, title: `${rule} ${title}`, description: lint.get(rule) ?? `Validator rule at the ${level} level.`, body: [`Lint rule at the ${level} level.`], group: level, related: ["concept.readiness-level"], doc: "docs/lint-rules.md" });
  }
  const analysis = ruleDetails(analysisDoc);
  for (const [rule, { confidence, title, evidence }] of Object.entries(ANALYSIS_RULES)) {
    out.push({
      key: `rule.${rule}`,
      kind: "Rule",
      rule,
      title: `${rule} ${title}`,
      description: analysis.get(rule) ?? `Analysis rule, ${confidence} confidence.`,
      body: [`Analysis rule (a heuristic) with ${confidence} confidence.${evidence ? " It reads stored exchanges, so the Validator runs it on Check evidence." : ""}`],
      group: "analysis",
      related: ["concept.analysis-confidence", "concept.suppression"],
      doc: "docs/analysis-rules.md",
    });
  }
  for (const [name, registry] of Object.entries(registries)) {
    // These two are not vocabularies of terms; the protocols are on the Protocols page of the docs.
    if (name === "object-types" || name === "protocols") continue;
    for (const e of (registry.entries ?? []) as Array<{ term: string; description?: string; aliases?: string[] }>) {
      out.push({ key: `term.${name}.${e.term}`, kind: "Vocabulary", title: e.term, description: e.description ?? "", group: name, aliases: e.aliases, doc: `registry/${name}.json` });
    }
  }
  cache = out;
  return out;
}

/** Whether an entry's name, text, aliases, fields or values contain the text, in any case. */
export function matchesEntry(e: GlossaryEntry, text: string): boolean {
  const q = text.trim().toLowerCase();
  const has = (s: string) => s.toLowerCase().includes(q);
  return !q || has(e.title) || has(e.description) || !!e.aliases?.some(has) || !!e.fields?.some((f) => has(f.name)) || !!e.values?.some((v) => has(v.term));
}

let index: Map<string, GlossaryEntry> | undefined;

/**
 * The definition behind a hover term: an entry key, `field.<type>.<name>` for
 * one field of an object type (it links to the type's entry), or
 * `<key>#<value>` for one value of a concept.
 */
export function definitionOf(term: string): { entry: GlossaryEntry; field?: GlossaryField; value?: { term: string; description: string } } | undefined {
  index ??= new Map(glossaryEntries().map((e) => [e.key, e]));
  // `concept.disposition#denied`: one of a concept's values.
  const [key, valueName] = term.split("#", 2) as [string, string | undefined];
  const direct = index.get(key);
  if (direct) {
    const value = valueName ? direct.values?.find((v) => v.term === valueName) : undefined;
    return { entry: direct, ...(value ? { value } : {}) };
  }
  const field = /^field\.([A-Za-z]+)\.(.+)$/.exec(term);
  if (field) {
    const entry = index.get(`type.${field[1]}`);
    const f = entry?.fields?.find((x) => x.name === field[2]);
    if (entry && f) return { entry, field: f };
  }
  return undefined;
}
