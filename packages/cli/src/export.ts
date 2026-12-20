// `wasms export openapi`: a store application or a folder as an OpenAPI 3.1 document (one-way, lossy; F24).
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Graph } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";
import { exportOpenApi } from "@wasms/import";
import { SqliteStore, StoreError } from "@wasms/store";
import { stringify } from "yaml";

export const EXPORT_USAGE = `  wasms export openapi <folder> | --app <slug> [--store <dir>] [--out <file>]
                                          Write the REST Interactions as an OpenAPI 3.1 document (JSON, or YAML
                                          when --out ends in .yaml or .yml; stdout without --out) and list what
                                          OpenAPI has no place for`;

const VALUED = new Set(["--app", "--store", "--out"]);

export async function exportCommand(args: string[], log: (s: string) => void = console.log, out: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  const [format, ...rest] = args;
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (VALUED.has(a) && rest[i + 1] !== undefined) flags.set(a, rest[++i]!);
    else {
      log(`Usage:\n${EXPORT_USAGE}`);
      return 2;
    }
  }
  const slug = flags.get("--app");
  if (format !== "openapi" || positional.length > 1 || (!positional.length && !slug) || (positional.length && slug)) {
    log(`Usage:\n${EXPORT_USAGE}`);
    return 2;
  }
  let graph: Graph;
  try {
    if (slug) {
      const store = await SqliteStore.open(resolve(flags.get("--store") ?? process.env.WASMS_STORE ?? ".wasms/store"), { create: false });
      try {
        graph = new Graph((await store.listDocuments(slug)).map((d) => d.document));
      } finally {
        await store.close();
      }
    } else {
      const { graph: g, problems } = await loadFolder(positional[0]!);
      if (!g.application) {
        log(`${positional[0]} holds no application.json.`);
        return 1;
      }
      for (const p of [...problems, ...g.problems]) log(`warning: ${p.source ?? ""} ${p.message}`);
      graph = g;
    }
  } catch (err) {
    if (err instanceof StoreError) {
      log(err.message);
      return 1;
    }
    throw err;
  }
  const { document, report } = exportOpenApi(graph);
  const file = flags.get("--out");
  const text = file && /\.ya?ml$/i.test(file) ? stringify(document, { lineWidth: 0 }) : `${JSON.stringify(document, null, 2)}\n`;
  // The report goes to the log; the document to the file, or to stdout without one.
  if (file) await writeFile(file, text);
  else out(text);
  log(`${report.operations} operation${report.operations === 1 ? "" : "s"}${file ? ` written to ${file}` : ""}`);
  for (const l of report.leftOut) log(`left out: ${l.name ? `${l.name} (${l.id}): ` : l.id ? `${l.id}: ` : ""}${l.reason}`);
  return 0;
}
