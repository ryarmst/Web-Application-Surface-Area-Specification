// Runtime expressions (docs/expressions.md).
//
//   bare:      a string starting with "$" is one expression: $steps.login.outputs.token
//   template:  any other string; {$expr} interpolates, {{ is "{", }} is "}"
//
// Observed values never go through this parser: they live in `literal` fields.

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

function pointerGet(value: unknown, pointer: string): unknown {
  // RFC 6901: "" is the whole document; "/" is the member named "".
  if (pointer === "") return value;
  let current: unknown = value;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Resolve an expression against a scope. Returns undefined when any part is
 * missing; callers report that as an unresolved requirement, never invent a value.
 */
export function resolveExpression(expr: ParsedExpression, scope: ExpressionScope): unknown {
  let current: unknown = scope[expr.root];
  for (const seg of expr.path) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[seg];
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
      } else out += typeof resolved === "string" ? resolved : JSON.stringify(resolved);
    }
  }
  return { value: out, unresolved };
}
