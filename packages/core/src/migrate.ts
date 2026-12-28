// Migrate a WASMS 0.5 graph (hierarchical ids, refs-only Application, formType,
// Kind URLs, ${var} placeholders) to 0.6. The result validates, but people
// should review the notes: some 0.5 information has no 0.6 equivalent.
import { escapeTemplateText } from "./expressions.js";
import { newId } from "./ids.js";
import { schemaUrl } from "./validate.js";
import type { ObjectType, Provenance, WasmsDocument } from "./types.js";

type J = Record<string, any>;

export interface MigrationResult {
  documents: WasmsDocument[];
  /** 0.5 id -> 0.6 id. */
  idMap: Record<string, string>;
  notes: string[];
}

const KIND_RENAMES: Record<string, string> = { "iso-datetime": "datetime", "null-value": "null" };
const ENCODING_RENAMES: Record<string, string> = { "json-string-escape": "json-string" };

function kindName(url: string): string {
  const base = url.replace(/^.*\//, "").replace(/\.json$/, "");
  return KIND_RENAMES[base] ?? base;
}

function encodingName(ref: string): string {
  const base = ref.replace(/^.*:/, "");
  return ENCODING_RENAMES[base] ?? base;
}

/** A name as a registry term: words joined by single separators (primitives/vocabulary-term.json). Empty when it has no usable character. */
const vocabularyTerm = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._:]+/g, "-")
    .replace(/[-._:]*-[-._:]*/g, "-")
    .replace(/([._:])[._:]+/g, "$1")
    .replace(/^[-._:]+|[-._:]+$/g, "");

function classify(doc: J): ObjectType | "dataModel" | undefined {
  const id: string = doc.id ?? "";
  if (doc.kind && typeof doc.kind === "string" && doc.kind.includes("/kinds/")) return "shape";
  if ("formType" in doc && "representation" in doc) return "interaction";
  if ("formType" in doc && "targetScopeRef" in doc) return "interface";
  if ("urlRegex" in doc) return "targetScope";
  if ("steps" in doc) return "workflow";
  if ("entityRefs" in doc) return "dataModel";
  if ("fields" in doc || "relationships" in doc) return "entity";
  if ("credential" in doc || "owns" in doc || "username" in doc) return "principal";
  if ("entitlements" in doc || /:role:/.test(id)) return "role";
  if ("principalRef" in doc || "request" in doc || /:state:/.test(id)) return "state";
  if ("status" in doc && "provenance" in doc && "state" in doc) return "finding";
  if (id.startsWith("library:technology:")) return "technology";
  if ("interfaceRefs" in doc || "targetScopeRefs" in doc || id.split(":").length === 2) return "application";
  return undefined;
}

/** Convert a 0.5 value string: "${x}" -> variable, mixed "${x}" -> expression, otherwise literal. */
function valueSource(value: unknown, notes: string[], where: string): J {
  if (typeof value !== "string") return { literal: value as J };
  const whole = /^\$\{([A-Za-z_][A-Za-z0-9_-]*)\}$/.exec(value);
  if (whole) return { variable: whole[1] };
  if (/\$\{[A-Za-z_][A-Za-z0-9_-]*\}/.test(value)) {
    // Split on ${name}; escape braces in the text between; join with {$vars.name}.
    const pieces = value.split(/\$\{([A-Za-z_][A-Za-z0-9_-]*)\}/);
    const expr = pieces.map((piece, i) => (i % 2 ? `{$vars.${piece}}` : escapeTemplateText(piece))).join("");
    notes.push(`${where}: converted template "${value}" to expression "${expr}"`);
    return { expression: expr };
  }
  return { literal: value };
}

