import type { Exchange, Sourced, Suppression, WasmsDocument } from "@wasms/core";
import { call, postChange, ServerError, serverSession, watchEvents } from "./server";
import type { AppDocuments, AppImport, AppSummary, ChangeDetail, ChangesetInfo, ChangesetResult, ChangesetStatus, Decision, RevisionInfo, SaveChange, WorkspaceBackend } from "./types";

const path = (slug: string) => `store/apps/${encodeURIComponent(slug)}`;

/**
 * Applications in a WASMS store, served by `wasms serve --store` (M5 S2). Every save
 * is one changeset with source `explorer`, so each document has a history, and
 * changesets queued for review (`wasms import --pending`) can be accepted or rejected.
 */
export class StoreBackend implements WorkspaceBackend {
  readonly kind = "store" as const;
  readonly label = "Store";
  readonly readOnly = false;

  /** A server limited to some of the store's applications (`--app`) cannot create others. */
  get canCreate(): boolean {
    const s = serverSession();
    return !!s?.store && !s.store.apps;
  }

  async listApps(): Promise<AppSummary[]> {
    // Without a store the server answers 404, and the backend holds nothing.
    if (!serverSession()?.store) return [];
    return call("GET", "store/apps");
  }

  async loadApp(slug: string): Promise<AppDocuments> {
    const loaded = await call<{ summary: AppSummary; documents: Array<Sourced<WasmsDocument>>; evidence: string[] }>("GET", path(slug));
    return { summary: loaded.summary, documents: loaded.documents, evidence: loaded.evidence, problems: [] };
  }

  createApp(input: AppImport, reserved?: Iterable<string>): Promise<AppSummary> {
    return call("POST", "store/apps", { ...input, reserved: reserved ? [...reserved] : [] });
  }

  renameApp(slug: string, name: string): Promise<AppSummary> {
    return call("PATCH", path(slug), { name });
  }

  async deleteApp(slug: string): Promise<void> {
    await call("DELETE", path(slug));
  }

  saveChanges(slug: string, change: SaveChange, message?: string): Promise<void> {
    return postChange(path(slug), { ...change, ...(message && { message }) });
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

  /** Writes by other programs (an import, the CLI) are reported without paths: the whole application reloads. */
  watch(slug: string, onChange: (paths?: string[]) => void, onLost?: (message: string) => void): () => void {
    return watchEvents(`/api/${path(slug)}/events`, onChange, onLost);
  }

  history(slug: string, id: string): Promise<RevisionInfo[]> {
    return call("GET", `${path(slug)}/history/${encodeURIComponent(id)}`);
  }

  listChangesets(slug: string, status?: ChangesetStatus): Promise<ChangesetInfo[]> {
    return call("GET", `${path(slug)}/changesets${status ? `?status=${status}` : ""}`);
  }

  getChangeset(slug: string, id: string): Promise<{ changeset: ChangesetInfo; changes: ChangeDetail[] }> {
    return call("GET", `${path(slug)}/changesets/${encodeURIComponent(id)}`);
  }

  acceptChangeset(slug: string, id: string, force = false): Promise<ChangesetResult> {
    return call("POST", `${path(slug)}/changesets/${encodeURIComponent(id)}/accept`, { force });
  }

  rejectChangeset(slug: string, id: string): Promise<ChangesetResult> {
    return call("POST", `${path(slug)}/changesets/${encodeURIComponent(id)}/reject`, {});
  }

  decideChangeset(slug: string, id: string, decision: Decision, force = false): Promise<ChangesetResult> {
    return call("POST", `${path(slug)}/changesets/${encodeURIComponent(id)}/decide`, { ...decision, force });
  }

  revertChangeset(slug: string, id: string, force = false): Promise<ChangesetResult> {
    return call("POST", `${path(slug)}/changesets/${encodeURIComponent(id)}/revert`, { force });
  }
}
