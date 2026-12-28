import { evidencePathFor, exportOrder, exportPathFor, renderIndex, type Graph, type WasmsDocument } from "@wasms/core";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { WorkspaceBackend } from "../backends/types";

const json = (value: unknown) => strToU8(`${JSON.stringify(value, null, 2)}\n`);

/** What an export needs of one application. */
export interface ExportSource {
  graph: Graph;
  backend: WorkspaceBackend;
  slug: string;
  evidence: string[];
}

/**
 * Applications as a zip of the export folder layout (plan D2): one file per
 * document, index.md, stored exchanges under evidence/ and wire records under
 * wire/, inside a folder named after each application. `wasms validate`
 * and the explorer's imports read it back.
 */
export async function exportZip(sources: ExportSource[]): Promise<{ blob: Blob; files: string[] }> {
  const files: Record<string, Uint8Array> = {};
  for (const source of sources) await addApp(files, source);
  return { blob: new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), files: Object.keys(files) };
}

async function addApp(files: Record<string, Uint8Array>, { graph, backend, slug, evidence }: ExportSource): Promise<void> {
  for (const [id, { doc }] of graph.documents) files[`${slug}/${exportPathFor(id)}`] = json(exportOrder(doc as WasmsDocument));
  files[`${slug}/index.md`] = strToU8(renderIndex(graph));
  const wireRefs = new Set<string>();
  for (const hash of evidence) {
    const exchange = await backend.getExchange(slug, hash);
    if (!exchange) continue;
    files[`${slug}/${evidencePathFor(exchange)}`] = json(exchange);
    if (exchange.wireRef) wireRefs.add(exchange.wireRef);
  }
  for (const ref of wireRefs) {
    const wire = await backend.getWire(slug, ref);
    if (wire) files[`${slug}/wire/${ref.slice("sha256:".length)}.json`] = json(wire);
  }
  // Suppressions travel with the application, where `wasms analyze` and an import read them.
  const suppressions = (await backend.getSuppressions?.(slug)) ?? [];
  if (suppressions.length) files[`${slug}/.wasms/suppressions.json`] = json({ suppressions });
}

/** The JSON files of a zip, for import. Skips the resource forks macOS adds. */
export function readZip(name: string, bytes: Uint8Array): Array<{ path: string; json: unknown }> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, { filter: (f) => f.name.endsWith(".json") && !/(^|\/)(__MACOSX\/|\._)/.test(f.name) });
  } catch {
    throw new Error(`${name} is not a readable zip file.`);
  }
  return Object.entries(entries).map(([path, data]) => {
    try {
      return { path, json: JSON.parse(strFromU8(data)) as unknown };
    } catch {
      throw new Error(`${path} in ${name} is not valid JSON.`);
    }
  });
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
