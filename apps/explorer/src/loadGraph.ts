import { resolveApplicationGraph, type WasmsApplication } from "./model";

const modules = import.meta.glob("../../../examples/simple-spa/**/*.json", {
  eager: true,
  import: "default",
});

export function loadBundledExample(): WasmsApplication {
  return resolveApplicationGraph(Object.values(modules));
}

export async function loadGraphFromFiles(files: FileList | File[]): Promise<WasmsApplication> {
  const documents: unknown[] = [];
  for (const file of Array.from(files)) {
    if (!file.name.endsWith(".json")) continue;
    documents.push(JSON.parse(await file.text()));
  }
  return resolveApplicationGraph(documents);
}
