// Criterion evaluation (docs/criteria.md). The grammar is deliberately small so
// that other implementations (the Rust http-engine) can match it exactly; the
// shared vectors in test-vectors/criteria.json are the reference.
import { DOMParser } from "@xmldom/xmldom";
import * as xpath from "xpath";
import { ExpressionError, parseExpression, renderTemplate, resolveExpression, type ExpressionScope, type ParsedExpression } from "./expressions.js";
import type { Criterion, JsonValue } from "./types.js";

export interface CriterionResult {
  matched: boolean;
  /** Expressions that could not be resolved against the scope. */
  unresolved: ParsedExpression[];
  /** Why the subject could not be tested (not JSON, not XML…); matched is false. */
  note?: string;
}

/** Marker for a value that is absent (an unresolved expression or an empty JSONPath result). */
const NOTHING = Symbol("nothing");
type Value = JsonValue | typeof NOTHING;

export class CriterionError extends Error {}

// ----- tokens shared by `simple` and the comparison tail of `jsonpath` -----

type Token =
  | { t: "expr"; v: ParsedExpression }
  | { t: "lit"; v: JsonValue }
  | { t: "op"; v: CompareOp }
  | { t: "and" | "or" | "not" | "(" | ")" };

type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;

function readString(src: string, i: number): [string, number] {
  const quote = src[i]!;
  let out = "";
  for (let j = i + 1; j < src.length; j++) {
    const ch = src[j]!;
    if (ch === "\\") {
      const next = src[j + 1];
      const map: Record<string, string> = { "\\": "\\", "'": "'", '"': '"', n: "\n", t: "\t", r: "\r" };
      if (next === undefined || !(next in map)) throw new CriterionError(`invalid escape \\${next ?? ""} in string`);
      out += map[next];
      j++;
    } else if (ch === quote) return [out, j + 1];
    else out += ch;
  }
  throw new CriterionError("unterminated string");
}

/** Read a literal (string, number, true, false, null) at position i. */
function readLiteral(src: string, i: number): [JsonValue, number] | undefined {
  const ch = src[i];
  if (ch === "'" || ch === '"') return readString(src, i);
  const num = NUMBER.exec(src.slice(i));
  if (num) return [Number(num[0]), i + num[0].length];
  for (const [word, value] of [["true", true], ["false", false], ["null", null]] as const) {
    if (src.startsWith(word, i) && !/[A-Za-z0-9_]/.test(src[i + word.length] ?? "")) return [value, i + word.length];
  }
  return undefined;
}

function readOperator(src: string, i: number): [Token, number] | undefined {
  for (const op of ["==", "!=", "<=", ">=", "&&", "||", "<", ">", "!", "(", ")"]) {
    if (!src.startsWith(op, i)) continue;
    const token: Token =
      op === "&&" ? { t: "and" } : op === "||" ? { t: "or" } : op === "!" ? { t: "not" } : op === "(" ? { t: "(" } : op === ")" ? { t: ")" } : { t: "op", v: op as CompareOp };
    return [token, i + op.length];
  }
  return undefined;
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "$") {
      let j = i + 1;
      while (j < src.length && !/[\s()!=<>&|]/.test(src[j]!)) j++;
      try {
        out.push({ t: "expr", v: parseExpression(src.slice(i, j)) });
      } catch (err) {
        throw new CriterionError((err as ExpressionError).message);
      }
      i = j;
      continue;
    }
    const op = readOperator(src, i);
    if (op) {
      out.push(op[0]);
      i = op[1];
      continue;
    }
    const lit = readLiteral(src, i);
    if (lit) {
      out.push({ t: "lit", v: lit[0] });
      i = lit[1];
      continue;
    }
    throw new CriterionError(`unexpected '${src.slice(i, i + 10)}'`);
  }
  return out;
}

// ----- `simple` grammar -----
//   or      := and ("||" and)*
//   and     := unary ("&&" unary)*
//   unary   := "!" unary | compare
//   compare := operand (op operand)?
//   operand := expression | literal | "(" or ")"

