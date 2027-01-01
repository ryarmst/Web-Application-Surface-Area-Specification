import type { Disposition, Interaction, LintLevel } from "@wasms/core";
import { DISPOSITION_GLYPH, operationOf } from "../model/describe";

const METHOD_CLASS = new Set(["get", "post", "put", "patch", "delete"]);

/** HTTP method or operation kind, coloured for the five common methods. */
export function Method({ verb }: { verb: string }) {
  const key = verb.toLowerCase();
  return <span className={`badge method ${METHOD_CLASS.has(key) ? `m-${key}` : ""}`}>{verb}</span>;
}

/** What an Interaction calls: its method and path, or its operation. */
export function Operation({ interaction }: { interaction: Interaction }) {
  const { verb, target } = operationOf(interaction);
  return (
    <span className="review-operation">
      <Method verb={verb} /> {target !== interaction.name && <span className="mono">{target}</span>}
    </span>
  );
}

/**
 * A disposition: glyph plus name, or the glyph alone in compact places (the name is then the tooltip).
 * The full mark shows the disposition's definition on hover; compact marks sit in dense grids and do not.
 */
export function DispositionMark({ value, compact = false }: { value: Disposition | undefined; compact?: boolean }) {
  if (!value) return <span className="disp d-none" title="no disposition recorded">–</span>;
  return (
    <span className={`disp d-${value}`} title={compact ? value : undefined} aria-label={compact ? value : undefined} data-term={compact ? undefined : `concept.disposition#${value}`}>
      <span aria-hidden="true">{DISPOSITION_GLYPH[value]}</span>
      {!compact && <span className="disp-name">{value}</span>}
    </span>
  );
}

/** Marker for an applicable State with no Observation. */
export function Untested({ compact = false }: { compact?: boolean }) {
  return (
    <span className="disp d-untested" title="untested" aria-label={compact ? "untested" : undefined}>
      <span aria-hidden="true" className="ring" />
      {!compact && <span className="disp-name">untested</span>}
    </span>
  );
}

export function LevelBadge({ level }: { level: LintLevel }) {
  return (
    <span className={`badge v-${level}`} data-term={`concept.readiness-level#${level}`}>
      {level}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  return (
    <span className={`badge sev-${severity}`} data-term="field.finding.severity">
      {severity}
    </span>
  );
}

/** Monospace count with a label, e.g. "12 errors". */
export function Count({ n, one, many }: { n: number; one: string; many?: string }) {
  return (
    <span className="count">
      <span className="num">{n}</span> {n === 1 ? one : (many ?? `${one}s`)}
    </span>
  );
}
