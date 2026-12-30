// Node-only helpers: read and write the multi-file JSON interchange format.
//
//   <root>/application.json
//   <root>/<exportPath>/<id>.json   one folder per object type (registry/object-types.json)
//   <root>/evidence/<hex>.json      stored exchanges
//   <root>/index.md                 generated id -> name index for people
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { evidencePathFor, exportOrder, exportPathFor, renderIndex } from "./export.js";
import { Graph, type GraphProblem } from "./graph.js";
import { OBJECT_TYPES } from "./ids.js";
import type { Exchange, WasmsDocument } from "./types.js";

export { exportPathFor, renderIndex } from "./export.js";

export interface LoadResult {
  graph: Graph;
  /** Files that could not be read or parsed. */
  problems: GraphProblem[];
  files: string[];
}

async function listJson(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries.sort()) {
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) out.push(...(await listJson(p)));
    else if (name.endsWith(".json")) out.push(p);
  }
  return out;
}

/** Load a graph from an export folder. Unknown folders are ignored; evidence is not loaded. */
export async function loadFolder(root: string): Promise<LoadResult> {
  const files: string[] = [];
  const problems: GraphProblem[] = [];
  const graph = new Graph();
  const candidates = [join(root, "application.json")];
  for (const t of OBJECT_TYPES) {
    if (t.exportPath && t.exportPath !== "application.json") candidates.push(...(await listJson(join(root, t.exportPath))));
  }
  for (const file of candidates) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      if (file.endsWith("application.json")) problems.push({ code: "missing-application", message: "application.json not found", source: relative(root, file) });
      continue;
    }
    const source = relative(root, file);
    files.push(source);
    try {
      graph.add({ doc: JSON.parse(text) as WasmsDocument, source });
    } catch (err) {
      problems.push({ code: "parse-error", message: `${source}: ${(err as Error).message}`, source });
    }
  }
  return { graph, problems, files };
}

/**
 * Write a graph to an export folder. With `clean`, type folders are emptied
 * first so deleted documents disappear. With `previous`, the graph that
 * `loadFolder` read from this folder, the files it came from are removed unless
 * they were written again: files with another name, which would be second copies,
 * and those of deleted documents. Change history is never exported.
 */
export async function writeFolder(graph: Graph, root: string, options: { clean?: boolean; previous?: Graph; exchanges?: Exchange[] } = {}): Promise<string[]> {
  const written: string[] = [];
  if (options.clean) {
    for (const t of OBJECT_TYPES) if (t.exportPath && !t.exportPath.endsWith(".json")) await rm(join(root, t.exportPath), { recursive: true, force: true });
  }
  for (const [id, { doc }] of graph.documents) {
    const rel = exportPathFor(id);
    const file = join(root, rel);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, JSON.stringify(exportOrder(doc), null, 2) + "\n");
    written.push(rel);
  }
  if (options.previous) {
    // By file and not by name: where case does not count, `INT_….json` may be the file just written.
    const kept = new Set<string>();
    const fileKey = async (rel: string) => stat(join(root, rel), { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => undefined);
    for (const rel of written) kept.add((await fileKey(rel))!);
    for (const { source } of options.previous.documents.values()) {
      const key = source && (await fileKey(source));
      if (key && !kept.has(key)) await rm(join(root, source));
    }
  }
  for (const ex of options.exchanges ?? []) {
    const rel = evidencePathFor(ex);
    await mkdir(join(root, "evidence"), { recursive: true });
    await writeFile(join(root, rel), JSON.stringify(ex, null, 2) + "\n");
    written.push(rel);
  }
  await writeFile(join(root, "index.md"), renderIndex(graph));
  written.push("index.md");
  return written;
}

/**
 * Load the stored exchanges under `evidence/`. A file that is not JSON is
 * reported in `problems` when it is given, and otherwise throws.
 */
export async function loadEvidence(root: string, problems?: GraphProblem[]): Promise<Map<string, Exchange>> {
  const out = new Map<string, Exchange>();
  for (const file of await listJson(join(root, "evidence"))) {
    let ex: Exchange;
    try {
      ex = JSON.parse(await readFile(file, "utf8")) as Exchange;
    } catch (err) {
      if (!problems) throw err;
      const source = relative(root, file);
      problems.push({ code: "parse-error", message: `${source}: ${(err as Error).message}`, source });
      continue;
    }
    out.set(ex.hash, ex);
  }
  return out;
}
