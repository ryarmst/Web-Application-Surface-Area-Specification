import { accessMismatches, isOutbound, operationPhrase, technologiesOf, technologyUse, typeOfId, type Engagement, type Graph, type Interaction, type LintFinding, type ObjectType, type State, type Technology, type WasmsDocument } from "@wasms/core";
import type { ReactNode } from "react";
import { DispositionMark, Method, Untested } from "../../components/badges";
import { setField } from "../../editors/fields";
import { authzMatrix, operationOf, type Cell } from "../../model/describe";
import { FINDING_STATUS } from "../../model/edit";

/** One column of the Surface Table. `value` drives sorting, filtering and the default cell text. */
export interface Column<R> {
  id: string;
  label: string;
  width: number;
  value(row: R): string | number;
  render?(row: R): ReactNode;
  /** `select` filters offer the column's distinct values; `text` filters match a substring. */
  filter?: "select" | "text";
  numeric?: boolean;
  mono?: boolean;
  title?: string;
  /** Inline editing of simple cells (plan 4.3): the control, the value it starts from and how it writes back. */
  edit?: CellEdit<R>;
}

export interface CellEdit<R> {
  kind: "select" | "text";
  options?(row: R): readonly string[];
  /** Label of the "not set" choice of a select. */
  empty?: string;
  raw(row: R): string | undefined;
  commit(row: R, value: string | undefined): void;
}

const fieldEdit = <R extends Row>(key: string, kind: "select" | "text", label: string, options?: (row: R) => readonly string[], empty?: string): CellEdit<R> => ({
  kind,
  options,
  empty,
  raw: (r) => (r.doc as unknown as Record<string, string | undefined>)[key],
  commit: (r, v) => void setField(r.id, [key], kind === "text" ? v?.trim() : v, `Set ${label}`),
});

const SAFETY = ["safe", "state-changing", "destructive", "external-side-effect"];

export interface Row {
  id: string;
  doc: WasmsDocument;
}

export interface InteractionRow extends Row {
  interaction: Interaction;
  verb: string;
  target: string;
  interfaceName: string;
  interfaceId: string;
  scopeId: string;
  cells: Map<string, Cell>;
  /** What it does, from its `operation`: "read Order (instance)". */
  does: string;
  /** States whose Observations contradict the intended access. */
  contradicts: Set<string>;
  untested: number;
  findings: number;
  technologies: string;
  errors: number;
  warnings: number;
}

const provenanceOf = (doc: WasmsDocument) => (doc as { provenance?: { verified?: boolean; origin?: string } }).provenance;
const provenanceText = (doc: WasmsDocument) => {
  const p = provenanceOf(doc);
  return p ? `${p.verified ? "verified" : "unverified"} · ${p.origin ?? ""}` : "";
};
const counts = (findings: LintFinding[] | undefined) => ({
  errors: findings?.filter((f) => f.level === "error").length ?? 0,
  warnings: findings?.filter((f) => f.level !== "error").length ?? 0,
});

export function interactionRows(graph: Graph, validation: Map<string, LintFinding[]>, engagement?: Engagement): InteractionRow[] {
  const findingCounts = new Map<string, number>();
  for (const f of graph.findings) for (const t of f.targetRefs ?? []) findingCounts.set(t, (findingCounts.get(t) ?? 0) + 1);
  return authzMatrix(graph, engagement).map(({ interaction, cells }) => {
    const { verb, target } = operationOf(interaction);
    const iface = graph.interfaceOf(interaction);
    let untested = 0;
    for (const c of cells.values()) if (c.kind === "untested") untested++;
    return {
      id: interaction.id,
      doc: interaction,
      interaction,
      verb,
      target,
      interfaceName: iface?.name ?? "",
      interfaceId: interaction.interfaceRef,
      scopeId: iface?.targetScopeRef ?? "",
      cells,
      does: operationPhrase(graph, interaction) ?? "",
      contradicts: new Set(accessMismatches(graph, interaction).map((m) => m.stateRef)),
      untested,
      findings: findingCounts.get(interaction.id) ?? 0,
      technologies: technologiesOf(graph, interaction).map((u) => (u.basis === "seen" ? `${u.technology.name} (seen)` : u.technology.name)).join(", "),
      ...counts(validation.get(interaction.id)),
    };
  });
}

