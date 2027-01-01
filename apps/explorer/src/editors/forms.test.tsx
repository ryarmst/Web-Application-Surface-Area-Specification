// The forms for the members of ADRs 0033 to 0037: an edit through a form changes what it names and keeps everything else.
import { Graph, type Interaction, type WasmsDocument } from "@wasms/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { BrowserBackend } from "../backends/browser";
import { BundledBackend } from "../backends/bundled";
import { Workspace } from "../backends/workspace";
import { manualProvenance, type Doc } from "../model/edit";
import { createExplorerStore, explorerStore, resetExplorerStore } from "../store/explorer";
import { interactionRows } from "../views/surface/columns";
import { ObjectForm } from "./ObjectForm";

const LOGIN = "int_01M8QEDC0S000000000000000S";
const PROFILE = "int_01M8QEDC0T000000000000000T";
const GET_ORDER = "int_01M8QEDC0W000000000000000W";
const API = "ifc_01M8QEDC030000000000000003";

/** Get order with every new member, and members that no form knows. */
function full(stored: WasmsDocument): Doc {
  const doc = structuredClone(stored) as unknown as Doc;
  const rep = doc.representation as Doc;
  const [orderId, ...rest] = rep.parameters as Doc[];
  rep.method = "QUERY";
  rep.parameters = [
    { ...orderId, default: { computed: { fn: "extract", args: { from: "x" } }, futureMember: 1 } },
    ...rest,
    { name: "checksum", in: "x-trailer", shape: { kind: "x-protobuf", message: "Order" }, default: { generated: { strategy: "uuid" } } },
    { name: "expand", in: "query", shape: { kind: "string" }, default: { literal: "items" } },
  ];
  doc.direction = "outbound";
  doc.triggeredBy = [LOGIN];
  doc.operation = { ...(doc.operation as Doc), futureMember: "kept" };
  doc.intendedAccess = (doc.intendedAccess as Doc[]).map((rule, i) => ({ ...rule, futureMember: i, provenance: { origin: "inferred", verified: false, confidence: 0.5, source: "llm:test" } }));
  const [first, ...others] = doc.observations as Doc[];
  doc.observations = [{ ...first, outcomes: [{ effect: "side-effect", outboundRef: PROFILE }] }, ...others];
  return doc;
}

const get = (id: string) => explorerStore().getState().app!.graph.get(id) as unknown as Doc;

