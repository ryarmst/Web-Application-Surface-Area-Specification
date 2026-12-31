import { unzipSync, strFromU8 } from "fflate";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { BrowserBackend } from "./backends/browser";
import { BundledBackend } from "./backends/bundled";
import { classifyFiles } from "./backends/types";
import { Workspace } from "./backends/workspace";
import { exportZip } from "./export/zip";
import { createExplorerStore } from "./store/explorer";
import { ValidationEngine } from "./validation/engine";
import { parseCurl } from "./capture/parse";
import { composeRequest } from "./views/composer/compose";

const UPDATE_PROFILE = "int_01M8QEDC0V000000000000000V";
const CREATE_ORDER = "int_01M8QEDC0X000000000000000X";

const until = async (check: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function opened(slug = "simple-spa", copy = true) {
  const browser = new BrowserBackend(new IDBFactory());
  const store = createExplorerStore(new Workspace([new BundledBackend(), browser]));
  const s = () => store.getState();
  const target = copy ? (await s().copyApp(slug)).slug : slug;
  await s().openApp(target);
  await until(() => s().validation.status === "done");
  return { store, s, browser, slug: target };
}

describe("analysis in the validator (plan E4)", () => {
  it("runs the model rules in the validation engine, leaving the evidence rules for later", async () => {
    const example = await new BundledBackend().loadApp("simple-spa");
    const reply = new ValidationEngine().handle({ type: "load", generation: 1, documents: example.documents.map((d) => d.doc), evidence: example.evidence });
    if (reply.type !== "result") throw new Error(reply.message);
    expect(reply.analysis.map((r) => r.id).sort()).toEqual([CREATE_ORDER, UPDATE_PROFILE].sort());
    expect(reply.analysis.every((r) => r.rule !== "WASMS-A001" && r.rule !== "WASMS-A013")).toBe(true);
  });

  it("checks the evidence on request, loading only the exchanges Observations link", async () => {
    const { s } = await opened();
    await s().checkEvidence();
    const linked = new Set(s().app!.graph.interactions.flatMap((i) => (i.observations ?? []).flatMap((o) => (o.evidence ?? []).map((l) => l.ref))));
    // The example stores 5 exchanges, and its Observations link 3 of them.
    expect(linked.size).toBe(3);
    expect(s().app!.evidence.length).toBe(5);
    expect(s().evidenceCheck).toMatchObject({ status: "done", results: [], exchanges: 3 });
    expect(s().evidenceCheck.graph).toBe(s().app!.graph);
  });

  it("stores suppressions with the application, and they survive reopening and copying", async () => {
    const { store, s, browser, slug } = await opened();
    const result = s().validation.analysis.find((r) => r.id === CREATE_ORDER)!;
    expect(await s().suppress([result], "  Tested by hand  ")).toBe(true);
    expect(s().suppressions).toEqual([expect.objectContaining({ key: result.key, rule: "WASMS-A006", id: CREATE_ORDER, reason: "Tested by hand" })]);
    expect(await browser.getSuppressions(slug)).toHaveLength(1);

    s().closeApp();
    expect(s().suppressions).toEqual([]);
    await s().openApp(slug);
    await until(() => s().suppressions.length === 1);

    const copy = await s().copyApp(slug);
    expect(await browser.getSuppressions(copy.slug)).toEqual(s().suppressions);

    await s().unsuppress([result.key]);
    expect(await browser.getSuppressions(slug)).toEqual([]);
    // Deleting an application removes its suppressions too.
    await s().deleteApp(copy.slug);
    expect(await browser.getSuppressions(copy.slug)).toEqual([]);
    void store;
  });

  it("cannot record suppressions on a read-only example", async () => {
    const { s } = await opened("simple-spa", false);
    expect(await s().suppress(s().validation.analysis.slice(0, 1), "x")).toBe(false);
    expect(s().suppressions).toEqual([]);
  });

  it("exports suppressions in the zip, and an import reads them back", async () => {
    const { s, browser, slug } = await opened();
    await s().suppress(s().validation.analysis, "Accepted");
    const { files, blob } = await exportZip([{ graph: s().app!.graph, backend: browser, slug, evidence: s().app!.evidence }]);
    expect(files).toContain(`${slug}/.wasms/suppressions.json`);
    // jsdom's Blob has no arrayBuffer().
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(blob);
    });
    const unzipped = unzipSync(new Uint8Array(bytes));
    const parsed = Object.entries(unzipped)
      .filter(([path]) => path.endsWith(".json"))
      .map(([path, bytes]) => ({ path, json: JSON.parse(strFromU8(bytes)) as unknown }));
    expect(classifyFiles(parsed.filter((f) => f.path.endsWith(".json"))).suppressions).toHaveLength(2);
    const imported = await s().importFiles(parsed.filter((f) => f.path.endsWith(".json")), "Imported");
    expect(await browser.getSuppressions(imported.slug)).toHaveLength(2);
  });
});

