import { Graph, lintGraph, registries, validateDocument, type Workflow } from "@wasms/core";
import { describe, expect, it } from "vitest";
import { BundledBackend } from "./backends/bundled";
import { addComputation, addOutput, addStep, blocksOf, connect, moveStep, NEW_PORT, place, removeStep, renameStep, responseValues, ruleId, setFunction, setInput, type Block, type Link } from "./views/workflows/model";
import { COMPUTATIONS } from "./views/workflows/computations";
import { addRule, moveRule, setCriteria, setOtherwise, setTarget, split } from "./views/workflows/rules";

const load = async (slug: string) => new Graph((await new BundledBackend().loadApp(slug)).documents.map((d) => d.doc));
const SIGN_IN = "wf_01M8Z5KH0S000000000000000S";
const ORDER = "wf_01M8QEDC120000000000000012";
const wfOf = (graph: Graph, id: string) => structuredClone(graph.get(id)) as Workflow;
const reads = (b: { links: Link[] }) => b.links.map((l) => `${l.from}.${l.output}>${l.to}.${l.input}${l.late ? " late" : ""}`);

/** Lines that touch a block they do not join, run at an angle, or run over another line from a different output. */
function faults(blocks: Block[], links: Link[]): string[] {
  const { boxes, routes } = place(blocks, links, true);
  const out: string[] = [];
  const drawn = [
    ...links,
    ...blocks.flatMap((b) => b.rules.filter((r) => r.to).map((r) => ({ id: ruleId(b.id, r.id), from: b.id, output: r.id }))),
  ];
  const parts: Array<{ link: (typeof drawn)[number]; a: { x: number; y: number }; b: { x: number; y: number } }> = [];
  for (const link of drawn) {
    const { points } = routes.get(link.id)!;
    points.slice(1).forEach((b, i) => {
      const a = points[i]!;
      if (a.x !== b.x && a.y !== b.y) out.push(`${link.id} at an angle`);
      for (const [id, box] of boxes) if (Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width && Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height) out.push(`${link.id} crosses ${id}`);
      parts.push({ link, a, b });
    });
  }
  for (const [i, p] of parts.entries())
    for (const q of parts.slice(i + 1)) {
      if (p.link.id === q.link.id || (p.link.from === q.link.from && p.link.output === q.link.output)) continue;
      const over = (k: "x" | "y", o: "x" | "y") => p.a[o] === p.b[o] && q.a[o] === q.b[o] && p.a[o] === q.a[o] && Math.min(Math.max(p.a[k], p.b[k]), Math.max(q.a[k], q.b[k])) > Math.max(Math.min(p.a[k], p.b[k]), Math.min(q.a[k], q.b[k]));
      if (over("x", "y") || over("y", "x")) out.push(`${p.link.id} runs over ${q.link.id}`);
    }
  return out;
}