export function migrate05(documents: unknown[], options: { now?: number; applicationName?: string } = {}): MigrationResult {
  const notes: string[] = [];
  const idMap: Record<string, string> = {};
  const docs = documents.filter((d): d is J => !!d && typeof d === "object" && typeof (d as J).id === "string");
  const typed = docs.map((d) => ({ doc: d, type: classify(d) }));
  let counter = 0;
  const time = options.now ?? Date.now();
  const mint = (type: ObjectType) => {
    // Deterministic within a run: time is fixed and a counter fills the random part.
    const bytes = new Uint8Array(10);
    let c = counter++;
    for (let i = 9; i >= 0; i--) {
      bytes[i] = c & 0xff;
      c >>= 8;
    }
    return newId(type, time, bytes);
  };

  for (const { doc, type } of typed) {
    if (!type || type === "dataModel") continue;
    idMap[doc.id] = mint(type);
    if (type === "interaction") for (const o of doc.observations ?? []) idMap[o.id] = mint("observation");
  }
  const map = (id: unknown): string | undefined => (typeof id === "string" ? (idMap[id] ?? undefined) : undefined);
  const mapAll = (ids: unknown): string[] | undefined => {
    if (!Array.isArray(ids)) return undefined;
    const out = ids.map((x) => map(typeof x === "string" ? x : x?.id)).filter((x): x is string => !!x);
    return out.length ? out : undefined;
  };

  const app = typed.find((t) => t.type === "application")?.doc;
  if (!app) throw new Error("no 0.5 Application document found");
  const appId = idMap[app.id]!;
  const provenance = (doc: J): Provenance => ({
    origin: "manual",
    verified: false,
    confidence: 0.5,
    source: "wasms-migrate-0.5",
    notes: `Migrated from 0.5 id ${doc.id}.`,
  });
  const envelope = (doc: J, type: ObjectType, rel: string, name?: string): J => {
    const out: J = { $schema: schemaUrl(rel), id: idMap[doc.id], name: name ?? doc.name ?? doc.id.split(":").pop() };
    if (doc.description) out.description = doc.description;
    if (doc.metadata?.tags) out.tags = doc.metadata.tags;
    if (type !== "application") out.applicationRef = appId;
    out.provenance = provenance(doc);
    return out;
  };

  const shapeRefOrInline = (o: J, where: string): J => {
    const out: J = {};
    if (o.shapeRef) out.shapeRef = map(o.shapeRef) ?? o.shapeRef;
    if (o.shape) out.shape = convertShape(o.shape, where, true);
    return out;
  };

  const convertShape = (s: J, where: string, inline: boolean): J => {
    const out: J = {};
    for (const [k, v] of Object.entries(s)) {
      if (["id", "metadata"].includes(k)) continue;
      if (k === "kind") out.kind = kindName(String(v));
      else if (k === "encodings") out.encodings = (v as Array<string | J>).map((e) => (typeof e === "string" ? encodingName(e) : { encoding: encodingName(e.encodingRef), ...(e.settings ? { settings: e.settings } : {}) }));
      else if (["properties", "fields", "parts", "attributes", "children"].includes(k) && Array.isArray(v)) {
        out[k] = v.map((c: J) => {
          const { shapeRef: _r, shape: _s, partContentType, filename: _f, ...rest } = c;
          if (partContentType) out.partContentTypes = { ...(out.partContentTypes ?? {}), [c.key]: partContentType };
          return { ...rest, ...shapeRefOrInline(c, `${where}/${k}`) };
        });
      } else if (["items", "textContent"].includes(k) && v && typeof v === "object") out[k] = shapeRefOrInline(v as J, `${where}/${k}`);
      else out[k] = v;
    }
    if (inline) return out;
    return out;
  };

  const convertParam = (p: J, where: string): J => {
    const { shapeRef: _r, shape: _s, entityRef, ...rest } = p;
    return { ...rest, ...shapeRefOrInline(p, where), ...(entityRef ? { entityRef: map(entityRef) } : {}) };
  };

  const convertInput = (input: J, where: string, state?: J): J => {
    const out: J = {};
    for (const k of ["name", "description", "parameter", "location", "bodyPath"]) if (input[k] !== undefined) out[k] = input[k];
    if (input.shapeRef) out.shapeRef = map(input.shapeRef);
    if (input.entityRef) out.entityRef = map(input.entityRef);
    if (input.from !== undefined) {
      let expr: string = input.from;
      if (expr === "$principal.credential.secretRef" && state?.principalRef) {
        const principal = docs.find((d) => d.id === state.principalRef);
        const handle = String(principal?.credential?.secretRef ?? "").replace(/^secret:/, "");
        if (handle) {
          expr = `$secrets.${handle}`;
          notes.push(`${where}: '$principal.credential.secretRef' yields the secret handle, not the secret; changed to '${expr}'. Consider establishedBy + $session instead.`);
        }
      }
      out.expression = expr;
    } else Object.assign(out, valueSource(input.value, notes, where));
    return out;
  };

  const convertVariable = (v: J): J => {
    const out: J = { name: v.name };
    if (v.description) out.description = v.description;
    if (v.shapeRef) out.shapeRef = map(v.shapeRef);
    switch (v.provider) {
      case "role-relative":
        out.roleRelative = { ownership: v.ownership ?? "any", ...(v.shapeRef ? { shapeRef: map(v.shapeRef) } : {}) };
        break;
      case "fuzz":
        out.fuzz = {};
        break;
      case "generated":
        out.generated = {};
        break;
      case "workflow":
        out.external = { prompt: "Supplied by a Workflow binding." };
        notes.push(`variable ${v.name}: provider 'workflow' became 'external'; bind it from the Workflow step instead.`);
        break;
      default:
        out.external = v.example !== undefined ? { prompt: `e.g. ${JSON.stringify(v.example)}` } : {};
    }
    return out;
  };

  const out: J[] = [];
  const findingTargets = new Map<string, string[]>();

  for (const { doc } of typed) {
    for (const ref of doc.findingRefs ?? []) {
      const fid = typeof ref === "string" ? ref : ref.id;
      findingTargets.set(fid, [...(findingTargets.get(fid) ?? []), doc.id]);
    }
  }

  for (const { doc, type } of typed) {
    switch (type) {
      case "application": {
        const a = envelope(doc, "application", "core/application.json", options.applicationName);
        out.push(a);
        break;
      }
      case "targetScope": {
        const t = envelope(doc, "targetScope", "core/target-scope.json", doc.name ?? doc.id.split(":").pop());
        for (const k of ["urlRegex", "baseUrl", "hostname", "ipAddress", "port", "scheme", "tls", "protocol"]) if (doc[k] !== undefined) t[k] = doc[k];
        out.push(t);
        break;
      }
      case "interface": {
        const i = envelope(doc, "interface", "core/interface.json");
        i.targetScopeRef = map(doc.targetScopeRef);
        i.protocol = doc.formType;
        if (doc.formConfig) i.protocolConfig = doc.formConfig;
        const states = mapAll(doc.stateRefs);
        if (states) i.applicableStateRefs = states;
        out.push(i);
        break;
      }
      case "interaction": {
        const x = envelope(doc, "interaction", "core/interaction.json");
        delete x.applicationRef;
        x.interfaceRef = map(doc.interfaceRef);
        x.protocol = doc.formType;
        const rep: J = { ...doc.representation };
        if (Array.isArray(rep.parameters)) rep.parameters = rep.parameters.map((p: J, pi: number) => convertParam(p, `${doc.id}/parameters/${pi}`));
        x.representation = rep;
        if (doc.preconditions) {
          const p: J = {};
          if (doc.preconditions.description) p.description = doc.preconditions.description;
          for (const k of ["statesAnyOf", "statesAllOf"]) if (doc.preconditions[k]) p[k] = mapAll(doc.preconditions[k]);
          if (doc.preconditions.priorInteractions) p.priorInteractions = doc.preconditions.priorInteractions.map((pi: J) => ({ interactionRef: map(pi.interactionRef), description: pi.description }));
          if (doc.preconditions.priorWorkflows) p.priorWorkflows = doc.preconditions.priorWorkflows.map((pw: J) => ({ workflowRef: map(pw.workflowRef), description: pw.description }));
          x.preconditions = p;
        }
        x.observations = (doc.observations ?? []).map((o: J, oi: number) => {
          const where = `${doc.id}/observations/${oi}`;
          const ob: J = { id: idMap[o.id], name: o.id.split(":").pop() };
          if (o.description) ob.description = o.description;
          ob.stateRef = map(o.stateRef);
          if (o.variables?.length) ob.variables = o.variables.map(convertVariable);
          if (o.inputs?.length) ob.inputs = o.inputs.map((inp: J, ii: number) => convertInput(inp, `${where}/inputs/${ii}`));
          if (o.outputs?.length) {
            ob.outputs = o.outputs.map((op: J) => ({
              name: op.name,
              ...(op.description ? { description: op.description } : {}),
              from: { location: ["body", "header", "cookie", "status", "url"].includes(op.location) ? op.location : "body", ...(op.location === "header" || op.location === "cookie" ? { name: op.name } : {}) },
              ...(op.shapeRef ? { shapeRef: map(op.shapeRef) } : {}),
              ...(op.entityRef ? { entityRef: map(op.entityRef) } : {}),
              ...(op.example !== undefined ? { literal: op.example } : {}),
            }));
            const bodies = o.outputs.filter((op: J) => op.location === "body" && op.shapeRef);
            if (bodies.length === 1) ob.response = { body: { shapeRef: map(bodies[0].shapeRef) } };
          }
          if (o.outcomes?.length) {
            ob.outcomes = o.outcomes.map((oc: J) => {
              const r: J = { effect: oc.effect };
              if (oc.description) r.description = oc.description;
              if (oc.entityRef) r.entityRef = map(oc.entityRef);
              if (oc.shapeRefs) r.shapeRefs = mapAll(oc.shapeRefs);
              if (oc.producesState) r.producesState = map(oc.producesState);
              if (oc.clearsState) r.clearsState = map(oc.clearsState);
              return r;
            });
          }
          if (o.disposition) ob.disposition = o.disposition;
          if (o.when) notes.push(`${where}: 'when' ${JSON.stringify(o.when)} dropped (0.6 expresses ownership with roleRelative inputs; other conditions belong in Contexts).`);
          if (o.examples?.length) notes.push(`${where}: ${o.examples.length} 0.5 evidence ref(s) dropped; re-link exchanges by sha256.`);
          return ob;
        });
        out.push(x);
        break;
      }
      case "shape": {
        const sh = envelope(doc, "shape", "core/shape.json");
        Object.assign(sh, convertShape(doc, doc.id, false));
        sh.$schema = schemaUrl("core/shape.json");
        sh.id = idMap[doc.id];
        sh.applicationRef = appId;
        sh.name = doc.name ?? doc.id.split(":").pop();
        sh.provenance = provenance(doc);
        out.push(sh);
        break;
      }
      case "entity": {
        const e = envelope(doc, "entity", "core/entity.json");
        if (doc.fields) e.fields = doc.fields.map((f: J) => ({ name: f.name, shapeRef: map(f.shapeRef), ...(f.description ? { description: f.description } : {}) }));
        if (doc.relationships) e.relationships = doc.relationships.map((r: J) => ({ ...r, entityRef: map(r.entityRef) }));
        out.push(e);
        break;
      }
      case "role": {
        const r = envelope(doc, "role", "core/role.json");
        if (doc.entitlements) r.entitlements = doc.entitlements;
        out.push(r);
        break;
      }
      case "principal": {
        const p = envelope(doc, "principal", "core/principal.json");
        if (doc.username) p.username = doc.username;
        if (doc.roleRefs) p.roleRefs = mapAll(doc.roleRefs);
        if (doc.credential) {
          p.credential = { type: doc.credential.type ?? "password" };
          if (doc.credential.secretRef) p.credential.secretRef = String(doc.credential.secretRef).replace(/^secret:/, "");
          if (doc.credential.description) p.credential.description = doc.credential.description;
          if (doc.credential.value) notes.push(`${doc.id}: inline credential value dropped; secrets never live in the graph.`);
        }
        if (doc.owns) p.owns = doc.owns.map((o: J) => ({ entityRef: map(o.entityRef), ...(o.shapeRef ? { shapeRef: map(o.shapeRef) } : {}), ...(o.value !== undefined ? { literal: o.value } : {}), ...(o.description ? { description: o.description } : {}) }));
        if (doc.attributes) p.attributes = doc.attributes;
        out.push(p);
        break;
      }
      case "state": {
        const s = envelope(doc, "state", "core/state.json");
        if (doc.roleRefs) s.roleRefs = mapAll(doc.roleRefs);
        if (doc.principalRef) s.principalRef = map(doc.principalRef);
        if (doc.request?.inputs?.length) s.request = { inputs: doc.request.inputs.map((inp: J, i: number) => convertInput(inp, `${doc.id}/request/inputs/${i}`, doc)) };
        if (doc.attributes) s.attributes = doc.attributes;
        out.push(s);
        break;
      }
      case "workflow": {
        const w = envelope(doc, "workflow", "workflows/workflow.json");
        for (const k of ["standardFlow", "outputs", "onSuccess", "onFailure"]) if (doc[k] !== undefined) w[k] = doc[k];
        if (doc.inputs) w.inputs = doc.inputs.map((i: J) => ({ ...i, shapeRef: map(i.shapeRef) }));
        if (doc.producesStates) w.producesStates = mapAll(doc.producesStates);
        if (doc.dependsOn) w.dependsOn = mapAll(doc.dependsOn);
        w.steps = doc.steps.map((st: J) => {
          const step: J = { ...st };
          for (const k of ["interactionRef", "workflowRef", "observationRef", "stateRef"]) if (st[k]) step[k] = map(st[k]);
          if (st.bindings) step.bindings = st.bindings.map((b: J) => (b.from !== undefined ? { target: b.target, expression: b.from } : { target: b.target, ...valueSource(b.value, notes, `${doc.id}/${st.stepId}`) }));
          return step;
        });
        out.push(w);
        break;
      }
      case "finding": {
        const f = envelope(doc, "finding", "core/finding.json");
        f.kind = "behavior";
        if (doc.code) f.code = doc.code;
        f.targetRefs = mapAll(findingTargets.get(doc.id)) ?? [appId];
        f.state = doc.state;
        f.status = ["observed", "confirmed", "refuted", "outdated"].includes(doc.status) ? doc.status : "observed";
        f.provenance = { origin: "observed", verified: doc.status === "confirmed", confidence: 0.7, source: doc.provenance?.source ?? "wasms-migrate-0.5", ...(doc.provenance?.notes ? { notes: doc.provenance.notes } : {}) };
        out.push(f);
        break;
      }
      case "dataModel":
        notes.push(`${doc.id}: Data Model documents are gone in 0.6; Entities point to the Application directly.`);
        break;
      case "technology": {
        const t = envelope(doc, "technology", "core/technology.json");
        t.product = vocabularyTerm(String(doc.name ?? "")) || vocabularyTerm(doc.id.split(":").pop()!) || "unknown";
        if (doc.version) t.version = String(doc.version);
        out.push(t);
        break;
      }
      default:
        notes.push(`${doc.id}: unrecognised 0.5 document skipped.`);
    }
  }

  // Interaction ids are now flat: every 0.5 id that was hierarchical maps 1:1.
  return { documents: out as WasmsDocument[], idMap, notes };
}
