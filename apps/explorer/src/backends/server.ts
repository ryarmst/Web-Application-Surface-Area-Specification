import type { Exchange, GraphProblem, Sourced, Suppression, WasmsDocument } from "@wasms/core";
import { StaleSaveError, type AppDocuments, type AppImport, type AppSummary, type FileRead, type SaveChange, type WorkspaceBackend } from "./types";

/** What `wasms serve` reports about itself once signed in. */
export interface ServerSession {
  /** The workspace folder on disk; absent when the server holds only a store. */
  root?: string;
  /** The server holds one application folder rather than a folder of them. */
  single: boolean;
  /** An editor command is configured; otherwise "Open in editor" uses a vscode:// link. */
  editor: boolean;
  /** The store served with `--store`, and the applications it was limited to with `--app`. */
  store?: { location: string; apps?: string[] };
}

/** An error the server returned, with its message. */
export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** True when this page was served by `wasms serve` (it adds a meta tag to index.html). */
export function servedLocally(): boolean {
  return typeof document !== "undefined" && !!document.querySelector('meta[name="wasms-server"]');
}

/** Calls the `wasms serve` API at /api/<path>; rejects with a ServerError for an error status. */
export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string; details?: unknown };
  if (!res.ok) throw new ServerError(res.status, data.error ?? `${res.status} ${res.statusText}`, data.details);
  return data as T;
}

let session: ServerSession | undefined;

/**
 * Exchanges the one-time token in the address (`#auth=…`, plan F4) for a session
 * cookie and removes it from the address bar and history. On a reload, the cookie
 * is already set. Rejects when there is neither.
 */
export async function signIn(): Promise<ServerSession> {
  const match = /^#auth=([\w-]+)/.exec(window.location.hash);
  if (match) {
    // Removed before the request, so the token is not left in the address or history if the page is closed.
    history.replaceState(null, "", window.location.pathname + window.location.search);
    session = await call<ServerSession>("POST", "session", { token: match[1] });
  } else session = await call<ServerSession>("GET", "session");
  return session;
}

export const serverSession = () => session;

let leaving = false;
/** True while the page hands a link to another program, which must not trigger the unsaved-changes warning. */
export const launchingExternal = () => leaving;

/** Opens a link handled by another program (vscode://) without leaving the page or warning about unsaved changes. */
function launch(url: string) {
  leaving = true;
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener noreferrer";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => (leaving = false), 1000);
}

/** Sends a save to an application at `app`; one refused because a document changed meanwhile rejects with StaleSaveError. */
export async function postChange(app: string, change: SaveChange & { message?: string }): Promise<void> {
  try {
    await call("POST", `${app}/changes`, change);
  } catch (err) {
    if (err instanceof ServerError && err.status === 409) throw new StaleSaveError(err.message);
    throw err;
  }
}

const path = (slug: string) => `apps/${encodeURIComponent(slug)}`;

/** Applications in the folder `wasms serve` was started on (plan D1, F3). */
export class ServerBackend implements WorkspaceBackend {
  readonly kind = "server" as const;
  readonly label = "Workspace folder";
  readonly readOnly = false;

  /** A server started on one application folder, or with no folder (only a store), cannot create folders. */
  get canCreate(): boolean {
    const s = serverSession();
    return !s || (!!s.root && !s.single);
  }

  listApps(): Promise<AppSummary[]> {
    return call("GET", "apps");
  }

  async loadApp(slug: string): Promise<AppDocuments> {
    const loaded = await call<{ summary: AppSummary; documents: Array<Sourced<WasmsDocument>>; evidence: string[]; problems?: GraphProblem[] }>("GET", path(slug));
    return { summary: loaded.summary, documents: loaded.documents, evidence: loaded.evidence, problems: loaded.problems ?? [] };
  }

  readFiles(slug: string, paths: string[]): Promise<{ files: FileRead[]; summary?: AppSummary }> {
    return call("GET", `${path(slug)}/files?${paths.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`);
  }

  createApp(input: AppImport, reserved?: Iterable<string>): Promise<AppSummary> {
    return call("POST", "apps", { ...input, reserved: reserved ? [...reserved] : [] });
  }

  renameApp(slug: string, name: string): Promise<AppSummary> {
    return call("PATCH", path(slug), { name });
  }

  async deleteApp(slug: string): Promise<void> {
    await call("DELETE", path(slug));
  }

  saveChanges(slug: string, change: SaveChange): Promise<void> {
    return postChange(path(slug), change);
  }

  saveDocuments(slug: string, documents: WasmsDocument[]): Promise<void> {
    return this.saveChanges(slug, { put: documents, delete: [] });
  }

  deleteDocuments(slug: string, ids: string[]): Promise<void> {
    return this.saveChanges(slug, { put: [], delete: ids });
  }

  listEvidence(slug: string): Promise<string[]> {
    return call("GET", `${path(slug)}/evidence`);
  }

  async getExchange(slug: string, hash: string): Promise<Exchange | undefined> {
    try {
      return await call<Exchange>("GET", `${path(slug)}/evidence/${encodeURIComponent(hash)}`);
    } catch (err) {
      if (err instanceof ServerError && err.status === 404) return undefined;
      throw err;
    }
  }

  async saveExchange(slug: string, exchange: Exchange): Promise<void> {
    await call("POST", `${path(slug)}/evidence`, exchange);
  }

  async getWire(slug: string, wireRef: string): Promise<Record<string, unknown> | undefined> {
    try {
      return await call<Record<string, unknown>>("GET", `${path(slug)}/wire/${encodeURIComponent(wireRef)}`);
    } catch (err) {
      if (err instanceof ServerError && err.status === 404) return undefined;
      throw err;
    }
  }

  async getSuppressions(slug: string): Promise<Suppression[]> {
    return (await call<{ suppressions: Suppression[] }>("GET", `${path(slug)}/suppressions`)).suppressions;
  }

  async saveSuppressions(slug: string, suppressions: Suppression[]): Promise<void> {
    await call("PUT", `${path(slug)}/suppressions`, { suppressions });
  }

  async openInEditor(slug: string, file: string): Promise<void> {
    const result = await call<{ opened?: boolean; url?: string }>("POST", `${path(slug)}/open`, { path: file });
    if (result.url) launch(result.url);
  }

  /** Server-Sent Events for files changed by other programs; reports the changed paths. */
  watch(slug: string, onChange: (paths?: string[]) => void, onLost?: (message: string) => void): () => void {
    return watchEvents(`/api/${path(slug)}/events`, onChange, onLost);
  }
}

/** Follows a `wasms serve` event stream: `change` events, with the changed paths when the server knows them. */
export function watchEvents(url: string, onChange: (paths?: string[]) => void, onLost?: (message: string) => void): () => void {
  const source = new EventSource(url);
  // EventSource retries a dropped connection by itself; once it gives up, or the session is
  // gone (the server restarted), say so rather than going quiet.
  source.addEventListener("error", () => {
    void call("GET", "session").then(
      () => {
        if (source.readyState === EventSource.CLOSED) onLost?.("Stopped following changes on disk. Reload the page to follow them again.");
      },
      (err: unknown) => {
        source.close();
        onLost?.(err instanceof ServerError && err.status === 401 ? "wasms serve was restarted or this browser is signed out: open the address it printed." : "Lost the connection to wasms serve. Is it still running?");
      },
    );
  });
  source.addEventListener("change", (event) => {
    try {
      onChange((JSON.parse((event as MessageEvent<string>).data) as { paths?: string[] }).paths);
    } catch {
      onChange();
    }
  });
  return () => source.close();
}
