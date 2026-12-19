import { OBJECT_TYPES, type Graph, type ObjectType } from "@wasms/core";
import { DISPOSITION_GLYPH } from "./describe";
import type { Doc } from "./edit";

/** Enumerations the editors offer (schemas/core/interaction.json, meta/navigation.json, primitives/disposition.json). */
export const DISPOSITIONS = Object.keys(DISPOSITION_GLYPH);
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
export const SAFETY = ["safe", "state-changing", "destructive", "external-side-effect"];
export const REVIEW = ["unreviewed", "in-progress", "reviewed", "out-of-scope"];
export const PRESENCE = ["required", "optional", "nullable", "empty-allowed", "valueless"];

/** Types that carry reviewStatus and group (meta/navigation.json). */
export const NAVIGABLE = new Set<ObjectType>(["interaction", "workflow", "shape"]);

/** What a Finding may target: any object (finding.json, meta/ids.json#/$defs/any). */
export const FINDING_TARGETS: ObjectType[] = OBJECT_TYPES.map((t) => t.type as ObjectType);

/** The `group` values in use, for suggestions. */
export const groupsOf = (graph: Graph): string[] => [...new Set(graph.interactions.map((i) => i.group).filter((g): g is string => !!g))].sort();

/** Evidence hashes an object refers to (its own evidence list and its provenance's), for testers and diffs. */
export function evidenceRefs(obj: Doc | undefined): string[] {
  const own = ((obj?.evidence as unknown[]) ?? []).map((r) => (typeof r === "string" ? r : String((r as Doc).ref ?? "")));
  const prov = ((obj?.provenance as Doc | undefined)?.evidence as string[] | undefined) ?? [];
  return [...new Set([...own, ...prov])].filter((h) => h.startsWith("sha256:"));
}
