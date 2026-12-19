// Generates the explorer's scale fixture (plan F7): the simple-spa example plus
// 1,000 generated Interactions with 3,000 Observations, 24 Interfaces, 600
// Shapes and 200 Findings, about 4,900 objects in all. Ids are deterministic.
//
//   node fixtures/scale.mjs [outDir]     writes an export folder (default fixtures/scale)
//
// Requires @wasms/core to be built (npm run build -w @wasms/core).
import { fileURLToPath } from "node:url";
import { Graph, newId, schemaUrl } from "@wasms/core";
import { loadEvidence, loadFolder, writeFolder } from "@wasms/core/node";

export const SCALE = { interfaces: 24, interactions: 1000, observationsPerInteraction: 3, shapes: 600, findings: 200 };

const METHODS = ["GET", "GET", "POST", "PUT", "PATCH", "DELETE"];
const DISPOSITIONS = ["allowed", "denied", "unauthenticated", "not-found", "allowed", "partial"];
const RESOURCES = ["orders", "users", "invoices", "carts", "reviews", "addresses", "payments", "shipments", "coupons", "tickets"];

/** Deterministic id generator: fixed timestamps, counter-based randomness. */
function idMaker() {
  let n = 0;
  return (type) => {
    n++;
    const random = new Uint8Array(10);
    random[0] = 0x5c; // keeps generated ids apart from the example's hand-made ones
    new DataView(random.buffer).setUint32(6, n);
    return newId(type, Date.UTC(2026, 11, 1) + n, random);
  };
}

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));

/** The fixture's documents and the example's stored exchanges, which its Observations cite. */
export async function scaleFixture(examples = EXAMPLES) {
  return { documents: await scaleDocuments(examples), exchanges: [...(await loadEvidence(`${examples}/simple-spa`)).values()] };
}

/** The fixture's documents, built on the simple-spa example. */
export async function scaleDocuments(examples = EXAMPLES) {
  const { graph: base } = await loadFolder(`${examples}/simple-spa`);
  const docs = [...base.documents.values()].map((d) => d.doc);
  const app = base.application;
  const api = base.targetScopes.find((t) => t.baseUrl?.includes("api")) ?? base.targetScopes[0];
  const states = base.states;
  const idShape = base.shapes.find((s) => s.kind === "uuid");
  const findingTemplate = base.findings.find((f) => f.kind === "behavior");
  const provenance = { origin: "manual", verified: false, confidence: 0.8, source: "scale-fixture" };
  const id = idMaker();

  const interfaces = [];
  for (let i = 0; i < SCALE.interfaces; i++) {
    interfaces.push({
      $schema: schemaUrl("core/interface.json"),
      id: id("interface"),
      applicationRef: app.id,
      name: `Service ${i + 1} API`,
      description: `Generated REST service ${i + 1}.`,
      targetScopeRef: api.id,
      protocol: "rest",
      provenance,
    });
  }

  const interactions = [];
  for (let i = 0; i < SCALE.interactions; i++) {
    const iface = interfaces[i % SCALE.interfaces];
    const method = METHODS[i % METHODS.length];
    const resource = RESOURCES[Math.floor(i / SCALE.interfaces) % RESOURCES.length];
    const withId = method !== "POST";
    const path = `/svc${(i % SCALE.interfaces) + 1}/${resource}/v${Math.floor(i / (SCALE.interfaces * RESOURCES.length)) + 1}/op${i}${withId ? "/{id}" : ""}`;
    const observations = [];
    for (let k = 0; k < SCALE.observationsPerInteraction; k++) {
      const state = states[(i + k) % states.length];
      const disposition = DISPOSITIONS[(i * 7 + k) % DISPOSITIONS.length];
      const status = { allowed: 200, partial: 200, denied: 403, unauthenticated: 401, "not-found": 404 }[disposition];
      observations.push({ id: id("observation"), name: `${state.name} · ${disposition}`, stateRef: state.id, response: { status }, disposition });
    }
    interactions.push({
      $schema: schemaUrl("core/interaction.json"),
      id: id("interaction"),
      interfaceRef: iface.id,
      name: `${method === "GET" ? "Read" : method === "POST" ? "Create" : method === "DELETE" ? "Delete" : "Update"} ${resource} ${i}`,
      description: `Generated ${method} operation on ${resource}.`,
      protocol: "rest",
      representation: {
        method,
        path,
        responseContentType: "application/json",
        ...(withId ? { parameters: [{ name: "id", in: "path", presence: "required", shapeRef: idShape.id }] } : {}),
      },
      safety: method === "GET" ? "safe" : method === "DELETE" ? "destructive" : "state-changing",
      group: resource,
      reviewStatus: ["unreviewed", "in-progress", "reviewed"][i % 3],
      observations,
      provenance,
    });
  }

  const shapes = [];
  for (let i = 0; i < SCALE.shapes; i++) {
    shapes.push({ $schema: schemaUrl("core/shape.json"), id: id("shape"), applicationRef: app.id, name: `Field ${i + 1}`, description: "Generated string field.", kind: "string", provenance });
  }

  const findings = [];
  for (let i = 0; i < SCALE.findings; i++) {
    const { id: _id, evidence: _e, externalKey: _k, detection: _d, ...rest } = findingTemplate;
    const target = interactions[(i * 5) % interactions.length];
    findings.push({ ...rest, id: id("finding"), name: `Behaviour of ${target.name}`, targetRefs: [target.id] });
  }

  return [...docs, ...interfaces, ...interactions, ...shapes, ...findings];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? fileURLToPath(new URL("./scale/", import.meta.url));
  const { documents, exchanges } = await scaleFixture();
  const written = await writeFolder(new Graph(documents), out, { clean: true, exchanges });
  console.log(`Wrote ${written.length} files (${documents.length} documents, ${exchanges.length} exchanges) to ${out}`);
}
