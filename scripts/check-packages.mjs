// Packs every @wasms package as `npm publish` would, installs them in an empty project outside this
// repository, and uses them there. Inside the repository, imports work through the workspace links
// even if a package leaves its compiled code out. Run `npm run build` first.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const packages = readdirSync(join(root, "packages")).map((dir) => read(join(root, "packages", dir, "package.json")));
const version = new Map(packages.map((p) => [p.name, p.version]));
const problems = [];

// Packages of different versions may not fit together, so each names the exact version it needs.
for (const p of packages) {
  for (const [name, range] of Object.entries(p.dependencies ?? {})) {
    if (version.has(name) && range !== version.get(name)) problems.push(`${p.name} needs ${name} "${range}", not "${version.get(name)}"`);
  }
}

const project = mkdtempSync(join(tmpdir(), "wasms-packages-"));
const run = (command, args, cwd = project, input = "") =>
  execFileSync(command, args, { cwd, input, encoding: "utf8", stdio: "pipe", timeout: 60_000, shell: process.platform === "win32" });
try {
  const packed = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", project, ...packages.flatMap((p) => ["-w", p.name])], root));
  for (const { name, files } of Object.values(packed)) {
    const extra = files.map((f) => f.path).filter((f) => !/^(package\.json$|README|LICENSE|bin\/wasms\.js$|dist\/.*\.(js|d\.ts)$)/.test(f) || /\.(test|fixtures)\./.test(f));
    if (extra.length) problems.push(`${name} contains files it doesn't need: ${extra.join(", ")}`);
  }

  writeFileSync(join(project, "package.json"), JSON.stringify({ private: true, type: "module" }));
  run("npm", ["install", "--no-audit", "--no-fund", "--prefer-offline", ...Object.values(packed).map((p) => `./${p.filename}`)]);

  const entries = packages.flatMap((p) => Object.keys(p.exports ?? {}).map((entry) => p.name + entry.slice(1)));
  for (const entry of entries) {
    try {
      run(process.execPath, ["--input-type=module", "-e", `if (!Object.keys(await import(${JSON.stringify(entry)})).length) throw new Error("no exports")`]);
    } catch (e) {
      problems.push(`import "${entry}" fails: ${/^\w*Error.*$/m.exec(e.stderr)?.[0] ?? e.message}`);
    }
  }

  // The command as `npx wasms` starts it, with one use of each package that it depends on.
  const wasms = (what, args, expected, input = "") => {
    try {
      const output = run(join(project, "node_modules", ".bin", "wasms"), args, project, input);
      if (!output.includes(expected)) problems.push(`wasms ${what} doesn't print "${expected}": ${output.slice(0, 200)}`);
    } catch (e) {
      problems.push(`wasms ${what} fails: ${/^\w*Error.*$/m.exec(e.stderr)?.[0] ?? e.message}`);
    }
  };
  cpSync(join(root, "examples"), join(project, "examples"), { recursive: true });
  const examples = readdirSync(join(project, "examples"), { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const { name } of examples) wasms(`validate ${name}`, ["validate", join("examples", name)], "");
  const spa = join("examples", "simple-spa");
  const interaction = readdirSync(join(project, spa, "interactions")).find((f) => f.endsWith(".json")).replace(".json", "");
  wasms("materialize", ["materialize", spa, interaction], interaction);
  wasms("store init", ["store", "init", "--store", "store"], "");
  wasms("store import", ["store", "import", spa, "--store", "store"], "");
  wasms("store list", ["store", "list", "--store", "store"], "simple-spa");
  wasms("export openapi", ["export", "openapi", spa], '"openapi"');
  const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } } };
  wasms("mcp", ["mcp", spa], '"serverInfo"', JSON.stringify(hello) + "\n");
  console.log(`Checked ${packages.length} packages, ${entries.length} imports and the wasms command in an empty project.`);
} finally {
  rmSync(project, { recursive: true, force: true });
}
if (problems.length) {
  console.error(problems.map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
