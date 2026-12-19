import { Graph } from "@wasms/core";
import { BundledBackend } from "../backends/bundled";

/** The simple-spa example as a Graph, loaded the way the app loads it. */
export async function simpleSpa(): Promise<Graph> {
  const app = await new BundledBackend().loadApp("simple-spa");
  return new Graph(app.documents.map((d) => d.doc));
}
