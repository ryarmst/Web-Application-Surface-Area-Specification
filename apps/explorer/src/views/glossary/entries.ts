import { LINT_RULES, OBJECT_TYPES, registries, schemas, SCHEMA_BASE, type ObjectType } from "@wasms/core";
import { TYPE_META } from "../../design/objectTypes";

export interface GlossaryEntry {
  key: string;
  kind: "Object type" | "Rule" | "Vocabulary";
  title: string;
  description: string;
  /** Registry name for vocabulary terms; object type for types. */
  group?: string;
  aliases?: string[];
  objectType?: ObjectType;
}

/**
 * Entries generated from the spec itself, so they cannot drift from it. E5 adds
 * fields, hand-written concept entries and hover definitions (plan 9).
 */
export function glossaryEntries(): GlossaryEntry[] {
  const out: GlossaryEntry[] = [];
  for (const t of OBJECT_TYPES) {
    const schema = (t.schema ? schemas[`${SCHEMA_BASE}${t.schema}`] : t.type === "observation" ? schemas[`${SCHEMA_BASE}core/observation.json`] : undefined) as { description?: string } | undefined;
    out.push({ key: `type.${t.type}`, kind: "Object type", title: TYPE_META[t.type].label, description: schema?.description ?? "", objectType: t.type, group: t.prefix });
  }
  for (const [rule, { level, title }] of Object.entries(LINT_RULES)) {
    out.push({ key: `rule.${rule}`, kind: "Rule", title: `${rule} ${title}`, description: `Validator rule at the ${level} level.`, group: level });
  }
  for (const [name, registry] of Object.entries(registries)) {
    if (name === "object-types") continue;
    for (const e of (registry.entries ?? []) as Array<{ term: string; description?: string; aliases?: string[] }>) {
      out.push({ key: `term.${name}.${e.term}`, kind: "Vocabulary", title: e.term, description: e.description ?? "", group: name, aliases: e.aliases });
    }
  }
  return out;
}
