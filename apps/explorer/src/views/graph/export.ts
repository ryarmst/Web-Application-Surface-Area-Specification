import { TYPE_META } from "../../design/objectTypes";
import type { Positioned } from "./layout";
import { lensColorVar, type LensMark } from "./lenses";
import { dotClass, type VEdge, type VNode } from "./model";

/**
 * SVG and PNG export of the graph (plan 5.3). The SVG is drawn from the
 * laid-out nodes and edges, not copied from the screen, so the whole drawing
 * is exported (not just what is in view) and the file stands alone: colours
 * come from the current theme and no stylesheet or web font is needed.
 */

export interface Drawing {
  nodes: VNode[];
  edges: VEdge[];
  positions: Positioned[];
  marks?: Map<string, LensMark>;
}

/** The theme's colours, read from the page; tests pass their own. */
export type Palette = (name: string) => string;

const PADDING = 24;
const SANS = "IBM Plex Sans, Helvetica, Arial, sans-serif";
const MONO = "JetBrains Mono, Menlo, Consolas, monospace";
const METHODS = new Set(["get", "post", "put", "patch", "delete"]);

const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Cuts text to fit a width, assuming an average character width for the font size. */
function fit(text: string, width: number, size: number, mono = false): string {
  const max = Math.max(1, Math.floor(width / (size * (mono ? 0.62 : 0.55))));
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

export function pagePalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  return (name) => style.getPropertyValue(name).trim() || "#888888";
}

