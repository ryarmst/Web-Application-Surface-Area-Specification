import { BrowserBackend } from "./browser";
import { BundledBackend } from "./bundled";
import { ServerBackend, servedLocally } from "./server";
import { StoreBackend } from "./store";
import type { AppImport, AppSummary, BackendKind, WorkspaceBackend } from "./types";

/**
 * Every backend available to this page. The hosted build has the bundled
 * examples and browser storage; `wasms serve` adds the server backend (E3).
 */
export class Workspace {
  readonly backends: WorkspaceBackend[];

  constructor(backends: WorkspaceBackend[]) {
    this.backends = backends;
  }

  backend(kind: BackendKind): WorkspaceBackend | undefined {
    return this.backends.find((b) => b.kind === kind);
  }

  /** The backend new applications are created in. */
  get writable(): WorkspaceBackend | undefined {
    return this.backends.find((b) => !b.readOnly && b.createApp && b.canCreate !== false);
  }

  /** Where new applications and copies go, in words: "the workspace folder", "the store" or "this browser". */
  get copyTarget(): string {
    const kind = this.writable?.kind;
    return kind === "server" ? "the workspace folder" : kind === "store" ? "the store" : "this browser";
  }

  /** Every application; where two backends hold the same slug, the earlier backend's is listed. */
  async listApps(): Promise<AppSummary[]> {
    // A server that cannot create applications (one folder, or chosen store applications) cannot copy examples in, so they would only be clutter.
    const local = this.backends.some((b) => b.kind === "server" || b.kind === "store");
    const shown = local && !this.writable ? this.backends.filter((b) => b.kind !== "bundled") : this.backends;
    const lists = await Promise.all(shown.map((b) => b.listApps().catch(() => [] as AppSummary[])));
    const seen = new Set<string>();
    return lists.flat().filter((a) => !seen.has(a.slug) && !!seen.add(a.slug));
  }

  /** The backend that holds an application. Slugs are unique across backends. */
  async locate(slug: string): Promise<WorkspaceBackend | undefined> {
    for (const b of this.backends) if ((await b.listApps().catch(() => [])).some((a) => a.slug === slug)) return b;
    return undefined;
  }

  async createApp(input: AppImport): Promise<AppSummary> {
    const target = this.writable;
    if (!target?.createApp) throw new Error("No writable storage is available.");
    const reserved = (await this.listApps()).map((a) => a.slug);
    return target.createApp(input, reserved);
  }
}

/**
 * Served by `wasms serve`: the workspace folder, the store (`--store`), then the bundled examples
 * (read-only, to copy from). Hosted: the examples and this browser's storage.
 */
export function defaultWorkspace(): Workspace {
  if (servedLocally()) return new Workspace([new ServerBackend(), new StoreBackend(), new BundledBackend()]);
  const backends: WorkspaceBackend[] = [new BundledBackend()];
  if (typeof indexedDB !== "undefined") backends.push(new BrowserBackend());
  return new Workspace(backends);
}
