import { newId, schemaUrl, type Technology, type WasmsDocument } from "@wasms/core";

type Listed = { name: string; version?: string; evidence?: string[] };
type Older = WasmsDocument & { technologies?: Listed[]; technology?: string };

/**
 * Copies saved before Technology became an object listed technologies on the
 * Application and its Interfaces, and named them on Controls. Turns those into
 * Technologies; `changed` holds the documents to store, and is empty when there
 * is nothing to convert.
 */
export function withTechnologies(documents: WasmsDocument[]): { documents: WasmsDocument[]; changed: WasmsDocument[] } {
  const application = documents.find((d) => d.id.startsWith("app_"));
  const older = (documents as Older[]).filter((d) => /^(app|ifc|ctl)_/.test(d.id) && (Array.isArray(d.technologies) || typeof d.technology === "string"));
  if (!application || !older.length) return { documents, changed: [] };
  const found = documents.filter((d) => d.id.startsWith("tec_")).map((d) => structuredClone(d) as Technology);
  const touched = new Set<Technology>();
  const record = ({ name, version, evidence }: Listed): Technology => {
    let t = found.find((x) => x.product === name && (!version || !x.version || x.version === version));
    if (!t) {
      t = { $schema: schemaUrl("core/technology.json"), id: newId("technology"), applicationRef: application.id, name, product: name, provenance: { origin: "manual", verified: false, confidence: 1, source: "wasms-explorer" } };
      found.push(t);
    }
    if (version) t.version ??= version;
    if (evidence?.length) t.indicators = [...(t.indicators ?? []), { description: "Recorded without saying what gave it away.", evidence }];
    touched.add(t);
    return t;
  };
  const changed: WasmsDocument[] = older.map(({ technologies, technology, ...doc }) => {
    for (const listed of technologies ?? []) {
      const t = record(listed);
      if (doc.id.startsWith("ifc_")) t.appliesTo = { ...t.appliesTo, interfaceRefs: [...new Set([...(t.appliesTo?.interfaceRefs ?? []), doc.id])] };
    }
    return (technology ? { ...doc, technologyRef: record({ name: technology }).id } : doc) as WasmsDocument;
  });
  changed.push(...touched);
  const byId = new Map(changed.map((d) => [d.id, d]));
  const kept = documents.map((d) => byId.get(d.id) ?? d);
  const ids = new Set(documents.map((d) => d.id));
  return { documents: [...kept, ...changed.filter((d) => !ids.has(d.id))], changed };
}