describe("Workflow editor", () => {
  it("draws a Workflow's steps with what they take and give", async () => {
    const graph = await load("oauth-flow");
    const drawn = blocksOf(graph, wfOf(graph, SIGN_IN));
    expect(drawn.blocks.map((b) => b.title)).toEqual(["Workflow inputs", "authorize", "login", "callback", "token", "Workflow outputs"]);
    expect(reads(drawn)).toEqual([
      "inputs.username>steps/1.username",
      "inputs.password>steps/1.password",
      "steps/1.code>steps/2.code",
      "steps/0.state>steps/2.state",
      "steps/1.code>steps/3.code",
      "steps/0.verifier>steps/3.code_verifier",
      "steps/3.accessToken>outputs.accessToken",
      "steps/3.refreshToken>outputs.refreshToken",
    ]);
    expect(drawn.blocks[4]!.inputs.find((p) => p.name === "grant_type")).toMatchObject({ fallback: "Observation" });
    // Without an Observation, the Interaction's own discriminator gives the value.
    const bare = wfOf(graph, SIGN_IN);
    for (const step of bare.steps) delete step.observationRef;
    expect(blocksOf(graph, bare).blocks[4]!.inputs.find((p) => p.name === "grant_type")).toMatchObject({ required: true, fallback: "Interaction" });
    expect(faults(drawn.blocks, drawn.links)).toEqual([]);
  });

  it("keeps lines off blocks and off each other when every step reads every earlier one, or a later one", () => {
    const names = ["a", "b", "c", "d", "e"];
    const blocks: Block[] = names.map((id) => ({ id, kind: "step", title: id, inputs: names.map((name) => ({ name, required: true })), outputs: names.map((name) => ({ name, own: true })), rules: names.map((to, i) => ({ id: `onSuccess/${i}`, outcome: "onSuccess", when: "if", condition: "", then: to, to })) }));
    const links = names.flatMap((from, i) => names.flatMap((to, j) => (i === j ? [] : [{ id: `${from}>${to}`, from, to, output: to, input: from, exact: true, late: i > j }])));
    expect(faults(blocks, links)).toEqual([]);
  });

  it("adds, connects, renames and moves steps, leaving a valid Workflow", async () => {
    const graph = await load("simple-spa");
    const wf = wfOf(graph, ORDER);
    const get = graph.interactions.find((i) => i.name === "Get order")!;
    const id = addStep(wf, get);
    expect(id).toBe("steps/2");
    expect(wf.steps[2]).toMatchObject({ stepId: "getOrder", interactionRef: get.id });
    connect(wf, "steps/0", "orderId", id, "orderId");
    connect(wf, id, "total", "outputs", NEW_PORT);
    connect(wf, "inputs", NEW_PORT, "steps/0", "items");
    expect(wf.steps[2]!.bindings).toEqual([{ target: "orderId", expression: "$steps.create.outputs.orderId" }]);
    expect(wf.outputs).toEqual({ orderId: "$steps.create.outputs.orderId", total: "$steps.getOrder.outputs.total" });
    expect(wf.inputs).toEqual([{ name: "items", required: true }]);

    wf.steps[1]!.onFailure = [{ name: "again", type: "goto", stepId: "create", criteria: [{ condition: "$steps.create.outputs.orderId == null" }] }];
    renameStep(wf, "steps/0", "place");
    expect(JSON.stringify(wf)).not.toContain("$steps.create.");
    expect(wf.steps[1]!.onFailure![0]!.stepId).toBe("place");
    const others = [...graph.documents.keys()].filter((d) => d !== wf.id).map((d) => graph.get(d)!);
    expect(lintGraph(new Graph([...others, wf])).filter((f) => f.id === wf.id && f.level === "error")).toEqual([]);

    expect(moveStep(wf, "steps/0", 2)).toBe("steps/2");
    expect(wf.steps.map((s) => s.stepId)).toEqual(["view", "getOrder", "place"]);
    expect(reads(blocksOf(graph, wf)).filter((r) => r.endsWith("late"))).toHaveLength(2);
  });

  it("removes a step with the connections that read it, and nothing else", async () => {
    const graph = await load("oauth-flow");
    const wf = wfOf(graph, SIGN_IN);
    setInput(wf, "steps/3", "redirect_uri", { expression: "https://x.test/{$steps.login.outputs.code}" });
    expect(removeStep(wf, "steps/1")).toBe(2);
    expect(wf.steps.map((s) => s.bindings?.map((b) => b.target))).toEqual([undefined, ["state"], ["code_verifier", "redirect_uri"]]);
    // Text built around the removed value stays, and shows that nothing provides it.
    expect(wf.outputs).toEqual({ accessToken: "$steps.token.outputs.accessToken", refreshToken: "$steps.token.outputs.refreshToken" });
  });

  it("suggests response values and names new outputs after them", async () => {
    const graph = await load("simple-spa");
    const wf = wfOf(graph, ORDER);
    const id = addStep(wf, graph.interactions.find((i) => i.name === "Create order")!);
    expect(responseValues(graph, wf.steps[2]!)).toContain("$response.body#/id");
    addOutput(wf, id, "$response.body#/id", ["orderId"]);
    addOutput(wf, id, "$response.header.Location", ["orderId", "id"]);
    addOutput(wf, id, "$response.body#/other/id", ["orderId", "id", "location"]);
    expect(Object.keys(wf.steps[2]!.outputs!)).toEqual(["id", "location", "id2"]);
  });

  it("builds IF/ELSE rules that stay valid and keep the otherwise last", async () => {
    const graph = await load("oauth-flow");
    const wf = wfOf(graph, SIGN_IN);
    setOtherwise(wf, "steps/1", "onSuccess", "end");
    addRule(wf, "steps/1", "onSuccess", "step:token");
    addRule(wf, "steps/1", "onSuccess", "step:callback");
    addRule(wf, "steps/1", "onFailure", "retry");
    const login = () => wf.steps[1]!;
    expect(login().onSuccess!.map((a) => [a.name, a.type, !!a.criteria])).toEqual([["goto-token", "goto", true], ["goto-callback", "goto", true], ["end", "end", false]]);
    expect(login().onFailure).toEqual([{ name: "retry", type: "retry", retryLimit: 3, criteria: [{ condition: "$statusCode == 500" }] }]);
    const others = [...graph.documents.keys()].filter((d) => d !== wf.id).map((d) => graph.get(d)!);
    expect(lintGraph(new Graph([...others, wf])).filter((f) => f.id === wf.id && f.level === "error")).toEqual([]);
    expect(validateDocument(wf).errors).toEqual([]);

    const drawn = blocksOf(graph, wf);
    expect(drawn.blocks[2]!.rules.map((r) => `${r.when} → ${r.then}`)).toEqual(["if status == 302 → token", "else if status == 302 → callback", "else → end", "failed, status == 500 → retry 3×"]);
    expect(faults(drawn.blocks, drawn.links)).toEqual([]);
    // Login never simply carries on to callback, so the order line between them goes.
    expect(place(drawn.blocks, drawn.links, true).order).toEqual([1, 2, 4, 5]);

    // Without conditions a rule has no criteria at all: an empty list would never match.
    setCriteria(wf, "steps/1", "onSuccess", 0, []);
    expect(login().onSuccess![0]).toEqual({ name: "goto-token", type: "goto", stepId: "token" });
    expect(blocksOf(graph, wf).blocks[2]!.rules[1]!.problem).toContain("Never reached");
    moveRule(wf, "steps/1", "onSuccess", 0, 1);
    setOtherwise(wf, "steps/1", "onSuccess", undefined);
    expect(split(login().onSuccess).otherwise?.stepId).toBe("token");
  });

  it("keeps names people wrote, and follows renamed and removed steps", async () => {
    const graph = await load("oauth-flow");
    const wf = wfOf(graph, SIGN_IN);
    wf.steps[1]!.onSuccess = [{ name: "no second factor", type: "goto", stepId: "callback", criteria: [{ condition: "$statusCode == 302" }] }];
    addRule(wf, "steps/1", "onSuccess", "step:callback");
    setTarget(wf, "steps/1", "onSuccess", 0, "step:token");
    expect(wf.steps[1]!.onSuccess!.map((a) => [a.name, a.stepId])).toEqual([["no second factor", "token"], ["goto-callback", "callback"]]);
    renameStep(wf, "steps/2", "back");
    expect(wf.steps[1]!.onSuccess![1]).toMatchObject({ name: "goto-back", stepId: "back" });
    removeStep(wf, "steps/2");
    expect(wf.steps[1]!.onSuccess!.map((a) => a.stepId)).toEqual(["token"]);
  });

  it("does not call a value late when a branch loops back to its reader", async () => {
    const graph = await load("simple-spa");
    const wf = wfOf(graph, ORDER);
    moveStep(wf, "steps/0", 1);
    expect(blocksOf(graph, wf).links[0]!.late).toBe(true);
    addRule(wf, "steps/1", "onSuccess", "step:view");
    expect(blocksOf(graph, wf).links[0]!.late).toBe(false);
  });

  it("computes a value between steps, leaving a valid Workflow", async () => {
    const graph = await load("oauth-flow");
    const wf = wfOf(graph, SIGN_IN);
    expect(addComputation(wf, 2)).toBe("steps/2");
    connect(wf, "steps/1", "code", "steps/2", "from");
    setFunction(wf, "steps/2", "base64-decode");
    connect(wf, "steps/2", "value", "steps/3", "code");
    expect(wf.steps[2]).toEqual({ stepId: "compute", computed: { fn: "base64-decode", args: { input: { expression: "$steps.login.outputs.code" } } } });
    addRule(wf, "steps/2", "onSuccess", "step:token");
    const drawn = blocksOf(graph, wf);
    expect(reads(drawn)).toEqual(expect.arrayContaining(["steps/1.code>steps/2.input", "steps/2.value>steps/3.code"]));
    expect(drawn.blocks[3]!.rules[0]!.when).toBe("if value == 1");
    expect(faults(drawn.blocks, drawn.links)).toEqual([]);
    expect(validateDocument(wf).errors).toEqual([]);
    const others = [...graph.documents.keys()].filter((d) => d !== wf.id).map((d) => graph.get(d)!);
    expect(lintGraph(new Graph([...others, wf])).filter((f) => f.id === wf.id && f.level === "error")).toEqual([]);

    // Renaming and removing steps reach into computations too.
    renameStep(wf, "steps/1", "signIn");
    expect(wf.steps[2]!.computed!.args).toEqual({ input: { expression: "$steps.signIn.outputs.code" } });
    removeStep(wf, "steps/1");
    expect(wf.steps[1]!.computed).toEqual({ fn: "base64-decode" });
  });

  it("offers every registered function with the arguments the registry lists", () => {
    const listed = (registries["computed-functions"]!.entries as unknown as Array<{ term: string; parameters?: object }>).map((e) => [e.term, Object.keys(e.parameters ?? {}).sort()]);
    expect(Object.entries(COMPUTATIONS).map(([fn, c]) => [fn, c.args.map((a) => a.name).sort()]).sort()).toEqual(listed.sort());
  });
});