type Ast =
  | { k: "or" | "and"; a: Ast; b: Ast }
  | { k: "not"; a: Ast }
  | { k: "cmp"; op: CompareOp; a: Ast; b: Ast }
  | { k: "expr"; v: ParsedExpression }
  | { k: "lit"; v: JsonValue };

function parseSimple(src: string): Ast {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const or = (): Ast => {
    let left = and();
    while (peek()?.t === "or") {
      pos++;
      left = { k: "or", a: left, b: and() };
    }
    return left;
  };
  const and = (): Ast => {
    let left = unary();
    while (peek()?.t === "and") {
      pos++;
      left = { k: "and", a: left, b: unary() };
    }
    return left;
  };
  const unary = (): Ast => {
    if (peek()?.t === "not") {
      pos++;
      return { k: "not", a: unary() };
    }
    const left = operand();
    const next = peek();
    if (next?.t === "op") {
      pos++;
      return { k: "cmp", op: next.v, a: left, b: operand() };
    }
    return left;
  };
  const operand = (): Ast => {
    const token = tokens[pos++];
    if (!token) throw new CriterionError("expected an operand");
    if (token.t === "expr") return { k: "expr", v: token.v };
    if (token.t === "lit") return { k: "lit", v: token.v };
    if (token.t === "(") {
      const inner = or();
      if (tokens[pos++]?.t !== ")") throw new CriterionError("expected )");
      return inner;
    }
    throw new CriterionError(`unexpected ${token.t === "op" ? token.v : token.t}`);
  };
  if (!tokens.length) throw new CriterionError("empty condition");
  const tree = or();
  if (pos < tokens.length) throw new CriterionError("unexpected trailing input");
  return tree;
}

// ----- comparison semantics (RFC 9535 §2.3.5.2, no type coercion) -----

function deepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as JsonValue[]).length && a.every((v, i) => deepEqual(v, (b as JsonValue[])[i]!));
  const ka = Object.keys(a);
  const kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => k in (b as object) && deepEqual((a as Record<string, JsonValue>)[k]!, (b as Record<string, JsonValue>)[k]!));
}

function equal(a: Value, b: Value): boolean {
  if (a === NOTHING || b === NOTHING) return a === b;
  return deepEqual(a, b);
}

function less(a: Value, b: Value): boolean {
  if (typeof a === "number" && typeof b === "number") return a < b;
  if (typeof a === "string" && typeof b === "string") {
    // Compare by Unicode scalar value, not UTF-16 code unit.
    const ca = [...a].map((c) => c.codePointAt(0)!);
    const cb = [...b].map((c) => c.codePointAt(0)!);
    for (let i = 0; i < Math.min(ca.length, cb.length); i++) if (ca[i] !== cb[i]) return ca[i]! < cb[i]!;
    return ca.length < cb.length;
  }
  return false;
}

export function compare(op: CompareOp, a: Value, b: Value): boolean {
  switch (op) {
    case "==":
      return equal(a, b);
    case "!=":
      return !equal(a, b);
    case "<":
      return less(a, b);
    case ">":
      return less(b, a);
    case "<=":
      return less(a, b) || equal(a, b);
    case ">=":
      return less(b, a) || equal(a, b);
  }
}

function evalSimple(node: Ast, scope: ExpressionScope, unresolved: ParsedExpression[]): Value {
  switch (node.k) {
    case "lit":
      return node.v;
    case "expr": {
      const v = resolveExpression(node.v, scope);
      if (v === undefined) {
        unresolved.push(node.v);
        return NOTHING;
      }
      return v as JsonValue;
    }
    case "cmp":
      return compare(node.op, evalSimple(node.a, scope, unresolved), evalSimple(node.b, scope, unresolved));
    case "not":
      return evalSimple(node.a, scope, unresolved) !== true;
    case "and":
      return evalSimple(node.a, scope, unresolved) === true && evalSimple(node.b, scope, unresolved) === true;
    case "or":
      return evalSimple(node.a, scope, unresolved) === true || evalSimple(node.b, scope, unresolved) === true;
  }
}

