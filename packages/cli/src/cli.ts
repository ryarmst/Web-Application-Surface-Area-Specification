#!/usr/bin/env node
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  Graph,
  LINT_RULES,
  OBJECT_TYPES,
  WASMS_VERSION,
  lintGraph,
  migrate05,
  newId,
  validateDocument,
  validateExchange,
  worstLevel,
  type LintFinding,
  type LintLevel,
  type ObjectType,
  type State,
} from "@wasms/core";
import { loadEvidence, loadFolder, renderIndex, writeFolder } from "@wasms/core/node";
import { materialize } from "@wasms/materialize";
import { serveCommand } from "./serve.js";
import { writeFile } from "node:fs/promises";

const USAGE = `wasms ${WASMS_VERSION}

Usage:
  wasms validate <graph-dir>...           Check every document (and evidence) against its JSON Schema
  wasms lint <graph-dir>... [options]     Validate and lint graphs (docs/lint-rules.md)
      --level error|mapped|scan-ready     Highest readiness level to report (default: scan-ready)
      --json                              Machine-readable output
      --secrets <file>                    Report any of these secret values (one per line) found in the graph
  wasms matrix <graph-dir>                Print the authorization matrix (State x Interaction)
  wasms materialize <graph-dir> <int_id> [obs_id] [--state <st_id>]
                                          Print the request template as JSON (docs/materialization.md)
  wasms index <graph-dir>                 Regenerate index.md (id -> name)
  wasms migrate <0.5-dir> <out-dir>       Convert a WASMS 0.5 graph to 0.6
  wasms new-id <type> [count]             Mint identifiers, e.g. wasms new-id interaction 3
  wasms rules                             List lint rules
  wasms serve <workspace> [--port <n>]    Serve the explorer over a folder of applications (127.0.0.1 only)
      --ui <dir>                          The built explorer (default: apps/explorer/dist in this repository)
      --editor <command>                  Command for "Open in editor" (default: $WASMS_EDITOR, then $EDITOR)

Exit status: 1 when errors are found, 2 on usage errors.`;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

async function validate(dirs: string[]): Promise<number> {
  let total = 0;
  for (const dir of dirs) {
    let errors = 0;
    const { graph, problems, files } = await loadFolder(dir);
    for (const p of problems) {
      console.log(`${dir}: ${p.source ?? ""} ${p.message}`);
      errors++;
    }
    for (const [id, { doc, source }] of graph.documents) {
      const result = validateDocument(doc);
      for (const e of result.errors) {
        console.log(`${join(dir, source ?? id)}${e.path}: ${e.message}`);
        errors++;
      }
    }
    const evidence = await loadEvidence(dir);
    for (const [hash, ex] of evidence) {
      for (const e of validateExchange(ex).errors) {
        console.log(`${dir}/evidence/${hash}${e.path}: ${e.message}`);
        errors++;
      }
    }
    console.log(`${dir}: ${files.length} documents, ${evidence.size} exchanges, ${errors ? `${errors} problem(s)` : "valid"}`);
    total += errors;
  }
  return total ? 1 : 0;
}

function formatFinding(dir: string, f: LintFinding): string {
  const where = f.source ? join(dir, f.source) : dir;
  const tag = f.level === "error" ? "error" : f.level === "mapped" ? "warn " : "info ";
  return `${tag} ${f.rule} ${where}${f.path ?? ""}: ${f.message}${f.suggestion ? ` (${f.suggestion})` : ""}`;
}

async function lint(args: string[]): Promise<number> {
  const json = args.includes("--json");
  const li = args.indexOf("--level");
  const level = (li >= 0 ? args[li + 1] : "scan-ready") as LintLevel;
  if (!["error", "mapped", "scan-ready"].includes(level)) fail(`unknown level ${level}`);
  const si = args.indexOf("--secrets");
  if (si >= 0 && !args[si + 1]) fail("--secrets needs a file");
  const secretValues =
    si >= 0
      ? (await readFile(args[si + 1]!, "utf8"))
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : undefined;
  const dirs = args.filter((a, i) => !a.startsWith("--") && !(li >= 0 && i === li + 1) && !(si >= 0 && i === si + 1));
  if (!dirs.length) fail(USAGE);
  const all: Array<LintFinding & { graph: string }> = [];
  let status = 0;
  for (const dir of dirs) {
    const { graph, problems } = await loadFolder(dir);
    for (const p of problems) graph.problems.push(p);
    const evidence = await loadEvidence(dir);
    const findings = lintGraph(graph, { level, evidence: new Set(evidence.keys()), ...(secretValues ? { secretValues } : {}) });
    if (worstLevel(findings) === "error") status = 1;
    if (json) all.push(...findings.map((f) => ({ ...f, graph: dir })));
    else {
      for (const f of findings) console.log(formatFinding(dir, f));
      const count = (l: LintLevel) => findings.filter((f) => f.level === l).length;
      console.log(`${dir}: ${count("error")} error(s), ${count("mapped")} mapped warning(s), ${count("scan-ready")} scan-ready note(s)`);
    }
  }
  if (json) console.log(JSON.stringify(all, null, 2));
  return status;
}

