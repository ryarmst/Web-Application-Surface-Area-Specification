import { modelFrom, type LoadedModel } from "./model";

const modules = import.meta.glob("../../../examples/*/**/*.json", { eager: true, import: "default" });

/** The bundled examples, keyed by folder name. Evidence files are skipped by modelFrom. */
export const bundledExamples: Record<string, unknown[]> = {};
for (const [path, doc] of Object.entries(modules)) {
  const name = path.split("/examples/")[1]!.split("/")[0]!;
  (bundledExamples[name] ??= []).push(doc);
}

export function loadBundledExample(name = "simple-spa"): LoadedModel {
  return modelFrom(name, bundledExamples[name] ?? []);
}

export async function loadGraphFromFiles(files: FileList | File[]): Promise<LoadedModel> {
  const documents: unknown[] = [];
  for (const file of Array.from(files)) {
    if (!file.name.endsWith(".json")) continue;
    documents.push(JSON.parse(await file.text()));
  }
  return modelFrom(`${documents.length} local files`, documents);
}
