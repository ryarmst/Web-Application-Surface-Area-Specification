// Runtime expressions (docs/expressions.md).
//
//   bare:      a string starting with "$" is one expression: $steps.login.outputs.token
//   template:  any other string; {$expr} interpolates, {{ is "{", }} is "}"
//
// Observed values never go through this parser: they live in `literal` fields.

import { canonicalJson } from "./signature.js";

export const EXPRESSION_ROOTS = [
  "inputs",
  "steps",
  "workflows",
  "principal",
  "secrets",
  "vars",
  "session",
  "response",
  "request",
  "statusCode",
  "url",
  "method",
] as const;
export type ExpressionRoot = (typeof EXPRESSION_ROOTS)[number];

export interface ParsedExpression {
  source: string;
  root: ExpressionRoot;
  /** Dotted path after the root. For $secrets the whole handle is one segment. */
  path: string[];
  /** JSON Pointer after '#', e.g. $response.body#/items/0/id. */
  pointer?: string;
}

export type TemplatePart = { text: string } | { expression: ParsedExpression };

export class ExpressionError extends Error {
  constructor(
    message: string,
    readonly source: string,
  ) {
    super(message);
  }
}

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Members of $request and $response: named members take one more segment, scalar members none. */
export const EXCHANGE_MEMBERS = {
  request: { named: ["header", "cookie", "query"], scalar: ["method", "url", "path", "body"] },
  response: { named: ["header", "cookie"], scalar: ["status", "body"] },
} as const;

function checkExchangePath(root: "request" | "response", path: string[], source: string): void {
  const members = EXCHANGE_MEMBERS[root];
  const [member, ...rest] = path;
  const all = [...members.scalar, ...members.named.map((m) => `${m}.<name>`)].join(", ");
  if (member === undefined) return; // the whole exchange object
  if ((members.named as readonly string[]).includes(member)) {
    if (rest.length !== 1) throw new ExpressionError(`$${root}.${member} needs one name, e.g. $${root}.${member}.X-Example`, source);
  } else if ((members.scalar as readonly string[]).includes(member)) {
    if (rest.length) throw new ExpressionError(`$${root}.${member} has no members; use a JSON Pointer after # for body content`, source);
  } else throw new ExpressionError(`unknown member $${root}.${member}; expected one of ${all}`, source);
}

export function parseExpression(source: string): ParsedExpression {
  if (!source.startsWith("$")) throw new ExpressionError("expression must start with $", source);
  const hash = source.indexOf("#");
  const head = hash >= 0 ? source.slice(1, hash) : source.slice(1);
  const pointer = hash >= 0 ? source.slice(hash + 1) : undefined;
  if (pointer !== undefined && pointer !== "" && !pointer.startsWith("/")) {
    throw new ExpressionError("JSON Pointer after # must start with /", source);
  }
  const dot = head.indexOf(".");
  const root = (dot >= 0 ? head.slice(0, dot) : head) as ExpressionRoot;
  if (!EXPRESSION_ROOTS.includes(root)) throw new ExpressionError(`unknown expression root $${root}`, source);
  const rest = dot >= 0 ? head.slice(dot + 1) : "";
  let path: string[];
  if (root === "secrets") {
    if (!rest) throw new ExpressionError("$secrets needs a handle, e.g. $secrets.acme/customer-a", source);
    path = [rest];
  } else {
    path = rest ? rest.split(".") : [];
    for (const seg of path) if (!SEGMENT.test(seg)) throw new ExpressionError(`invalid path segment '${seg}'`, source);
    if (root === "request" || root === "response") checkExchangePath(root, path, source);
  }
  return pointer !== undefined ? { source, root, path, pointer } : { source, root, path };
}

/**
 * A value is a bare expression when it is a single `$name…` token: a `$`
 * followed by a letter, with no whitespace or braces. Anything else is a
 * template, so text such as "$100 for {$vars.item}" is literal text plus one
 * expression.
 */
export function isBareExpression(value: string): boolean {
  return /^\$[A-Za-z]/.test(value) && !/[\s{}]/.test(value);
}