/** Every distinct disposition a State received, so an allowed-and-denied pair (own versus another user's object) shows. */
export function StateCell({ cell, state, contradicts = false }: { cell: Cell; state: State; contradicts?: boolean }) {
  if (cell.kind === "not-applicable") return <span className="disp d-na" title={`${state.name}: not applicable`} />;
  if (cell.kind === "out-of-scope") return <span className="disp d-na" title={`${state.name}: out of scope${cell.reason ? `. ${cell.reason}` : ""}`} />;
  if (cell.kind === "untested")
    return (
      <span title={`${state.name}: untested`}>
        <Untested compact />
      </span>
    );
  const distinct = [...new Set(cell.dispositions)];
  return (
    <span className="disp-group" title={`${state.name}: ${cell.dispositions.map((d) => d ?? "no disposition").join(", ")}${contradicts ? ". Contradicts the intended access" : ""}`}>
      {distinct.map((d, i) => (
        <DispositionMark key={i} value={d} compact />
      ))}
      {contradicts && <Contradiction />}
    </span>
  );
}

/** Marks a cell whose Observations contradict the Interaction's intended access (`!`, as `wasms matrix` prints it). */
export function Contradiction() {
  return (
    <span className="contradiction" aria-label="contradicts the intended access">
      !
    </span>
  );
}

/** Marks a request that the application sends (ADR 0036). */
export function Outbound() {
  return (
    <span className="tag outbound" title="Outbound: the application sends this request. No tool sends it.">
      outbound
    </span>
  );
}

const cellText = (cell: Cell | undefined) => (!cell ? "" : cell.kind === "observed" ? [...new Set(cell.dispositions)].join(" ") : cell.kind === "untested" ? "untested" : cell.kind === "out-of-scope" ? "out of scope" : "n/a");

export function interactionColumns(states: State[], groups: string[] = []): Array<Column<InteractionRow>> {
  return [
    { id: "method", label: "Method", width: 76, value: (r) => r.verb, render: (r) => <Method verb={r.verb} />, filter: "select" },
    {
      id: "path",
      label: "Path or operation",
      width: 210,
      value: (r) => r.target,
      render: (r) =>
        isOutbound(r.interaction) ? (
          <>
            {r.target}
            <Outbound />
          </>
        ) : (
          r.target
        ),
      mono: true,
      filter: "text",
    },
    { id: "name", label: "Name", width: 150, value: (r) => r.interaction.name, filter: "text", edit: fieldEdit("name", "text", "name") },
    ...states.map(
      (s): Column<InteractionRow> => ({
        id: `state:${s.id}`,
        label: s.name,
        title: `State: ${s.name}`,
        // As wide as the name, within limits; 7 pixels a character at this size.
        width: Math.min(120, Math.max(76, s.name.length * 7 + 20)),
        value: (r) => cellText(r.cells.get(s.id)),
        render: (r) => <StateCell cell={r.cells.get(s.id)!} state={s} contradicts={r.contradicts.has(s.id)} />,
        filter: "select",
      }),
    ),
    { id: "untested", label: "Untested", width: 76, value: (r) => r.untested, numeric: true, title: "Applicable States with no Observation" },
    { id: "interface", label: "Interface", width: 150, value: (r) => r.interfaceName, filter: "select" },
    { id: "group", label: "Group", width: 120, value: (r) => r.interaction.group ?? "", filter: "select", edit: fieldEdit("group", "text", "group", () => groups) },
    { id: "does", label: "What it does", width: 150, value: (r) => r.does, filter: "text", title: "The operation: its action, Entity and scope" },
    { id: "safety", label: "Safety", width: 120, value: (r) => r.interaction.safety ?? "", filter: "select", edit: fieldEdit("safety", "select", "safety", () => SAFETY, "not set") },
    { id: "description", label: "Description", width: 240, value: (r) => r.interaction.description ?? "", filter: "text", edit: fieldEdit("description", "text", "description") },
    { id: "technologies", label: "Technologies", width: 160, value: (r) => r.technologies, filter: "text", title: "Technologies used here, or seen here only" },
    { id: "observations", label: "Obs.", width: 60, value: (r) => r.interaction.observations?.length ?? 0, numeric: true, title: "Observations" },
    { id: "findings", label: "Findings", width: 72, value: (r) => r.findings, numeric: true },
    {
      id: "validation",
      label: "Validation",
      width: 92,
      value: (r) => r.errors * 1000 + r.warnings,
      render: (r) =>
        r.errors || r.warnings ? (
          <span className="mono">
            {r.errors > 0 && <span className="v-error">{r.errors}E </span>}
            {r.warnings > 0 && <span className="muted">{r.warnings}W</span>}
          </span>
        ) : null,
      numeric: true,
      title: "Validation errors (E) and other results (W)",
    },
    { id: "provenance", label: "Provenance", width: 140, value: (r) => provenanceText(r.doc), filter: "select" },
    { id: "id", label: "Id", width: 250, value: (r) => r.id, mono: true, filter: "text" },
  ];
}

