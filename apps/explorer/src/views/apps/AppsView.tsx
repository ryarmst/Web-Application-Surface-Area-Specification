import { useRef, useState } from "react";
import { serverSession } from "../../backends/server";
import { exportApps } from "../../actions/commands";
import { splitApplications, type AppSummary } from "../../backends/types";
import { notify } from "../../actions/notice";
import { appHref, navigate } from "../../routing";
import { useExplorer } from "../../store/explorer";

async function readFiles(files: FileList): Promise<Array<{ path: string; json: unknown }>> {
  const out: Array<{ path: string; json: unknown }> = [];
  for (const file of Array.from(files)) {
    const folderPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    // A zip is opened when chosen itself, not when it happens to lie in a chosen folder.
    if (!folderPath && /\.zip$/i.test(file.name)) {
      const { readZip } = await import("../../export/zip");
      for (const f of readZip(file.name, new Uint8Array(await file.arrayBuffer()))) out.push(f);
      continue;
    }
    if (!file.name.endsWith(".json")) continue;
    const path = folderPath || file.name;
    try {
      out.push({ path, json: JSON.parse(await file.text()) });
    } catch {
      throw new Error(`${path} is not valid JSON.`);
    }
  }
  return out;
}

const BACKEND_LABEL: Record<AppSummary["backend"], string> = { browser: "This browser", server: "Workspace folder", store: "Store", bundled: "Template" };

/**
 * Application management (plans E0 and E3): list applications with their
 * counts, import files, copy, rename and delete. Under `wasms serve` they are
 * folders in the workspace; otherwise they are kept in browser storage.
 */