describe("forms for the 1.0 members", () => {
  let before: Doc;

  beforeEach(async () => {
    const store = createExplorerStore(new Workspace([new BundledBackend(), new BrowserBackend(new IDBFactory())]));
    const copy = await store.getState().copyApp("simple-spa");
    await store.getState().openApp(copy.slug);
    resetExplorerStore(store);
    before = full(store.getState().app!.graph.get(GET_ORDER)!);
    expect(store.getState().edit("Set up", { upsert: [structuredClone(before) as unknown as WasmsDocument], removed: [] })).toBe(true);
  });

  const commit = (label: string, value: string) => {
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };

  it("an edit to an unrelated field keeps every new member, and members the form does not know", () => {
    render(<ObjectForm id={GET_ORDER} />);
    commit("Name", "Read one order");
    commit("Path", "/orders/{orderId}/");
    expect(get(GET_ORDER)).toEqual({ ...before, name: "Read one order", representation: { ...(before.representation as Doc), path: "/orders/{orderId}/" } });
  });

  it("shows what the Interaction has: operation, direction, what triggers it, rules and defaults", () => {
    render(<ObjectForm id={GET_ORDER} />);
    expect((screen.getByLabelText("Action") as HTMLSelectElement).value).toBe("read");
    expect((screen.getByLabelText("Scope") as HTMLSelectElement).value).toBe("instance");
    expect((screen.getByLabelText("Direction") as HTMLSelectElement).value).toBe("outbound");
    expect(screen.getByRole("button", { name: "Remove Log in" })).toBeTruthy();
    expect((screen.getByLabelText("Method") as HTMLInputElement).value).toBe("QUERY");
    expect((screen.getByLabelText("Rule 1 who") as HTMLSelectElement).value).toBe("role");
    expect((screen.getByLabelText("Rule 3 who") as HTMLSelectElement).value).toBe("anyone");
    expect(screen.getAllByText("Written by: inferred · llm:test · unverified")).toHaveLength(3);
    // A default the form has no fields for is shown as it is.
    expect((screen.getByLabelText("Parameter 1 default") as HTMLSelectElement).value).toBe("computed");
    expect(screen.getByText('{"fn":"extract","args":{"from":"x"}}')).toBeTruthy();
    // A location and a Shape Kind outside the lists are shown as custom names.
    expect((screen.getByLabelText("Parameter 2 location custom name") as HTMLInputElement).value).toBe("x-trailer");
    expect((screen.getAllByLabelText("Kind custom name")[0] as HTMLInputElement).value).toBe("x-protobuf");
  });

  it("each form edit changes one member", () => {
    render(<ObjectForm id={GET_ORDER} />);
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "collection" } });
    fireEvent.change(screen.getByLabelText("Rule 1 objects"), { target: { value: "any" } });
    commit("Rule 3 note", "Nothing is public.");
    fireEvent.change(screen.getByLabelText("Parameter 3 default"), { target: { value: "roleRelative" } });
    fireEvent.change(screen.getByLabelText("Ownership"), { target: { value: "other" } });
    commit("Parameter 1 name", "id");
    const after = get(GET_ORDER);
    const rules = before.intendedAccess as Doc[];
    const params = (before.representation as Doc).parameters as Doc[];
    expect(after.operation).toEqual({ ...(before.operation as Doc), scope: "collection" });
    expect(after.intendedAccess).toEqual([{ ...rules[0], objects: "any", provenance: manualProvenance() }, rules[1], { ...rules[2], note: "Nothing is public." }]);
    expect((after.representation as Doc).parameters).toEqual([{ ...params[0], name: "id" }, params[1], { ...params[2], default: { roleRelative: { ownership: "other" } } }]);
    // Nothing else moved.
    expect({ ...after, operation: 0, intendedAccess: 0, representation: 0 }).toEqual({ ...before, operation: 0, intendedAccess: 0, representation: 0 });
  });

  it("removes a default, a rule and the operation, and turns an outbound Interaction back", () => {
    render(<ObjectForm id={GET_ORDER} />);
    fireEvent.change(screen.getByLabelText("Parameter 3 default"), { target: { value: "" } });
    expect(((get(GET_ORDER).representation as Doc).parameters as Doc[])[2]).not.toHaveProperty("default");
    fireEvent.change(screen.getByLabelText("Direction"), { target: { value: "inbound" } });
    expect(get(GET_ORDER)).not.toHaveProperty("direction");
    // What triggers it stays in view while it is there, so that it can be removed.
    fireEvent.click(screen.getByRole("button", { name: "Remove Log in" }));
    expect(get(GET_ORDER)).not.toHaveProperty("triggeredBy");
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "" } });
    expect(get(GET_ORDER)).not.toHaveProperty("operation");
    expect(screen.queryByLabelText("Scope")).toBeNull();
  });

  it("a rule is in the model only once it says who it is about", () => {
    render(<ObjectForm id={PROFILE} />);
    fireEvent.click(screen.getByRole("button", { name: "Rule" }));
    expect(get(PROFILE).intendedAccess).toEqual([{ who: { anyone: true }, access: "denied", provenance: manualProvenance() }]);
    fireEvent.change(screen.getByLabelText("Rule 1 who"), { target: { value: "role" } });
    expect(get(PROFILE)).not.toHaveProperty("intendedAccess");
    expect(screen.getByText("Not saved until it names a Role.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Rule 1 who"), { target: { value: "authenticated" } });
    expect(get(PROFILE).intendedAccess).toEqual([{ who: { authenticated: true }, access: "denied", provenance: manualProvenance() }]);
  });

  it("offers a transport only where the protocol has more than one", () => {
    const { unmount } = render(<ObjectForm id={API} />);
    expect(screen.queryByLabelText("Transport")).toBeNull();
    unmount();
    const store = explorerStore().getState();
    store.edit("GraphQL", { upsert: [{ ...get(API), protocol: "graphql" } as unknown as WasmsDocument], removed: [] });
    render(<ObjectForm id={API} />);
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "websocket" } });
    expect(get(API).transport).toBe("websocket");
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "" } });
    expect(get(API)).not.toHaveProperty("transport");
  });

  it("the Surface rows say what an Interaction does and which States contradict its rules", () => {
    const graph = explorerStore().getState().app!.graph;
    const profile = { ...(graph.get(PROFILE) as Interaction), intendedAccess: [{ who: { anyone: true as const }, access: "denied" as const }] };
    const rows = interactionRows(new Graph([...[...graph.documents.values()].map((d) => d.doc).filter((d) => d.id !== PROFILE), profile]), new Map());
    expect(rows.find((r) => r.id === GET_ORDER)!.does).toBe("read Order (instance)");
    expect([...rows.find((r) => r.id === PROFILE)!.contradicts]).toEqual([graph.states.find((s) => s.name === "Customer A")!.id]);
    expect(rows.filter((r) => r.contradicts.size).map((r) => r.id)).toEqual([PROFILE]);
  });
});
