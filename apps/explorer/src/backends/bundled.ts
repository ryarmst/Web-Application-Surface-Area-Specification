import type { Exchange, Sourced, WasmsDocument } from "@wasms/core";
import { countDocuments, type AppDocuments, type AppSummary, type WorkspaceBackend } from "./types";

// Model documents are bundled with the page; evidence files become separate
// chunks that load only when a view asks for one.
const documentModules = import.meta.glob(["../../../../examples/*/**/*.json", "!../../../../examples/*/evidence/**", "!../../../../examples/*/wire/**"], {
  eager: true,
  import: "default",
});
const evidenceModules = import.meta.glob("../../../../examples/*/evidence/*.json", { import: "default" });
const wireModules = import.meta.glob("../../../../examples/*/wire/*.json", { import: "default" });

const folderOf = (path: string) => path.split("/examples/")[1]!.split("/")[0]!;
const relativeOf = (path: string) => path.split("/examples/")[1]!.split("/").slice(1).join("/");
const hexOf = (path: string) => path.slice(path.lastIndexOf("/") + 1, -".json".length);

interface BundledApp {
  documents: Array<Sourced<WasmsDocument>>;
  evidence: Map<string, () => Promise<unknown>>;
  wires: Map<string, () => Promise<unknown>>;
}

function index(): Map<string, BundledApp> {
  const apps = new Map<string, BundledApp>();
  const app = (slug: string) => apps.get(slug) ?? apps.set(slug, { documents: [], evidence: new Map(), wires: new Map() }).get(slug)!;
  for (const [path, doc] of Object.entries(documentModules)) {
    if (doc && typeof doc === "object" && typeof (doc as { id?: unknown }).id === "string") {
      app(folderOf(path)).documents.push({ doc: doc as WasmsDocument, source: relativeOf(path) });
    }
  }
  for (const [path, load] of Object.entries(evidenceModules)) app(folderOf(path)).evidence.set(`sha256:${hexOf(path)}`, load);
  for (const [path, load] of Object.entries(wireModules)) app(folderOf(path)).wires.set(`sha256:${hexOf(path)}`, load);
  return apps;
}

/** The examples shipped with the explorer. Read-only. */
export class BundledBackend implements WorkspaceBackend {
  readonly kind = "bundled" as const;
  readonly label = "Bundled examples";
  readonly readOnly = true;
  readonly #apps: Map<string, BundledApp>;

  constructor(apps: Map<string, BundledApp> = index()) {
    this.#apps = apps;
  }

  #summary(slug: string, app: BundledApp): AppSummary {
    const application = app.documents.find((d) => d.doc.id.startsWith("app_"))?.doc;
    return {
      slug,
      name: application?.name ?? slug,
      backend: "bundled",
      readOnly: true,
      counts: countDocuments(
        app.documents.map((d) => d.doc),
        app.evidence.size,
      ),
    };
  }

  #app(slug: string): BundledApp {
    const app = this.#apps.get(slug);
    if (!app) throw new Error(`No bundled example named ${slug}`);
    return app;
  }

  async listApps(): Promise<AppSummary[]> {
    return [...this.#apps].map(([slug, app]) => this.#summary(slug, app)).sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async loadApp(slug: string): Promise<AppDocuments> {
    const app = this.#app(slug);
    return { summary: this.#summary(slug, app), documents: app.documents, evidence: [...app.evidence.keys()] };
  }

  async listEvidence(slug: string): Promise<string[]> {
    return [...this.#app(slug).evidence.keys()];
  }

  async getExchange(slug: string, hash: string): Promise<Exchange | undefined> {
    const load = this.#app(slug).evidence.get(hash);
    return load ? ((await load()) as Exchange) : undefined;
  }

  async getWire(slug: string, wireRef: string): Promise<Record<string, unknown> | undefined> {
    const load = this.#app(slug).wires.get(wireRef);
    return load ? ((await load()) as Record<string, unknown>) : undefined;
  }
}
