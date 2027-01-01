import { Graph, type Interaction, type Provenance, type WasmsDocument } from "@wasms/core";
import type { MappingProblem } from "@wasms/materialize";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import App from "../../App";
import { Changeset } from "../../model/edit";
import { explorerStore } from "../../store/explorer";
import { layoutStore } from "../../store/layout";
import { accept, brief, cardsOf, comment, countQuestions, fieldLabel, parametersOf, seenIn, shows, withdraw, type Card } from "./model";
import { sameClaims } from "./useMapping";

const APP = "app_01M8QEDC00000000000000000A";
const HASH = (n: number) => `sha256:${String(n).repeat(64)}`;
const seen = (confidence = 0.8, more: Partial<Provenance> = {}): Provenance => ({ origin: "observed", verified: false, confidence, source: "wasms import har", ...more });
const id = (prefix: string, n: number) => `${prefix}_01M8QEDC0000000000000000${String(n).padStart(2, "0")}`;
const doc = (fields: Record<string, unknown>) => ({ applicationRef: APP, name: fields.id, provenance: seen(), ...fields }) as unknown as WasmsDocument;
const interaction = (n: number, fields: Record<string, unknown> = {}) =>
  doc({ id: id("int", n), interfaceRef: id("ifc", 1), protocol: "rest", representation: { kind: "rest", method: "GET", path: `/things/${n}`, parameters: [{ name: "q", in: "query" }] }, ...fields });
const observation = (n: number, fields: Record<string, unknown> = {}) => ({ id: id("obs", n), stateRef: id("st", 1), disposition: "allowed", evidence: [{ ref: HASH(n), role: "first" }], ...fields });
const graphOf = (...docs: WasmsDocument[]) => new Graph(docs.map((d) => ({ doc: d })));
const card = (graph: Graph, of: string, problems: MappingProblem[] = []) => cardsOf(graph, problems).find((c) => c.id === of)!;
const open = (c: Card) => shows("open", c);
/** The graph after a decision on the board. */
const decide = (graph: Graph, change: (set: Changeset) => void) => {
  const set = new Changeset(graph);
  change(set);
  return graphOf(...[...graph.documents.values()].map(({ doc: d }) => set.upsert.find((u) => u.id === d.id) ?? d));
};
const reviewOf = (graph: Graph, of: string) => ((graph.get(of) ?? graph.observation(of)?.observation) as { provenance?: Provenance }).provenance?.review;

describe("which facts the board shows", () => {
  it("asks a person about questions, failed checks and what the source was unsure of, in that order", () => {
    const graph = graphOf(
      interaction(1),
      interaction(2, { provenance: seen(0.3) }),
      interaction(3),
      interaction(4, { observations: [observation(1, { provenance: seen(0.9, { review: { state: "question", note: "Whose is it?" } }) })] }),
      interaction(5),
    );
    const problem = (of: number, level: "error" | "warning"): MappingProblem => ({ rule: "WASMS-M003", level, message: "Not modelled: q", interaction: id("int", of), exchanges: [HASH(1)] });
    const cards = cardsOf(graph, [problem(5, "warning"), problem(3, "error")]);
    expect(cards.map((c) => c.id)).toEqual([4, 3, 5, 2, 1].map((n) => id("int", n)));
    expect(cards.filter(open)).toHaveLength(4);
    expect(cards.filter((c) => shows("all", c))).toHaveLength(5);
    expect(cards[0]!.questions).toEqual([{ id: id("obs", 1), text: "Whose is it?" }]);
    expect(countQuestions(graph)).toBe(1);
  });

  it("does not ask about a model's default confidence, about behaviours, or about what a person wrote", () => {
    const graph = graphOf(
      doc({ id: id("shp", 1), provenance: seen(0.5, { source: "llm" }) }),
      doc({ id: id("fnd", 1), kind: "behavior", provenance: seen(0.2) }),
      doc({ id: id("fnd", 2), kind: "vulnerability", provenance: seen(0.2) }),
      doc({ id: id("rol", 1), provenance: seen(0.1, { origin: "manual" }) }),
      doc({ id: id("rol", 2), provenance: seen(0.1, { verified: true }) }),
    );
    expect(cardsOf(graph).filter(open).map((c) => c.id)).toEqual([id("fnd", 2)]);
    expect(shows("all", card(graph, id("rol", 1)))).toBe(false);
    expect(shows("all", card(graph, id("fnd", 1)))).toBe(true);
  });
});