export function AppsView() {
  const apps = useExplorer((s) => s.apps);
  const workspace = useExplorer((s) => s.workspace);
  const importFiles = useExplorer((s) => s.importFiles);
  const copyApp = useExplorer((s) => s.copyApp);
  const renameApp = useExplorer((s) => s.renameApp);
  const deleteApp = useExplorer((s) => s.deleteApp);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string }>();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const writable = workspace.writable;
  const session = serverSession();
  const onServer = writable?.kind === "server";
  const where = workspace.copyTarget;
  const own = apps.filter((a) => a.backend !== "bundled");

  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await work();
      if (text) setMessage({ kind: "ok", text });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const onFiles = (files: FileList | null) => {
    if (!files?.length) return;
    void run(async () => {
      const imported: AppSummary[] = [];
      for (const group of splitApplications(await readFiles(files))) {
        try {
          imported.push(await importFiles(group));
        } catch (err) {
          if (!imported.length) throw err;
          throw new Error(`Imported ${imported.map((a) => a.name).join(", ")}, then stopped: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const total = (key: "documents" | "evidence") => imported.reduce((n, a) => n + a.counts[key], 0);
      return `Imported ${imported.map((a) => a.name).join(", ")}: ${total("documents")} documents, ${total("evidence")} exchanges.`;
    });
  };

  return (
    <section className="page apps-page" aria-label="Applications">
      <header className="page-header">
        <h1>Applications</h1>
        <div className="actions">
          <button className="btn primary" disabled={!writable || busy} onClick={() => folderInput.current?.click()}>
            Import folder
          </button>
          <button className="btn" disabled={!writable || busy} onClick={() => filesInput.current?.click()}>
            Import zip or files
          </button>
          <button
            className="btn"
            disabled={!own.length || busy}
            title={own.length ? "Download every application except templates as one zip" : "No applications of your own to export"}
            onClick={() => void run(() => exportApps(own, `wasms-applications-${new Date().toLocaleDateString("en-CA")}`))}
          >
            Export all
          </button>
          <input ref={folderInput} type="file" hidden multiple {...{ webkitdirectory: "" }} onChange={(e) => {
              void onFiles(e.target.files);
              // Clear, so choosing the same folder again still fires a change.
              e.target.value = "";
            }}
            data-testid="import-folder"
          />
          <input ref={filesInput} type="file" hidden multiple accept="application/json,.json,application/zip,.zip" onChange={(e) => {
              void onFiles(e.target.files);
              e.target.value = "";
            }}
            data-testid="import-files"
          />
        </div>
      </header>
      <p className="page-note">
        {session?.store && (
          <>
            Applications in the store at <code className="mono">{session.store.location}</code> keep every save as a changeset: each object's history is in the Inspector, and changesets waiting for review are under Changes.
            {session.store.apps && ` This server shows only ${session.store.apps.join(", ")} from the store, so it cannot create or delete applications there.`}{" "}
          </>
        )}
        {onServer ? (
          <>
            Applications are folders in <code className="mono">{session?.root}</code>. Saving writes their JSON files, and files changed by other programs reload here. Imports and copies become new folders.
            {session?.single && " This server was started on one application folder, so it cannot create others: serve the folder above it to manage several."}
          </>
        ) : session?.store ? (
          session.store.apps ? null : "Imports and copies become new applications in the store."
        ) : writable ? (
          "Imported applications are kept in this browser's storage and are not uploaded anywhere. Import an exported zip, an export folder (application.json and one folder per object type) or individual JSON files."
        ) : (
          "This page cannot store applications: browser storage is unavailable."
        )}{" "}
        Exports include captured requests and responses, which may contain credentials.
      </p>
      {message && (
        <p className={`notice ${message.kind === "error" ? "error" : "ok"}`} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      )}
      <table className="data-table apps-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Stored in</th>
            <th scope="col" className="num">Documents</th>
            <th scope="col" className="num">Interactions</th>
            <th scope="col" className="num">States</th>
            <th scope="col" className="num">Findings</th>
            <th scope="col" className="num">Exchanges</th>
            <th scope="col">Updated</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <tr key={a.slug} data-slug={a.slug}>
              <td>
                {renaming === a.slug ? (
                  <form
                    className="inline-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
                      if (name) void run(async () => renameApp(a.slug, name)).then(() => setRenaming(undefined));
                    }}
                  >
                    <input name="name" defaultValue={a.name} aria-label="New name" autoFocus onKeyDown={(e) => e.key === "Escape" && setRenaming(undefined)} />
                    <button className="btn small" type="submit">
                      Save
                    </button>
                  </form>
                ) : (
                  <a href={appHref(a.slug, "surface")}>{a.name}</a>
                )}
                <small className="mono muted block">{a.slug}</small>
              </td>
              <td className="muted" title={a.path}>
                {BACKEND_LABEL[a.backend]}
              </td>
              <td className="num">{a.counts.documents}</td>
              <td className="num">{a.counts.interactions}</td>
              <td className="num">{a.counts.states}</td>
              <td className="num">{a.counts.findings}</td>
              <td className="num">{a.counts.evidence}</td>
              <td className="muted mono">{a.updatedAt ? a.updatedAt.slice(0, 16).replace("T", " ") : "—"}</td>
              <td className="row-actions">
                <div>
                  <button className="btn small" onClick={() => navigate(appHref(a.slug, "surface"))}>
                    Open
                  </button>
                  {writable && (
                    <button
                      className="btn small"
                      disabled={busy}
                      title={`Make an editable copy in ${where}`}
                      onClick={() => void run(async () => `Copied to ${(await copyApp(a.slug)).name}.`)}
                    >
                      Copy
                    </button>
                  )}
                  <button className="btn small" disabled={busy} title="Download as a zip" onClick={() => void run(() => exportApps([a], a.slug))}>
                    Export
                  </button>
                  {a.backend === "server" && (
                    <button
                      className="btn small"
                      title={a.path ? `Open ${a.path} in your editor` : "Open the folder in your editor"}
                      onClick={() => {
                        const backend = workspace.backend("server");
                        void backend?.openInEditor?.(a.slug, ".").catch((err: unknown) => notify(err instanceof Error ? err.message : String(err)));
                      }}
                    >
                      Open folder
                    </button>
                  )}
                  {!a.readOnly && (
                    <>
                      <button className="btn small" disabled={busy} onClick={() => setRenaming(a.slug)}>
                        Rename
                      </button>
                      {(a.backend === "store" ? !session?.store?.apps : !session?.single) && (
                        <button
                          className="btn small danger"
                          disabled={busy}
                          onClick={() => {
                            const question =
                              a.backend === "server"
                                ? `Delete ${a.name}? Its folder is moved to .wasms/trash in the workspace, where you can restore it.`
                                : a.backend === "store"
                                  ? `Delete ${a.name} from the store? Its current state is exported to the store's trash folder, where wasms store import can bring it back; its history is deleted.`
                                  : `Delete ${a.name} from this browser? This cannot be undone.`;
                            if (window.confirm(question)) void run(async () => {
                                await deleteApp(a.slug);
                                return a.backend === "server" ? `Moved ${a.name} to .wasms/trash.` : a.backend === "store" ? `Deleted ${a.name} from the store; its current state is in the store's trash folder.` : `Deleted ${a.name}.`;
                              });
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