describe("composer (plan 8)", () => {
  const graphOf = async (slug: string) => {
    const { Graph } = await import("@wasms/core");
    return new Graph((await new BundledBackend().loadApp(slug)).documents);
  };

  it("builds GraphQL requests through @wasms/materialize, with a cURL command", async () => {
    const graph = await graphOf("graphql-api");
    const interaction = graph.interactions.find((i) => i.observations?.length)!;
    const request = composeRequest(graph, { interaction, observationId: interaction.observations![0]!.id })!;
    expect(request.method).toBe("POST");
    expect(request.raw.split("\r\n")[0]).toMatch(/^POST \/graphql HTTP\/1\.1$/);
    expect(request.raw).toContain('"operationName":"GetBook"');
    expect(request.curl).toMatch(/^curl [^]*-X 'POST'[^]*--data-raw [^]*--url 'https:\/\/graphql\.bookshelf\.test\/graphql'$/);
    expect(request.unresolved).toEqual([expect.stringMatching(/needs \$secrets\.bookshelf\/reader at run time/)]);
    expect(request.parameters.map((p) => p.name)).toContain("id");
    // An override replaces the Observation's value.
    expect(composeRequest(graph, { interaction, observationId: interaction.observations![0]!.id, values: { id: "Qm9vazoy" } })!.raw).toContain("Qm9vazoy");
  });

  it("builds SOAP envelopes and REST requests", async () => {
    const soap = await graphOf("soap-service");
    const op = soap.interactions.find((i) => i.observations?.length)!;
    const envelope = composeRequest(soap, { interaction: op, observationId: op.observations![0]!.id })!;
    expect(envelope.raw).toContain("SOAPAction:");
    expect(envelope.raw).toContain("<soap:Envelope");
    const rest = await graphOf("simple-spa");
    const get = rest.get("int_01M8QEDC0W000000000000000W") as Parameters<typeof composeRequest>[1]["interaction"];
    expect(composeRequest(rest, { interaction: get })!.curl).toMatch(/^curl --globoff [^]*-X 'GET'[^]*--url 'https:\/\/api\.acme-store\.test\/orders\/[^']+'$/);
  });

  describe("REST and page requests", () => {
    const ref = (type: string) => `${type}_01KC0000000000000000000002`;
    const compose = async (protocol: string, representation: object, inputs: object[] = [], options: object = {}) => {
      const { Graph } = await import("@wasms/core");
      const docs = [
        { id: ref("tgt"), applicationRef: ref("app"), baseUrl: "https://p.test" },
        { id: ref("ifc"), applicationRef: ref("app"), targetScopeRef: ref("tgt"), name: "Pages" },
        { id: ref("int"), interfaceRef: ref("ifc"), name: "I", protocol, representation: { method: "POST", path: "/issues/5", ...representation }, observations: [{ id: ref("obs"), inputs }] },
      ];
      const graph = new Graph(docs.map((doc) => ({ provenance: { origin: "manual" }, ...doc })) as never);
      return composeRequest(graph, { interaction: graph.interactions[0]!, observationId: ref("obs"), ...options })!;
    };

    it("send what tells the Interaction apart, and let it be changed", async () => {
      const rep = { navigationKind: "form-post", discriminator: { in: "body", nameOrPath: "_method", value: "delete" }, parameters: [{ name: "note", in: "body" }] };
      const request = await compose("document", rep, [{ parameter: "note", literal: "a b" }]);
      expect(request.raw).toBe("POST /issues/5 HTTP/1.1\r\nHost: p.test\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nnote=a%20b&_method=delete");
      expect(request.curl).toContain("--data-raw 'note=a%20b&_method=delete'");
      expect(request).toMatchObject({ unresolved: [], diagnostics: [] });
      expect(request.parameters).toEqual([
        { name: "note", where: "body › form", required: false },
        { name: "_method", where: "body › form", required: true, value: "delete" },
      ]);
      expect((await compose("document", rep, [], { values: { _method: "patch" } })).raw).toContain("\r\n\r\n_method=patch");
      expect((await compose("rest", { discriminator: { in: "header", nameOrPath: "X-HTTP-Method-Override", value: "DELETE" } })).raw).toContain("X-HTTP-Method-Override: DELETE");
    });

    it("can be pasted back from their cURL command", async () => {
      const rep = { requestContentType: "application/json", parameters: [{ name: "X-A", in: "header" }, { name: "X-Empty", in: "header" }, { name: "n", in: "body", bodyPath: "/n" }] };
      const request = await compose("rest", rep, [{ parameter: "X-A", literal: "it's" }, { parameter: "X-Empty", literal: "" }, { parameter: "n", literal: 1 }]);
      const pasted = parseCurl(request.curl);
      expect(pasted).toMatchObject({ method: "POST", url: request.url, body: '{\n  "n": 1\n}' });
      expect(pasted.headers.map((h) => `${h.name}: ${h.value}`)).toEqual(["Host: p.test", "X-A: it's", "X-Empty: ", "Content-Type: application/json"]);
    });

    it("indent JSON, keep the parameters' order and mark payload positions", async () => {
      const parameters = ["a", "b", "c", "d"].map((name) => ({ name, in: "body", bodyPath: `/${name}` }));
      const request = await compose("rest", { parameters }, [{ parameter: "c", fuzz: { payloadSet: "sqli" } }, { parameter: "b", external: { prompt: "Code from the SMS" } }]);
      expect(request.raw.split("\r\n\r\n")[1]).toBe('{\n  "c": "§c§",\n  "b": "${b}"\n}');
      expect(request.parameters.map((p) => p.name)).toEqual(["a", "b", "c", "d"]);
      expect(request.unresolved).toEqual(["c is an insertion point (sqli).", "b is supplied by the tester: Code from the SMS"]);
    });

    it("say what they could not write", async () => {
      const request = await compose("rest", { parameters: [{ name: "X-A", in: "header" }, { name: "q", in: "query" }] }, [{ parameter: "X-A", literal: "1\r\nX-B: 2" }, { parameter: "q", variable: "gone" }]);
      expect(request.raw).toContain("POST /issues/5?q=${q} HTTP/1.1\r\nHost: p.test\r\nX-A: 1 X-B: 2\r\n");
      expect(request.unresolved).toEqual(["Variable gone is not declared on the Observation."]);
      expect(request.diagnostics).toEqual(["A line break in the URL or a header is written as a space."]);
    });
  });

  it("lets a doNotFuzz parameter be given a value, but not the State's session values", async () => {
    const { Graph } = await import("@wasms/core");
    const docs = structuredClone((await new BundledBackend().loadApp("soap-service")).documents);
    const voidInvoice = docs.find((d) => d.doc.id === "int_01M8WK6T0C000000000000000C")!.doc as unknown as { representation: { parameters: Array<{ name: string; hints?: object }> }; observations: Array<{ id: string }> };
    voidInvoice.representation.parameters.find((p) => p.name === "reason")!.hints = { doNotFuzz: true };
    const graph = new Graph(docs);
    const interaction = graph.get("int_01M8WK6T0C000000000000000C") as Parameters<typeof composeRequest>[1]["interaction"];
    const observationId = voidInvoice.observations[0]!.id;
    const request = composeRequest(graph, { interaction, observationId, values: { reason: "composer-override" } })!;
    expect(request.parameters.map((p) => p.name)).toContain("reason");
    expect(request.raw).toContain("composer-override");
    expect(request.parameters.map((p) => p.name)).not.toContain("wsse:Security/wsse:UsernameToken/wsse:Password");
  });
});
