#!/usr/bin/env node
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  ANALYSIS_RULES,
  Graph,
  LINT_RULES,
  analyzeGraph,
  applySuppressions,
  parseSuppressions,
  OBJECT_TYPES,
  WASMS_VERSION,
  accessMismatches,
  lintGraph,
  migrate05,
  newId,
  validateDocument,
  validateExchange,
  worstLevel,
  type GraphProblem,
  type LintFinding,
  type LintLevel,
  type ObjectType,
  type State,
} from "@wasms/core";
import { loadEvidence, loadFolder, renderIndex, writeFolder } from "@wasms/core/node";
import { materialize } from "@wasms/materialize";
import { serveCommand } from "./serve.js";
import { EVIDENCE_USAGE, evidenceCommand } from "./evidence.js";
import { STORE_USAGE, storeCommand } from "./store.js";
import { IMPORT_USAGE, importCommand } from "./import.js";
import { EXPORT_USAGE, exportCommand } from "./export.js";
import { VERIFY_USAGE, verifyCommand } from "./verify.js";
import { MCP_USAGE, mcpCommand } from "./mcp.js";
import { INIT_USAGE, initCommand } from "./init.js";
import { writeFile } from "node:fs/promises";

const USAGE = `wasms ${WASMS_VERSION}

Usage:
${INIT_USAGE}
  wasms validate <graph-dir>...           Check every document (and evidence) against its JSON Schema
  wasms lint <graph-dir>... [options]     Validate and lint graphs (docs/lint-rules.md)
      --level error|mapped|scan-ready     Highest readiness level to report (default: scan-ready)
      --json                              Machine-readable output
      --secrets <file>                    Report any of these secret values (one per line) found in the graph
  wasms analyze <graph-dir>... [options]  Heuristic analysis rules (docs/analysis-rules.md)
      --rule <id>                         Only this rule (repeatable), e.g. --rule WASMS-A004
      --stale-after <days>                Evidence age reported by WASMS-A013 (default: 90)
      --suppressions <file>               Accepted results (default: <graph-dir>/.wasms/suppressions.json)
      --show-suppressed                   Also list suppressed results
      --strict                            Exit 1 when any result is not suppressed
      --json                              Machine-readable output
  wasms matrix <graph-dir>                Print the authorization matrix (State x Interaction)
  wasms materialize <graph-dir> <int_id> [obs_id] [--state <st_id>]
                                          Print the request template as JSON (docs/materialization.md)
  wasms index <graph-dir>                 Regenerate index.md (id -> name)
  wasms migrate <0.5-dir> <out-dir>       Convert a WASMS 0.5 graph to 0.6
  wasms new-id <type> [count]             Mint identifiers, e.g. wasms new-id interaction 3
  wasms rules                             List lint and analysis rules
  wasms serve <workspace> [--port <n>]    Serve the explorer over a folder of applications (127.0.0.1 only)
      --ui <dir>                          The built explorer (default: apps/explorer/dist in this repository)
      --editor <command>                  Command for "Open in editor" (default: $WASMS_EDITOR, then $EDITOR)
      --store <dir>                       Serve a store's applications too; with no <workspace>, the store is
                                          served alone ($WASMS_STORE, then .wasms/store). Edits are changesets.
      --app <slug>                        Serve only this application of the store (repeatable)
      --actor <name>                      Who the store's changesets name (default: the current user)
${STORE_USAGE}
${EVIDENCE_USAGE}
${IMPORT_USAGE}
${EXPORT_USAGE}
${VERIFY_USAGE}
${MCP_USAGE}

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
    const evidenceProblems: GraphProblem[] = [];
    const evidence = await loadEvidence(dir, evidenceProblems);
    for (const p of evidenceProblems) {
      console.log(`${dir}: ${p.message}`);
      errors++;
    }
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
    const evidence = await loadEvidence(dir, problems);
    for (const p of problems) graph.problems.push(p);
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

async function analyze(args: string[]): Promise<number> {
  const switches = new Set(["json", "strict", "show-suppressed"]);
  const set = new Set<string>();
  const rules: string[] = [];
  let staleAfterDays: number | undefined;
  let suppressionsFile: string | undefined;
  const dirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match) {
      dirs.push(arg);
      continue;
    }
    const name = match[1]!;
    if (switches.has(name) && match[2] === undefined) {
      set.add(name);
      continue;
    }
    if (!["rule", "stale-after", "suppressions"].includes(name)) fail(`unknown option ${arg}\n${USAGE}`);
    const value = match[2] ?? args[++i];
    if (!value) fail(`--${name} needs a value`);
    if (name === "rule") {
      if (!ANALYSIS_RULES[value]) fail(`unknown analysis rule ${value}; see wasms rules`);
      rules.push(value);
    } else if (name === "stale-after") {
      staleAfterDays = Number(value);
      if (!(staleAfterDays >= 0)) fail("--stale-after needs a number of days");
    } else suppressionsFile = value;
  }
  const [json, strict, showSuppressed] = ["json", "strict", "show-suppressed"].map((s) => set.has(s));
  if (!dirs.length) fail(USAGE);
  let status = 0;
  const all: unknown[] = [];
  for (const dir of dirs) {
    const { graph, problems } = await loadFolder(dir);
    const exchanges = await loadEvidence(dir, problems);
    // Files that cannot be read are left out of the analysis, so say which.
    for (const p of problems) console.error(`${dir}: ${p.message}`);
    const file = suppressionsFile ?? join(dir, ".wasms", "suppressions.json");
    let suppressions: ReturnType<typeof parseSuppressions> = [];
    try {
      suppressions = parseSuppressions(JSON.parse(await readFile(file, "utf8")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" || suppressionsFile) fail(`cannot read ${file}: ${(err as Error).message}`);
    }
    const results = analyzeGraph(graph, { exchanges, ...(rules.length ? { rules } : {}), ...(staleAfterDays !== undefined ? { staleAfterDays } : {}) });
    const { active, suppressed } = applySuppressions(results, suppressions);
    if (active.length && strict) status = 1;
    if (json) {
      all.push(...active.map((r) => ({ ...r, graph: dir, source: graph.sourceOf(r.id) ?? graph.sourceOf(graph.observation(r.id)?.interaction.id ?? "") })));
      if (showSuppressed) all.push(...suppressed.map((r) => ({ ...r, graph: dir, suppressed: true })));
      continue;
    }
    const where = (id: string) => join(dir, graph.sourceOf(id) ?? graph.sourceOf(graph.observation(id)?.interaction.id ?? "") ?? id);
    for (const r of active) console.log(`${r.confidence.padEnd(6)} ${r.rule} ${where(r.id)}${r.path ?? ""}: ${r.message}${r.suggestion ? ` (${r.suggestion})` : ""}`);
    if (showSuppressed) for (const r of suppressed) console.log(`suppressed ${r.rule} ${where(r.id)}: ${r.message}${r.suppression.reason ? ` [${r.suppression.reason}]` : ""}`);
    // With --rule, suppressions of the other rules were not checked.
    const stale = suppressions.filter((s) => (!rules.length || rules.includes(s.rule)) && !results.some((r) => r.key === s.key));
    console.log(`${dir}: ${active.length} result(s), ${suppressed.length} suppressed${stale.length ? `, ${stale.length} suppression(s) no longer match` : ""}`);
  }
  if (json) console.log(JSON.stringify(all, null, 2));
  return status;
}

async function matrix(dir: string): Promise<number> {
  const { graph } = await loadFolder(dir);
  const states = graph.states;
  const header = ["Interaction", ...states.map((s) => s.name)];
  let marked = 0;
  const rows = graph.authzMatrix().map(({ interaction, cells }) => {
    const iface = graph.interfaceOf(interaction);
    const applicable = new Set(iface ? graph.applicableStates(iface).map((s: State) => s.id) : []);
    const mismatches = accessMismatches(graph, interaction);
    return [
      interaction.name,
      ...states.map((s) => {
        const d = cells.get(s.id);
        // A cell whose Observations contradict the Interaction's intendedAccess.
        const mark = mismatches.some((m) => m.stateRef === s.id) ? " !" : "";
        if (mark) marked++;
        if (d) return d.map((x) => x ?? "?").join(",") + mark;
        return applicable.has(s.id) ? "UNTESTED" : "-";
      }),
    ];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join(" | ");
  console.log(line(header));
  console.log(widths.map((w) => "-".repeat(w)).join("-|-"));
  for (const r of rows) console.log(line(r));
  if (marked) console.log(`\n! ${marked} ${marked === 1 ? "cell contradicts" : "cells contradict"} the intended access of the Interaction (wasms analyze, WASMS-A017 and WASMS-A018).`);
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
    case "analyze":
      return analyze(args);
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
    case "init":
      return initCommand(args);
    case "serve":
      return serveCommand(args);
    case "store":
      return storeCommand(args);
    case "evidence":
      return evidenceCommand(args);
    case "import":
      return importCommand(args);
    case "export":
      return exportCommand(args, (s) => console.error(s));
    case "verify":
      return verifyCommand(args);
    case "mcp":
      return mcpCommand(args);
    case "rules":
      for (const [id, r] of Object.entries(LINT_RULES)) console.log(`${id}  ${r.level.padEnd(10)}  ${r.title}`);
      for (const [id, r] of Object.entries(ANALYSIS_RULES)) console.log(`${id}  ${r.confidence.padEnd(10)}  ${r.title}`);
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
