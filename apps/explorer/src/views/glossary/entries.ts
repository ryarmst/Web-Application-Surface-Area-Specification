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
  refersTo?: Array<{ field: string; type: ObjectType }>;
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
  return schema && base ? { schema, base } : undefined;
}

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

/** Fields of a type that refer to other types, with their path (`establishedBy.workflowRef`). */
function referencesOf(schema: Schema, base: string): Array<{ field: string; type: ObjectType }> {
  const out: Array<{ field: string; type: ObjectType }> = [];
  const visit = (node: Schema | undefined, path: string[], depth: number) => {
    if (!node || depth > 6) return;
    const id = node.$ref ? ID_REF.exec(node.$ref) : null;
    if (id) {
      if (path.at(-1) !== "id") out.push({ field: path.join("."), type: id[1] as ObjectType });
      return;
    }
    if (node.items) visit(node.items, path, depth + 1);
    for (const [name, child] of Object.entries(node.properties ?? {})) visit(child, [...path, name], depth + 1);
    for (const variant of [...(node.oneOf ?? []), ...(node.anyOf ?? [])]) visit(variant, path, depth + 1);
    if (node.additionalProperties && typeof node.additionalProperties === "object") visit(node.additionalProperties, [...path, "*"], depth + 1);
  };
  for (const [name, p] of propertiesOf(schema, base).props) visit(p.schema, [name], 0);
  const seen = new Set<string>();
  return out.filter((r) => {
    const key = `${r.field}|${r.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fieldsOf(schema: Schema, base: string): GlossaryField[] {
  const { props, required } = propertiesOf(schema, base);
  return [...props]
    .filter(([name]) => name !== "$schema")
    .map(([name, p]) => {
      // A field defined elsewhere ($ref) takes that definition's description when it has none of its own.
      const target = p.schema.$ref && !ID_REF.test(p.schema.$ref) ? resolve(p.schema.$ref, p.base) : undefined;
      const description = p.schema.description ?? target?.schema.description;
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
    for (const r of refs) (referredBy.get(r.type) ?? referredBy.set(r.type, []).get(r.type)!).push({ field: r.field, type: t.type });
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
    if (name === "object-types") continue;
    for (const e of (registry.entries ?? []) as Array<{ term: string; description?: string; aliases?: string[] }>) {
      out.push({ key: `term.${name}.${e.term}`, kind: "Vocabulary", title: e.term, description: e.description ?? "", group: name, aliases: e.aliases, doc: `registry/${name}.json` });
    }
  }
  cache = out;
  return out;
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
