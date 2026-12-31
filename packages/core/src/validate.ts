import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { SCHEMA_BASE, schemas } from "./generated/schemas.js";
import { OBJECT_TYPES, typeOfId } from "./ids.js";

export interface SchemaError {
  /** JSON Pointer to the failing value inside the document. */
  path: string;
  message: string;
  keyword: string;
  schemaPath: string;
}

export interface SchemaResult {
  valid: boolean;
  schema?: string;
  errors: SchemaError[];
}

// ajv-formats is published as CommonJS; its default export shape differs by bundler.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (
  ajv: Ajv2020,
) => Ajv2020;

let ajv: Ajv2020 | undefined;
const compiled = new Map<string, ValidateFunction>();

function instance(): Ajv2020 {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  }
  return ajv;
}

export function schemaUrl(relative: string): string {
  return SCHEMA_BASE + relative;
}

/** The schema URL a top-level document should declare, derived from its id prefix. */
export function expectedSchemaFor(id: string): string | undefined {
  const type = typeOfId(id);
  const info = OBJECT_TYPES.find((t) => t.type === type);
  return info?.schema ? schemaUrl(info.schema) : undefined;
}

function toErrors(errors: ErrorObject[] | null | undefined): SchemaError[] {
  const all = errors ?? [];
  // A oneOf that matched no branch is explained by the branch errors, so it is
  // dropped when there are any. A oneOf that matched several branches produces no
  // other error and must always be kept.
  const kept = all.filter((e) => {
    if (e.keyword === "if") return false;
    if (e.keyword === "oneOf" && !matchedSeveral(e)) return all.length === 1;
    return true;
  });
  // Alternatives that each lack one member (shape or shapeRef) are one error, not one per alternative.
  const alternatives = new Map<string, ErrorObject[]>();
  for (const e of kept) {
    const at = /^(.*\/oneOf)\/\d+\/required$/.exec(e.schemaPath);
    if (!at) continue;
    const key = `${e.instancePath} ${at[1]}`;
    alternatives.set(key, [...(alternatives.get(key) ?? []), e]);
  }
  const groups = [...alternatives.values()].filter((g) => g.length > 1 && new Set(g.map((e) => e.schemaPath)).size === g.length);
  const later = new Set(groups.flatMap((g) => g.slice(1)));
  const oneOf = new Map(groups.map((g) => [g[0]!, `needs one of ${g.map((e) => `'${String((e.params as Record<string, unknown>).missingProperty)}'`).join(", ")}`]));
  return kept.filter((e) => !later.has(e)).map((e) => ({
    path: e.instancePath || "/",
    message: oneOf.get(e) ?? describe(e),
    keyword: e.keyword,
    schemaPath: e.schemaPath,
  }));
}

function matchedSeveral(e: ErrorObject): boolean {
  const passing = (e.params as { passingSchemas?: unknown }).passingSchemas;
  return Array.isArray(passing) && passing.length > 1;
}

function describe(e: ErrorObject): string {
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case "unevaluatedProperties":
    case "additionalProperties":
      return `unknown property '${String(p.unevaluatedProperty ?? p.additionalProperty)}'`;
    case "required":
      return `missing required property '${String(p.missingProperty)}'`;
    case "const":
      return `must be ${JSON.stringify(p.allowedValue)}`;
    case "enum":
      return `must be one of ${JSON.stringify(p.allowedValues)}`;
    case "oneOf":
      return matchedSeveral(e)
        ? "matches more than one alternative; give exactly one of the mutually exclusive properties"
        : "matches none of the alternatives";
    default:
      return e.message ?? e.keyword;
  }
}

/** Validate against a schema by URL (or path relative to the schema base). */
export function validateAgainst(schema: string, data: unknown): SchemaResult {
  const url = schema.startsWith("http") ? schema : schemaUrl(schema);
  if (!(url in schemas)) return { valid: false, schema: url, errors: [{ path: "/", message: `unknown schema ${url}`, keyword: "$schema", schemaPath: "" }] };
  let fn = compiled.get(url);
  if (!fn) {
    fn = instance().getSchema(url);
    if (!fn) throw new Error(`Schema did not compile: ${url}`);
    compiled.set(url, fn);
  }
  const valid = fn(data) as boolean;
  if (valid) return { valid, schema: url, errors: [] };
  const errors = toErrors(fn.errors);
  if (errors.length === 0) errors.push({ path: "/", message: "does not match the schema", keyword: "schema", schemaPath: "" });
  return { valid, schema: url, errors };
}

/** Validate a top-level WASMS document using the schema named by its $schema. */
export function validateDocument(doc: unknown): SchemaResult {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return { valid: false, errors: [{ path: "/", message: "document must be a JSON object", keyword: "type", schemaPath: "" }] };
  }
  const d = doc as Record<string, unknown>;
  const declared = typeof d.$schema === "string" ? d.$schema : undefined;
  const expected = typeof d.id === "string" ? expectedSchemaFor(d.id) : undefined;
  if (!declared) {
    return { valid: false, schema: expected, errors: [{ path: "/$schema", message: `missing $schema${expected ? ` (expected ${expected})` : ""}`, keyword: "required", schemaPath: "" }] };
  }
  if (expected && declared !== expected) {
    return { valid: false, schema: declared, errors: [{ path: "/$schema", message: `id prefix requires ${expected}`, keyword: "const", schemaPath: "" }] };
  }
  return validateAgainst(declared, doc);
}

/** Validate a stored evidence exchange. */
export function validateExchange(doc: unknown): SchemaResult {
  return validateAgainst("evidence/exchange.json", doc);
}

/** Compile every schema; throws if any is invalid. Used by tests and CI. */
export function compileAllSchemas(): string[] {
  const urls = Object.keys(schemas);
  for (const url of urls) {
    if (!instance().getSchema(url)) throw new Error(`Schema did not compile: ${url}`);
  }
  return urls;
}