/** Split a template (or bare expression) into literal text and expressions. */
export function parseTemplate(value: string): TemplatePart[] {
  if (isBareExpression(value)) return [{ expression: parseExpression(value) }];
  const parts: TemplatePart[] = [];
  let text = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    const next = value[i + 1];
    if (ch === "{" && next === "{") {
      text += "{";
      i++;
    } else if (ch === "}" && next === "}") {
      text += "}";
      i++;
    } else if (ch === "{" && next === "$") {
      const end = value.indexOf("}", i);
      if (end < 0) throw new ExpressionError("unclosed {$ in template", value);
      if (text) parts.push({ text });
      text = "";
      parts.push({ expression: parseExpression(value.slice(i + 1, end)) });
      i = end;
    } else if (ch === "}") {
      throw new ExpressionError("unmatched } in template (write }} for a literal brace)", value);
    } else {
      text += ch;
    }
  }
  if (text) parts.push({ text });
  return parts;
}

/** All expressions referenced by a template or bare expression. */
export function expressionsIn(value: string): ParsedExpression[] {
  return parseTemplate(value).flatMap((p) => ("expression" in p ? [p.expression] : []));
}

/** Escape literal text for use inside a template. */
export function escapeTemplateText(text: string): string {
  return text.replace(/\{/g, "{{").replace(/\}/g, "}}");
}

export type ExpressionScope = Partial<Record<ExpressionRoot, unknown>>;

/** Own member of an object, or element of an array by canonical index; never an inherited property. */
function member(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return /^(0|[1-9]\d*)$/.test(key) ? value[Number(key)] : undefined;
  return Object.prototype.hasOwnProperty.call(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

function pointerGet(value: unknown, pointer: string): unknown {
  // RFC 6901: "" is the whole document; "/" is the member named "".
  if (pointer === "") return value;
  let current: unknown = value;
  for (const raw of pointer.slice(1).split("/")) {
    current = member(current, raw.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * Resolve an expression against a scope. Returns undefined when any part is
 * missing; callers report that as an unresolved requirement, never invent a value.
 */
export function resolveExpression(expr: ParsedExpression, scope: ExpressionScope): unknown {
  let current: unknown = scope[expr.root];
  // $request/$response .header.<name> and .cookie.<name> match names case-insensitively.
  const caseless = (expr.root === "request" || expr.root === "response") && (expr.path[0] === "header" || expr.path[0] === "cookie");
  for (const [i, seg] of expr.path.entries()) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    const found = member(current, seg);
    if (found === undefined && caseless && i === 1 && !Array.isArray(current)) {
      const key = Object.keys(current).find((k) => k.toLowerCase() === seg.toLowerCase());
      current = key === undefined ? undefined : member(current, key);
    } else current = found;
  }
  if (expr.pointer !== undefined) {
    if (typeof current === "string") {
      try {
        current = JSON.parse(current);
      } catch {
        return undefined;
      }
    }
    current = pointerGet(current, expr.pointer);
  }
  return current;
}

/**
 * Render a template. A bare expression returns the resolved value unchanged
 * (it may be an object or number). Unresolved expressions are reported.
 */
export function renderTemplate(
  value: string,
  scope: ExpressionScope,
  /** Text written for an unresolved expression inside a template (default `{$…}`). */
  unresolvedText: (expr: ParsedExpression) => string = (e) => `{${e.source}}`,
): { value: unknown; unresolved: ParsedExpression[] } {
  const parts = parseTemplate(value);
  const unresolved: ParsedExpression[] = [];
  if (isBareExpression(value)) {
    const expr = (parts[0] as { expression: ParsedExpression }).expression;
    const resolved = resolveExpression(expr, scope);
    if (resolved === undefined) unresolved.push(expr);
    return { value: resolved, unresolved };
  }
  let out = "";
  for (const p of parts) {
    if ("text" in p) out += p.text;
    else {
      const resolved = resolveExpression(p.expression, scope);
      if (resolved === undefined) {
        unresolved.push(p.expression);
        out += unresolvedText(p.expression);
      } else out += typeof resolved === "string" ? resolved : canonicalJson(resolved);
    }
  }
  return { value: out, unresolved };
}
