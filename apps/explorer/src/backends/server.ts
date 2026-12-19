import type { Exchange, Sourced, WasmsDocument } from "@wasms/core";
import type { AppDocuments, AppImport, AppSummary, WorkspaceBackend } from "./types";

/** What `wasms serve` reports about itself once signed in. */
export interface ServerSession {
  /** The workspace folder on disk. */
  root: string;
  /** The server holds one application folder rather than a folder of them. */
  single: boolean;
  /** An editor command is configured; otherwise "Open in editor" uses a vscode:// link. */
  editor: boolean;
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

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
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

const path = (slug: string) => `apps/${encodeURIComponent(slug)}`;

/** Applications in the folder `wasms serve` was started on (plan D1, F3). */
export class ServerBackend implements WorkspaceBackend {
  readonly kind = "server" as const;
  readonly label = "Workspace folder";
  readonly readOnly = false;

  listApps(): Promise<AppSummary[]> {
    return call("GET", "apps");
  }

  async loadApp(slug: string): Promise<AppDocuments> {
    const loaded = await call<{ summary: AppSummary; documents: Array<Sourced<WasmsDocument>>; evidence: string[] }>("GET", path(slug));
    return { summary: loaded.summary, documents: loaded.documents, evidence: loaded.evidence };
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

  async saveDocuments(slug: string, documents: WasmsDocument[]): Promise<void> {
    await call("PUT", `${path(slug)}/documents`, { documents });
  }

  async deleteDocuments(slug: string, ids: string[]): Promise<void> {
    await call("DELETE", `${path(slug)}/documents`, { ids });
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

  async openInEditor(slug: string, file: string): Promise<void> {
    const result = await call<{ opened?: boolean; url?: string }>("POST", `${path(slug)}/open`, { path: file });
    if (result.url) window.location.href = result.url;
  }

  /** Server-Sent Events for files changed by other programs; reports the changed paths. */
  watch(slug: string, onChange: (paths?: string[]) => void): () => void {
    const source = new EventSource(`/api/${path(slug)}/events`);
    source.addEventListener("change", (event) => {
      try {
        onChange((JSON.parse((event as MessageEvent<string>).data) as { paths: string[] }).paths);
      } catch {
        onChange();
      }
    });
    return () => source.close();
  }
}