/** Columns hidden until chosen, to keep the default table narrow. */
export const HIDDEN_BY_DEFAULT = new Set(["observations", "technologies", "provenance", "id", "description"]);

/** The table for any other object type: name, description, references and validation. */
export function objectRows(graph: Graph, type: ObjectType): Row[] {
  return graph.all(type).map((doc) => ({ id: doc.id, doc }));
}

const field = (r: Row, key: string) => (r.doc as unknown as Record<string, unknown>)[key];
const nameOfRef = (graph: Graph, id: unknown) => (typeof id === "string" ? (graph.get(id)?.name ?? id) : "");
const namesOf = (graph: Graph, ids: unknown) => (Array.isArray(ids) ? ids.map((id) => nameOfRef(graph, id)).join(", ") : "");
const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/** Columns that matter for one object type, shown after the name. */
function typeColumns(graph: Graph, type: ObjectType): Array<Column<Row>> {
  switch (type) {
    case "state":
      return [
        { id: "principal", label: "Principal", width: 150, value: (r) => nameOfRef(graph, field(r, "principalRef")), filter: "select" },
        { id: "authScheme", label: "Auth Scheme", width: 150, value: (r) => nameOfRef(graph, field(r, "authSchemeRef")), filter: "select" },
        { id: "roles", label: "Roles", width: 160, value: (r) => namesOf(graph, field(r, "roleRefs")), filter: "text" },
      ];
    case "principal":
      return [
        { id: "username", label: "Username", width: 140, value: (r) => String(field(r, "username") ?? ""), mono: true, filter: "text" },
        { id: "roles", label: "Roles", width: 160, value: (r) => namesOf(graph, field(r, "roleRefs")), filter: "text" },
      ];
    case "finding":
      return [
        { id: "severity", label: "Severity", width: 90, value: (r) => String(field(r, "severity") ?? ""), filter: "select" },
        {
          id: "status",
          label: "Status",
          width: 100,
          value: (r) => String(field(r, "status") ?? ""),
          filter: "select",
          edit: fieldEdit("status", "select", "status", (r) => FINDING_STATUS[field(r, "kind") === "vulnerability" ? "vulnerability" : "behavior"]),
        },
        { id: "targets", label: "Targets", width: 70, value: (r) => count(field(r, "targetRefs")), numeric: true },
      ];
    case "technology":
      return [
        { id: "product", label: "Product", width: 120, value: (r) => String(field(r, "product") ?? ""), mono: true, filter: "text" },
        { id: "version", label: "Version", width: 80, value: (r) => String(field(r, "version") ?? ""), mono: true, filter: "text" },
        { id: "category", label: "Category", width: 120, value: (r) => String(field(r, "category") ?? ""), filter: "select" },
        { id: "interactions", label: "Interactions", width: 90, value: (r) => graph.interactions.filter((i) => technologyUse(graph, r.doc as Technology, i)).length, numeric: true, title: "Interactions that use it, or where it was seen" },
      ];
    case "engagement":
      return [
        { id: "startsOn", label: "Starts", width: 100, value: (r) => String(field(r, "startsOn") ?? ""), mono: true, filter: "text" },
        { id: "endsOn", label: "Ends", width: 100, value: (r) => String(field(r, "endsOn") ?? ""), mono: true, filter: "text" },
      ];
    case "interface":
      return [
        { id: "protocol", label: "Protocol", width: 90, value: (r) => String(field(r, "protocol") ?? ""), filter: "select" },
        { id: "scope", label: "Target Scope", width: 150, value: (r) => nameOfRef(graph, field(r, "targetScopeRef")), filter: "select" },
        { id: "interactions", label: "Interactions", width: 90, value: (r) => graph.interactionsOf(r.id).length, numeric: true },
      ];
    case "targetScope":
      return [{ id: "baseUrl", label: "Base URL", width: 240, value: (r) => String(field(r, "baseUrl") ?? field(r, "urlRegex") ?? ""), mono: true, filter: "text" }];
    case "workflow":
      return [{ id: "steps", label: "Steps", width: 60, value: (r) => count(field(r, "steps")), numeric: true }];
    case "authScheme":
    case "control":
      return [{ id: "type", label: "Type", width: 120, value: (r) => String(field(r, "type") ?? ""), filter: "select" }];
    case "shape":
      return [{ id: "kind", label: "Kind", width: 110, value: (r) => String(field(r, "kind") ?? ""), filter: "select" }];
    case "entity":
      return [{ id: "fields", label: "Fields", width: 60, value: (r) => count(field(r, "fields")), numeric: true }];
    default:
      return [];
  }
}

