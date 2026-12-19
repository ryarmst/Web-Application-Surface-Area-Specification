// DESIGN.md: every meaning colour and text colour has at least 4.5:1 contrast
// against all four backgrounds of its theme.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Vitest runs with the package folder as the working directory.
const css = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT = /^(fg-[123]|accent|d-|m-|sev-|v-)/;
const BACKGROUNDS = ["bg-0", "bg-1", "bg-2", "bg-3"];

describe.each([
  ["dark", ':root,\n:root[data-theme="dark"]'],
  ["light", ':root[data-theme="light"]'],
])("%s theme", (_name, selector) => {
  const tokens = block(selector);

  it("defines the same tokens as the other theme", () => {
    expect(Object.keys(tokens).length).toBeGreaterThan(30);
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(block(':root[data-theme="light"]')).sort());
  });

  it.each(Object.keys(tokens).filter((t) => TEXT.test(t)))("--%s is legible on every background", (token) => {
    for (const bg of BACKGROUNDS) expect(contrast(tokens[token]!, tokens[bg]!), `${token} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
});