async function matrix(dir: string): Promise<number> {
  const { graph } = await loadFolder(dir);
  const states = graph.states;
  const header = ["Interaction", ...states.map((s) => s.name)];
  const rows = graph.authzMatrix().map(({ interaction, cells }) => {
    const iface = graph.interfaceOf(interaction);
    const applicable = new Set(iface ? graph.applicableStates(iface).map((s: State) => s.id) : []);
    return [
      interaction.name,
      ...states.map((s) => {
        const d = cells.get(s.id);
        if (d) return d.map((x) => x ?? "?").join(",");
        return applicable.has(s.id) ? "UNTESTED" : "-";
      }),
    ];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join(" | ");
  console.log(line(header));
  console.log(widths.map((w) => "-".repeat(w)).join("-|-"));
  for (const r of rows) console.log(line(r));
  return 0;
}

async function readAllJson(dir: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) out.push(...(await readAllJson(p)));
    else if (name.endsWith(".json")) out.push(JSON.parse(await readFile(p, "utf8")));
  }
  return out;
}

async function migrate(input: string, output: string): Promise<number> {
  const result = migrate05(await readAllJson(input));
  const graph = new Graph(result.documents);
  const written = await writeFolder(graph, output, { clean: true });
  console.log(`wrote ${written.length} files to ${output}`);
  for (const n of result.notes) console.log(`note: ${n}`);
  const findings = lintGraph(graph, { level: "error" });
  for (const f of findings) console.log(formatFinding(output, f));
  return worstLevel(findings) === "error" ? 1 : 0;
}

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "validate":
      if (!args.length) fail(USAGE);
      return validate(args);
    case "lint":
      return lint(args);
    case "matrix":
      if (!args[0]) fail(USAGE);
      return matrix(args[0]);
    case "materialize": {
      const stateAt = args.indexOf("--state");
      const stateId = stateAt >= 0 ? args[stateAt + 1] : undefined;
      const [dir, interactionId, observationId] = args.filter((_, i) => stateAt < 0 || (i !== stateAt && i !== stateAt + 1));
      if (!dir || !interactionId || (stateAt >= 0 && !stateId)) fail(USAGE);
      const { graph } = await loadFolder(dir);
      const template = materialize(graph, { interactionId, ...(observationId ? { observationId } : {}), ...(stateId ? { stateId } : {}) });
      console.log(JSON.stringify(template, null, 2));
      return 0;
    }
    case "index": {
      if (!args[0]) fail(USAGE);
      const { graph } = await loadFolder(args[0]);
      await writeFile(join(args[0], "index.md"), renderIndex(graph));
      console.log(`wrote ${join(args[0], "index.md")}`);
      return 0;
    }
    case "migrate":
      if (args.length !== 2) fail(USAGE);
      return migrate(args[0]!, args[1]!);
    case "new-id": {
      const type = args[0] as ObjectType;
      if (!OBJECT_TYPES.some((t) => t.type === type)) fail(`unknown type; one of: ${OBJECT_TYPES.map((t) => t.type).join(", ")}`);
      const n = Number(args[1] ?? 1);
      for (let i = 0; i < n; i++) console.log(newId(type));
      return 0;
    }
    case "serve":
      return serveCommand(args);
    case "rules":
      for (const [id, r] of Object.entries(LINT_RULES)) console.log(`${id}  ${r.level.padEnd(10)}  ${r.title}`);
      return 0;
    case undefined:
    case "-h":
    case "--help":
    case "help":
      console.log(USAGE);
      return 0;
    default:
      fail(`unknown command ${cmd}\n\n${USAGE}`);
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.stack : err);
    process.exit(2);
  },
);
