import { evidencePathFor, exportOrder, exportPathFor, renderIndex, type Graph, type WasmsDocument } from "@wasms/core";
import { strToU8, zipSync } from "fflate";
import type { WorkspaceBackend } from "../backends/types";

const json = (value: unknown) => strToU8(`${JSON.stringify(value, null, 2)}\n`);

/**
 * An application as a zip of the export folder layout (plan D2): one file per
 * document, index.md, stored exchanges under evidence/ and wire records under
 * wire/, all inside a folder named after the application. `wasms validate`
 * and the explorer's folder import read it back.
 */
export async function exportZip(graph: Graph, backend: WorkspaceBackend, slug: string, evidence: string[]): Promise<{ blob: Blob; files: string[] }> {
  const files: Record<string, Uint8Array> = {};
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
  return { blob: new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), files: Object.keys(files) };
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