export function objectColumns(graph: Graph, type: ObjectType, validation: Map<string, LintFinding[]>): Array<Column<Row>> {
  return [
    { id: "name", label: "Name", width: 200, value: (r) => r.doc.name ?? r.id, filter: "text", edit: fieldEdit("name", "text", "name") },
    ...typeColumns(graph, type),
    { id: "description", label: "Description", width: 320, value: (r) => String(field(r, "description") ?? ""), filter: "text", edit: fieldEdit("description", "text", "description") },
    { id: "incoming", label: "Used by", width: 80, value: (r) => graph.edgesOf(r.id).incoming.filter((e) => e.kind !== "derived").length, numeric: true, title: "References from other objects" },
    { id: "outgoing", label: "Refers to", width: 80, value: (r) => graph.edgesOf(r.id).outgoing.filter((e) => e.kind !== "derived").length, numeric: true },
    {
      id: "validation",
      label: "Validation",
      width: 92,
      value: (r) => {
        const c = counts(validation.get(r.id));
        return c.errors * 1000 + c.warnings;
      },
      render: (r) => {
        const c = counts(validation.get(r.id));
        return c.errors || c.warnings ? (
          <span className="mono">
            {c.errors > 0 && <span className="v-error">{c.errors}E </span>}
            {c.warnings > 0 && <span className="muted">{c.warnings}W</span>}
          </span>
        ) : null;
      },
      numeric: true,
    },
    { id: "provenance", label: "Provenance", width: 140, value: (r) => provenanceText(r.doc), filter: "select" },
    { id: "id", label: "Id", width: 250, value: (r) => r.id, mono: true, filter: "text" },
  ];
}

export const typeOfRow = (row: Row) => typeOfId(row.id);