describe("what a person decides", () => {
  const graph = graphOf(
    interaction(1, {
      observations: [
        observation(1),
        observation(2, { provenance: seen(0.9, { review: { state: "question", note: "Is 404 a refusal?" }, evidence: [HASH(2)] }) }),
        observation(3, { provenance: seen(0.9) }),
      ],
    }),
  );
  const INT = id("int", 1);

  it("accepts an Interaction with every Observation that has a status of its own", () => {
    const after = decide(graph, (set) => accept(set, INT));
    for (const of of [INT, id("obs", 2), id("obs", 3)]) expect(reviewOf(after, of)).toEqual({ state: "accepted" });
    // The first inherits it.
    expect(after.observation(id("obs", 1))!.observation.provenance).toBeUndefined();
    const c = card(after, INT);
    expect([shows("all", c), shows("accepted", c)]).toEqual([false, true]);
    // What the checks say was on the card, so it does not come back for it.
    expect(shows("open", card(after, INT, [{ rule: "WASMS-M003", level: "error", message: "x", interaction: INT, exchanges: [] }]))).toBe(false);
    expect(reviewOf(decide(after, (set) => withdraw(set, INT, "accepted")), id("obs", 2))).toBeUndefined();
  });

  it("shows an accepted Interaction again when something nobody saw is added to it", () => {
    const after = decide(graph, (set) => accept(set, INT));
    const grown = decide(after, (set) => set.addObservation(INT, observation(4, { provenance: seen(0.9) })));
    expect(shows("all", card(grown, INT))).toBe(true);
  });

  it("sends one Observation back, with the question that the note answers", () => {
    const after = decide(graph, (set) => comment(set, id("obs", 2), "No: the id does not exist."));
    expect(reviewOf(after, id("obs", 2))).toEqual({ state: "rework", note: "No: the id does not exist.\n\nThis answers: Is 404 a refusal?" });
    const c = card(after, INT);
    expect([shows("open", c), shows("rework", c), shows("all", c)]).toEqual([false, true, true]);
    // Accepting the rest leaves the comment for the agent.
    const rest = decide(after, (set) => accept(set, INT));
    expect(reviewOf(rest, id("obs", 2))!.state).toBe("rework");
    expect(reviewOf(rest, INT)).toEqual({ state: "accepted" });
    expect(reviewOf(decide(rest, (set) => withdraw(set, INT, "rework")), id("obs", 2))).toBeUndefined();
  });

  it("gives an Observation that inherits its provenance one of its own, for a comment about it alone", () => {
    const accepted = decide(graph, (set) => accept(set, INT));
    const after = decide(accepted, (set) => comment(set, id("obs", 1), "This is Dev, not Carla"));
    expect(after.observation(id("obs", 1))!.observation.provenance).toEqual({ ...seen(), review: { state: "rework", note: "This is Dev, not Carla" } });
    expect(reviewOf(after, INT)).toEqual({ state: "accepted" });
  });

  it("is no reason to compare the traffic again", () => {
    expect(sameClaims(graph, decide(graph, (set) => accept(set, INT)))).toBe(true);
    expect(sameClaims(graph, decide(graph, (set) => set.set(INT, ["representation", "path"], "/other")))).toBe(false);
    expect(sameClaims(graph, graphOf())).toBe(false);
  });
});

describe("what a card says", () => {
  const graph = graphOf(
    doc({ id: id("ifc", 1), name: "API", protocol: "rest", targetScopeRef: id("tgt", 1) }),
    doc({ id: id("tgt", 1) }),
    doc({ id: id("st", 1), name: "Carla" }),
    interaction(1, { observations: [observation(1), observation(2)] }),
    interaction(2, { observations: [observation(3)] }),
  );

  it("finds one exchange for each Interaction of an Interface, and the results of a State", () => {
    const perInteraction = [
      { hash: HASH(1), via: id("int", 1) },
      { hash: HASH(3), via: id("int", 2) },
    ];
    expect(seenIn(graph, id("ifc", 1))).toEqual(perInteraction);
    expect(seenIn(graph, id("tgt", 1))).toEqual(perInteraction);
    expect(seenIn(graph, id("st", 1)).map((s) => s.via)).toEqual([1, 2, 3].map((n) => id("obs", n)));
  });

  it("writes stored values as text", () => {
    expect(brief(graph, [{ value: "member" }, { value: "librarian" }])).toBe("member; librarian");
    expect(brief(graph, { stateRef: id("st", 1), name: "x", on: true })).toBe("x, state Carla, on true");
    expect([fieldLabel("targetScopeRef"), fieldLabel("roleRefs"), fieldLabel("safety")]).toEqual(["Target scope", "Roles", "Safety"]);
    expect(parametersOf(graph.get(id("int", 1)) as Interaction)).toEqual([{ name: "q", where: "query" }]);
  });
});

