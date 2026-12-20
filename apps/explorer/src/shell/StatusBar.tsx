import { useNotice } from "../actions/notice";
import { useExplorer } from "../store/explorer";
import { activeAnalysis } from "../validation/active";

export function StatusBar() {
  const app = useExplorer((s) => s.app);
  const appStatus = useExplorer((s) => s.appStatus);
  const validation = useExplorer((s) => s.validation);
  const unsaved = useExplorer((s) => s.unsaved.size);
  const suppressions = useExplorer((s) => s.suppressions);
  const evidenceCheck = useExplorer((s) => s.evidenceCheck);
  const notice = useNotice();
  if (!app) {
    return (
      <footer className="statusbar" aria-label="Status">
        <span>{appStatus === "loading" ? "Loading…" : "No application open"}</span>
      </footer>
    );
  }
  const { graph, summary, backend } = app;
  const { counts } = validation;
  const analysis = activeAnalysis(graph, validation.analysis, evidenceCheck.results, suppressions).length;
  return (
    <footer className="statusbar" aria-label="Status">
      <span title={backend.readOnly ? "Read-only" : "Writable"}>
        {backend.label}
        {backend.readOnly && " · read-only"}
      </span>
      <span className="mono">{summary.slug}</span>
      <span className="sep" aria-hidden="true" />
      <span className="mono" title="Stored documents">
        {graph.documents.size} docs
      </span>
      <span className="mono">{graph.interactions.length} interactions</span>
      <span className="mono">{graph.observations.size} observations</span>
      <span className="mono">{app.evidence.length} exchanges</span>
      {app.fileProblems.length > 0 && (
        <span className="v-error" title={app.fileProblems.map((p) => p.message).join("\n")}>
          {app.fileProblems.length} unreadable {app.fileProblems.length === 1 ? "file" : "files"}
        </span>
      )}
      <span className="sep" aria-hidden="true" />
      {validation.status === "running" || validation.status === "idle" ? (
        <span className="validation-status">Validating…</span>
      ) : validation.status === "failed" ? (
        <span className="v-error">Validation failed: {validation.message}</span>
      ) : (
        <a className="validation-status" href={`#/app/${encodeURIComponent(summary.slug)}/validator`} title={`Validated in ${validation.ms} ms`}>
          <span className={counts.error ? "v-error" : ""}>{counts.error} errors</span>
          <span className={counts.mapped ? "v-mapped" : ""}>{counts.mapped} mapped</span>
          <span className={counts["scan-ready"] ? "v-scan-ready" : ""}>{counts["scan-ready"]} scan-ready</span>
          {analysis > 0 && <span>{analysis} analysis</span>}
        </a>
      )}
      <span className="spacer" />
      <span className="status-notice" aria-live="polite">
        {notice}
      </span>
      <span>{unsaved ? `${unsaved} unsaved` : "No unsaved changes"}</span>
      <span className="mono" title="Time to load the application">
        loaded in {app.loadMs} ms
      </span>
    </footer>
  );
}