// ----- `jsonpath`: RFC 9535 singular query, optionally compared with a literal -----

type Segment = string | number;

function parseSingularQuery(src: string): { segments: Segment[]; rest: number } {
  if (src[0] !== "$") throw new CriterionError("JSONPath must start with $");
  const segments: Segment[] = [];
  let i = 1;
  while (i < src.length) {
    if (src[i] === ".") {
      const m = /^[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*/.exec(src.slice(i + 1));
      if (!m) throw new CriterionError(`invalid member name after . at ${i}`);
      segments.push(m[0]);
      i += 1 + m[0].length;
    } else if (src[i] === "[") {
      let j = i + 1;
      while (src[j] === " ") j++;
      if (src[j] === "'" || src[j] === '"') {
        const [name, end] = readString(src, j);
        segments.push(name);
        j = end;
      } else {
        const m = /^-?(?:0|[1-9]\d*)/.exec(src.slice(j));
        if (!m) throw new CriterionError("only names and integer indexes are allowed in a singular query");
        segments.push(Number(m[0]));
        j += m[0].length;
      }
      while (src[j] === " ") j++;
      if (src[j] !== "]") throw new CriterionError("expected ]");
      i = j + 1;
    } else break;
  }
  return { segments, rest: i };
}

function parseJsonPath(src: string): { segments: Segment[]; op?: CompareOp; literal?: JsonValue } {
  const { segments, rest } = parseSingularQuery(src.trim());
  const tail = src.trim().slice(rest).trim();
  if (!tail) return { segments };
  const op = readOperator(tail, 0);
  if (!op || op[0].t !== "op") throw new CriterionError(`expected a comparison after the query, found '${tail}'`);
  const after = tail.slice(op[1]).trim();
  const lit = readLiteral(after, 0);
  if (!lit || after.slice(lit[1]).trim()) throw new CriterionError("expected one literal after the comparison");
  return { segments, op: op[0].v, literal: lit[0] };
}

function selectSingular(value: JsonValue, segments: Segment[]): Value {
  let current: JsonValue = value;
  for (const seg of segments) {
    if (typeof seg === "number") {
      if (!Array.isArray(current)) return NOTHING;
      const idx = seg < 0 ? current.length + seg : seg;
      if (idx < 0 || idx >= current.length) return NOTHING;
      current = current[idx]!;
    } else {
      if (current === null || typeof current !== "object" || Array.isArray(current) || !(seg in current)) return NOTHING;
      current = (current as Record<string, JsonValue>)[seg]!;
    }
  }
  return current;
}

// ----- `regex`: a portable subset of ECMAScript and Rust regex syntax -----

const UNSUPPORTED_REGEX: Array<[RegExp, string]> = [
  [/\(\?<?[=!]/, "lookaround is not supported"],
  [/\\[1-9]/, "backreferences are not supported"],
  [/\\k</, "named backreferences are not supported"],
  [/\(\?P/, "write named groups as (?<name>…)"],
];

/** Compiles a pattern of the portable regex subset (docs/criteria.md); throws a CriterionError for anything else. */
export function compileRegex(pattern: string): RegExp {
  let flags = "u";
  let body = pattern;
  if (body.startsWith("(?i)")) {
    flags += "i";
    body = body.slice(4);
  }
  if (/\(\?[a-zA-Z-]+[):]/.test(body)) throw new CriterionError("only a leading (?i) flag is supported");
  for (const [re, message] of UNSUPPORTED_REGEX) if (re.test(body)) throw new CriterionError(message);
  try {
    return new RegExp(body, flags);
  } catch (err) {
    throw new CriterionError(`invalid regex: ${(err as Error).message}`);
  }
}

// ----- `xpath`: XPath 1.0, result converted with boolean() -----

function checkXpath(expr: string): void {
  try {
    (xpath as unknown as { parse(e: string): unknown }).parse(`boolean(${expr})`);
  } catch (err) {
    throw new CriterionError(`invalid XPath: ${(err as Error).message}`);
  }
}

function parseXml(text: string): unknown {
  let failed = false;
  try {
    const doc = new DOMParser({
      onError: (level: string) => {
        if (level !== "warning") failed = true;
      },
    }).parseFromString(text, "text/xml");
    return failed || !doc?.documentElement ? undefined : doc;
  } catch {
    return undefined;
  }
}

// ----- public API -----

/** Check a Criterion's syntax. Returns a message, or undefined when it is valid. */
export function criterionError(c: Criterion): string | undefined {
  try {
    const type = c.type ?? "simple";
    if (type !== "simple" && !c.context) throw new CriterionError(`${type} criteria need a context`);
    if (c.context) {
      try {
        renderTemplate(c.context, {});
      } catch (err) {
        throw new CriterionError(`context: ${(err as Error).message}`);
      }
    }
    if (type === "simple") parseSimple(c.condition);
    else if (type === "regex") compileRegex(c.condition);
    else if (type === "jsonpath") parseJsonPath(c.condition);
    else if (type === "xpath") checkXpath(c.condition);
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

function subjectOf(c: Criterion, scope: ExpressionScope, unresolved: ParsedExpression[]): Value {
  const { value, unresolved: missing } = renderTemplate(c.context!, scope);
  unresolved.push(...missing);
  return value === undefined || missing.length ? NOTHING : (value as JsonValue);
}

/** Evaluate one Criterion against an expression scope. Throws CriterionError for invalid syntax. */
export function evaluateCriterion(c: Criterion, scope: ExpressionScope): CriterionResult {
  const unresolved: ParsedExpression[] = [];
  const type = c.type ?? "simple";
  const syntax = criterionError(c);
  if (syntax) throw new CriterionError(syntax);

  if (type === "simple") return { matched: evalSimple(parseSimple(c.condition), scope, unresolved) === true, unresolved };

  const subject = subjectOf(c, scope, unresolved);
  if (subject === NOTHING) return { matched: false, unresolved, note: "context is unresolved" };

  if (type === "regex") {
    const text = typeof subject === "string" ? subject : JSON.stringify(subject);
    return { matched: compileRegex(c.condition).test(text), unresolved };
  }

  if (type === "jsonpath") {
    let doc: JsonValue = subject;
    if (typeof subject === "string") {
      try {
        doc = JSON.parse(subject) as JsonValue;
      } catch {
        return { matched: false, unresolved, note: "context is not JSON" };
      }
    }
    const q = parseJsonPath(c.condition);
    const node = selectSingular(doc, q.segments);
    const matched = q.op ? compare(q.op, node, q.literal as JsonValue) : node !== NOTHING;
    return { matched, unresolved };
  }

  // xpath
  if (typeof subject !== "string") return { matched: false, unresolved, note: "context is not text" };
  const doc = parseXml(subject);
  if (!doc) return { matched: false, unresolved, note: "context is not well-formed XML" };
  const result = (xpath.select as (e: string, n: unknown) => unknown)(`boolean(${c.condition})`, doc);
  return { matched: result === true, unresolved };
}

/** A list of Criteria matches when every Criterion matches (an empty list never matches). */
export function evaluateCriteria(criteria: Criterion[], scope: ExpressionScope): CriterionResult {
  const unresolved: ParsedExpression[] = [];
  if (!criteria.length) return { matched: false, unresolved, note: "no criteria" };
  let matched = true;
  for (const c of criteria) {
    const r = evaluateCriterion(c, scope);
    unresolved.push(...r.unresolved);
    if (!r.matched) matched = false;
  }
  return { matched, unresolved };
}