describe("the board", () => {
  const LOGIN = "int_01M8QEDC0S000000000000000S";
  const store = () => explorerStore().getState();
  const board = () => screen.findByRole("region", { name: "Review" }, { timeout: 5000 });
  const key = (k: string) => fireEvent.keyDown(window, { key: k });
  const stored = (of = LOGIN) => (store().app!.graph.get(of) as unknown as { provenance: Provenance }).provenance.review;

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    layoutStore.getState().reset();
    window.location.hash = "#/app/simple-spa/surface";
    render(<App />);
    await waitFor(() => expect(store().app?.summary.slug).toBe("simple-spa"), { timeout: 5000 });
    const copy = await store().copyApp("simple-spa", "Reviewed");
    await act(async () => {
      window.location.hash = `#/app/${copy.slug}/review`;
      await store().openApp(copy.slug);
    });
    await waitFor(() => expect(store().app?.summary.slug).toBe(copy.slug), { timeout: 5000 });
    act(() => {
      const set = new Changeset(store().app!.graph);
      set.set(LOGIN, ["provenance"], seen(0.8, { source: "llm", review: { state: "question", note: "Is this the only way in?" } }));
      store().edit("Ask", set);
    });
  });

  it("shows a question with who got what, and takes an answer", async () => {
    const view = await board();
    const found = await within(view).findByRole("article", { name: "Log in" });
    expect(found.textContent).toContain("Is this the only way in?");
    expect(found.textContent).toContain("/auth/login");
    expect(within(found).getByRole("list", { name: "Results" }).textContent).toContain("allowed");
    expect(screen.getByRole("link", { name: /^Review/ }).textContent).toContain("1");

    key("c");
    fireEvent.change(within(found).getByRole("textbox", { name: /Your answer/ }), { target: { value: "No, there is SSO" } });
    fireEvent.click(within(found).getByRole("button", { name: "Send back" }));
    expect(stored()).toEqual({ state: "rework", note: "No, there is SSO\n\nThis answers: Is this the only way in?" });
    expect(within(view).queryByRole("article", { name: "Log in" })).toBeNull();
    fireEvent.click(within(view).getByRole("button", { name: /^Sent back/ }));
    fireEvent.click(await within(view).findByRole("button", { name: "Withdraw the comment" }));
    expect(stored()).toBeUndefined();
  });

  it("accepts with a key, which undo takes back, and leaves g a to the navigation", async () => {
    const view = await board();
    await within(view).findByRole("article", { name: "Log in" });
    key("g");
    key("a");
    expect(stored()!.state).toBe("question");
    act(() => {
      window.location.hash = `#/app/${store().app!.summary.slug}/review`;
    });
    await within(await board()).findByRole("article", { name: "Log in" });
    key("a");
    expect(stored()).toEqual({ state: "accepted" });
    act(() => store().undo());
    expect(stored()!.state).toBe("question");
  });

  it("accepts several cards at once", async () => {
    const view = await board();
    fireEvent.click(within(view).getByRole("button", { name: /^All unreviewed/ }));
    const before = within(view).getAllByRole("article").length;
    expect(before).toBeGreaterThan(5);
    fireEvent.click(within(view).getByRole("checkbox", { name: "Select every card" }));
    fireEvent.click(within(view).getByRole("button", { name: `Accept ${before} selected` }));
    await within(view).findByText("Everything was reviewed.");
    expect(store().history.undo.at(-1)!.label).toBe(`Accept ${before} objects`);
  });

  it("goes on to the next card, which the Inspector and the address follow", async () => {
    const view = await board();
    fireEvent.click(within(view).getByRole("button", { name: /^All unreviewed/ }));
    const names = () => within(view).getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    const at = () => view.querySelector('[aria-current="true"]')?.getAttribute("aria-label");
    const [, second, third, fourth] = names();
    key("j");
    key("j");
    expect(at()).toBe(third);
    key("a");
    await waitFor(() => expect(at()).toBe(fourth));
    expect(names().slice(1, 3)).toEqual([second, fourth]);
    const followed = view.querySelector<HTMLElement>('[aria-current="true"]')!.dataset.card!;
    expect(window.location.hash).toContain(`/review/${followed}?`);
    expect(window.location.hash).toContain(`sel=${followed}`);
  });

  it("keeps a card in place while its form is open", async () => {
    const view = await board();
    const found = await within(view).findByRole("article", { name: "Log in" });
    fireEvent.click(within(found).getByRole("button", { name: "Edit" }));
    const name = await within(found).findByRole("textbox", { name: "Name" }, { timeout: 5000 });
    fireEvent.change(name, { target: { value: "Sign in" } });
    fireEvent.blur(name);
    const renamed = await within(view).findByRole("article", { name: "Sign in" });
    expect(within(renamed).getByRole("button", { name: "Close the form" })).toBeTruthy();
    fireEvent.click(within(renamed).getByRole("button", { name: /^Accept/ }));
    expect(stored()).toEqual({ state: "accepted" });
    expect(within(view).queryByRole("article", { name: "Sign in" })).toBeNull();
  });
});

