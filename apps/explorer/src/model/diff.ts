// Line diffs of JSON documents, for document history and the changeset review queue (M5 S2).

export interface DiffLine {
  op: "same" | "add" | "remove";
  text: string;
  /** Line numbers in the old and new text (1-based). */
  a?: number;
  b?: number;
}

/** A run of changed lines with context; `skipped` counts unchanged lines left out before it. */
export interface Hunk {
  skipped: number;
  lines: DiffLine[];
}

/** The text a document is diffed as: the JSON the store and folders hold. Null (absent) is no lines. */
export const documentLines = (doc: unknown): string[] => (doc === null || doc === undefined ? [] : JSON.stringify(doc, null, 2).split("\n"));

/** Above this many cells, the changed middle is shown as removed then added rather than aligned. */
const MAX_CELLS = 4_000_000;

/** Every line of `before` and `after`, marked same, removed or added (longest common subsequence). */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endA = before.length;
  let endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ op: "same", text: before[i]!, a: i + 1, b: i + 1 });
  const a = before.slice(start, endA);
  const b = after.slice(start, endB);
  if (a.length * b.length > MAX_CELLS) {
    a.forEach((text, i) => out.push({ op: "remove", text, a: start + i + 1 }));
    b.forEach((text, j) => out.push({ op: "add", text, b: start + j + 1 }));
  } else {
    // lcs[i][j]: the longest common subsequence of a[i..] and b[j..].
    const w = b.length + 1;
    const lcs = new Uint32Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--) lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        out.push({ op: "same", text: a[i]!, a: start + i + 1, b: start + j + 1 });
        i++;
        j++;
      } else if (j < b.length && (i === a.length || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
        out.push({ op: "add", text: b[j]!, b: start + j + 1 });
        j++;
      } else {
        out.push({ op: "remove", text: a[i]!, a: start + i + 1 });
        i++;
      }
    }
  }
  for (let i = endA, j = endB; i < before.length; i++, j++) out.push({ op: "same", text: before[i]!, a: i + 1, b: j + 1 });
  // Within a changed run, removals read better before additions.
  for (let k = 0; k < out.length; ) {
    if (out[k]!.op === "same") {
      k++;
      continue;
    }
    let end = k;
    while (end < out.length && out[end]!.op !== "same") end++;
    const run = out.slice(k, end);
    out.splice(k, run.length, ...run.filter((l) => l.op === "remove"), ...run.filter((l) => l.op === "add"));
    k = end;
  }
  return out;
}

/** Groups changed lines with `context` unchanged lines around them, as a unified diff does. */
export function hunks(lines: DiffLine[], context = 3): Hunk[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: Hunk[] = [];
  let skipped = 0;
  let current: Hunk | undefined;
  lines.forEach((l, i) => {
    if (!keep[i]) {
      skipped++;
      current = undefined;
      return;
    }
    if (!current) {
      current = { skipped, lines: [] };
      out.push(current);
      skipped = 0;
    }
    current.lines.push(l);
  });
  return out;
}

/** Added and removed line counts. */
export function diffStat(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) if (l.op === "add") added++;
  else if (l.op === "remove") removed++;
  return { added, removed };
}
