import { BrowserBackend } from "./browser";
import { BundledBackend } from "./bundled";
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
    return this.backends.find((b) => !b.readOnly && b.createApp);
  }

  async listApps(): Promise<AppSummary[]> {
    const lists = await Promise.all(this.backends.map((b) => b.listApps().catch(() => [] as AppSummary[])));
    return lists.flat();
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

export function defaultWorkspace(): Workspace {
  const backends: WorkspaceBackend[] = [new BundledBackend()];
  if (typeof indexedDB !== "undefined") backends.push(new BrowserBackend());
  return new Workspace(backends);
}