/** The drawing as a standalone SVG document. */
export function drawingToSvg(drawing: Drawing, palette: Palette): { svg: string; width: number; height: number } {
  const byId = new Map(drawing.positions.map((p) => [p.id, p]));
  const abs = new Map<string, { x: number; y: number; width: number; height: number }>();
  const absolute = (id: string): { x: number; y: number; width: number; height: number } | undefined => {
    if (abs.has(id)) return abs.get(id);
    const p = byId.get(id);
    if (!p) return undefined;
    const parent = p.parent ? absolute(p.parent) : undefined;
    const box = { x: p.x + (parent?.x ?? 0), y: p.y + (parent?.y ?? 0), width: p.width, height: p.height };
    abs.set(id, box);
    return box;
  };
  const nodes = drawing.nodes.filter((n) => absolute(n.id));
  const boxes = nodes.map((n) => absolute(n.id)!);
  const minX = Math.min(0, ...boxes.map((b) => b.x));
  const minY = Math.min(0, ...boxes.map((b) => b.y));
  const width = Math.ceil(Math.max(1, ...boxes.map((b) => b.x + b.width)) - minX + PADDING * 2);
  const height = Math.ceil(Math.max(1, ...boxes.map((b) => b.y + b.height)) - minY + PADDING * 2);
  const ox = PADDING - minX;
  const oy = PADDING - minY;
  const c = palette;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${SANS}">`);
  out.push(`<rect width="100%" height="100%" fill="${c("--bg-0")}"/>`);

  // Frames first, then edges, then the other nodes on top.
  const frames = nodes.filter((n) => n.frame);
  for (const n of frames) {
    const b = absolute(n.id)!;
    const mark = drawing.marks?.get(n.id);
    const lens = mark?.cls ? c(lensColorVar(mark.cls)) : undefined;
    out.push(`<g><rect x="${b.x + ox}" y="${b.y + oy}" width="${b.width}" height="${b.height}" rx="4" fill="${c("--bg-1")}" fill-opacity="0.5" stroke="${lens ?? c("--line-strong")}"${lens ? ` stroke-width="1.6"` : ""}/>`);
    if (lens) out.push(`<rect x="${b.x + ox}" y="${b.y + oy}" width="3" height="${b.height}" fill="${lens}"/>`);
    out.push(`<text x="${b.x + ox + 10}" y="${b.y + oy + 18}" font-family="${MONO}" font-size="11" fill="${c("--fg-2")}">${esc(fit(`${n.sub ? `${n.sub} · ` : ""}${n.label}`, b.width - 20, 11, true))}</text></g>`);
  }

  for (const e of drawing.edges) {
    const s = absolute(e.source);
    const t = absolute(e.target);
    if (!s || !t) continue;
    // Left to right, as on screen: from the right side of the left node to the left side of the right one.
    const [a, z] = s.x <= t.x ? [s, t] : [t, s];
    const x1 = a.x + a.width + ox;
    const y1 = a.y + a.height / 2 + oy;
    const x2 = z.x + ox;
    const y2 = z.y + z.height / 2 + oy;
    const dx = Math.max(30, (x2 - x1) / 2);
    const dash = e.kind === "flow" || e.kind === "derived" ? ` stroke-dasharray="5 4"` : "";
    const stroke = e.kind === "order" ? c("--fg-3") : c("--line-strong");
    out.push(`<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.2"${dash}/>`);
    if (e.label) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const w = e.label.length * 6.2 + 8;
      out.push(`<rect x="${mx - w / 2}" y="${my - 8}" width="${w}" height="16" rx="3" fill="${c("--bg-1")}"/><text x="${mx}" y="${my + 4}" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${c("--fg-2")}">${esc(e.label)}</text>`);
    }
  }

  for (const n of nodes) {
    if (n.frame) continue;
    const b = absolute(n.id)!;
    const x = b.x + ox;
    const y = b.y + oy;
    const mark = drawing.marks?.get(n.id);
    const lens = mark?.cls ? c(lensColorVar(mark.cls)) : undefined;
    const status = n.status === "missing" ? c("--d-denied") : n.status === "warn" ? c("--d-unauthenticated") : undefined;
    const stroke = status ?? lens ?? c("--line-strong");
    const dash = n.status === "missing" || n.unverified ? ` stroke-dasharray="4 3"` : "";
    const opacity = mark?.dim ? ` opacity="0.35"` : "";
    out.push(`<g${opacity}><rect x="${x}" y="${y}" width="${b.width}" height="${b.height}" rx="4" fill="${n.collapsed !== undefined ? c("--bg-2") : c("--bg-1")}" stroke="${stroke}" stroke-width="${lens || status ? 1.6 : 1}"${dash}/>`);
    if (lens) out.push(`<rect x="${x}" y="${y}" width="3" height="${b.height}" fill="${lens}"/>`);
    if (n.family === "operation") {
      const verb = n.verb ?? "";
      const method = METHODS.has(verb.toLowerCase()) ? c(`--m-${verb.toLowerCase()}`) : c("--fg-2");
      out.push(`<text x="${x + 10}" y="${y + b.height / 2 + 4}" font-family="${MONO}" font-size="11" font-weight="600" fill="${method}">${esc(verb)}</text>`);
      const dots = n.dots?.length ?? 0;
      out.push(`<text x="${x + 18 + verb.length * 7}" y="${y + b.height / 2 + 4}" font-family="${MONO}" font-size="11" fill="${c("--fg-1")}">${esc(fit(n.target || n.label, b.width - 30 - verb.length * 7 - dots * 10, 11, true))}</text>`);
      n.dots?.forEach((d, i) => {
        const cx = x + b.width - 10 - (dots - 1 - i) * 10;
        const kind = d.cell.kind;
        // The same colour as on screen: the most permissive disposition recorded.
        const shown = dotClass(d.cell);
        const colour = kind === "untested" ? c("--fg-3") : kind === "not-applicable" ? c("--line-strong") : c(shown === "d-none" ? "--d-other" : `--${shown}`);
        out.push(kind === "untested" ? `<circle cx="${cx}" cy="${y + b.height / 2}" r="3.2" fill="none" stroke="${colour}" stroke-dasharray="1.5 1.5"/>` : `<circle cx="${cx}" cy="${y + b.height / 2}" r="${kind === "not-applicable" ? 1.5 : 3.5}" fill="${colour}"/>`);
      });
    } else {
      const head = n.badge ? `${n.badge}  ${n.label}` : n.collapsed !== undefined ? `${n.sub ? `${n.sub} · ` : ""}${n.label}  ${n.collapsed}` : n.label;
      const type = TYPE_META[n.type]?.label ?? "";
      out.push(`<text x="${x + 10}" y="${y + 18}" font-size="12" font-weight="500" fill="${c("--fg-1")}">${esc(fit(head, b.width - 20, 12))}</text>`);
      const second = mark?.note ?? (n.collapsed !== undefined ? undefined : (n.sub ?? type));
      if (second) out.push(`<text x="${x + 10}" y="${y + 34}" font-family="${MONO}" font-size="10" fill="${c("--fg-3")}">${esc(fit(second, b.width - 20, 10, true))}</text>`);
      if (n.note) out.push(`<text x="${x + 10}" y="${y + 50}" font-size="10" fill="${status ?? c("--fg-2")}">${esc(fit(n.note, b.width - 20, 10))}</text>`);
      if (n.severity) out.push(`<rect x="${x}" y="${y}" width="3" height="${b.height}" fill="${c(`--sev-${n.severity}`)}"/>`);
    }
    out.push(`</g>`);
  }
  out.push(`</svg>`);
  return { svg: out.join("\n"), width, height };
}

function save(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSvg(drawing: Drawing, name: string): void {
  const { svg } = drawingToSvg(drawing, pagePalette());
  save(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`);
}

/** Canvas limits differ by browser; this keeps within the smallest common ones. */
const MAX_SIDE = 16_000;
const MAX_AREA = 120_000_000;

/** The SVG drawn on a canvas at twice its size, or smaller when the drawing is very large. */
export async function exportPng(drawing: Drawing, name: string): Promise<void> {
  const { svg, width, height } = drawingToSvg(drawing, pagePalette());
  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  const image = new Image();
  image.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const canvas = document.createElement("canvas");
  try {
    await image.decode();
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this browser gave no canvas to draw on");
    ctx.scale(scale, scale);
    ctx.drawImage(image, 0, 0);
  } finally {
    URL.revokeObjectURL(image.src);
  }
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!blob) throw new Error("the drawing is too large for this browser");
  save(blob, `${name}.png`);
}
