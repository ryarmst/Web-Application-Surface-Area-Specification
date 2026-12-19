import { isDataKey } from "@wasms/core";

const HASH = /^sha256:[0-9a-f]{64}$/;

/** Evidence hashes linked anywhere in an object (Observation evidence, provenance, Findings, Controls), outside recorded data. */
export function evidenceIn(value: unknown): string[] {
  const out = new Set<string>();
  const visit = (v: unknown, underEvidence: boolean) => {
    if (typeof v === "string") {
      if (underEvidence && HASH.test(v)) out.add(v);
    } else if (Array.isArray(v)) v.forEach((x) => visit(x, underEvidence));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!isDataKey(k)) visit(x, underEvidence || k === "evidence");
  };
  visit(value, false);
  return [...out];
}
