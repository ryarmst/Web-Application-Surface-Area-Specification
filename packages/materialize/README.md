# @wasms/materialize

Turns a WASMS Interaction (and optionally one of its Observations and a State) into an engine-neutral **request template**: the request with its base values, plus one slot per value the spec describes. Each slot gives a locator chain from the wire inward, where its base value came from, what must still be supplied at run time, and whether it may be used as an insertion point.

It supports the `rest`, `document`, `graphql` and `soap` protocols. It never sends traffic and never resolves secrets. The output format is `wasms-request-template/1`, described in [docs/materialization.md](../../docs/materialization.md).

```ts
import { loadFolder } from "@wasms/core/node";
import { materialize } from "@wasms/materialize";

const { graph } = await loadFolder("examples/simple-spa");
const template = materialize(graph, {
  interactionId: "int_01M8QEDC0W000000000000000W",
  observationId: "obs_01M8QEDC1D000000000000001D",
});
```

From the command line:

```bash
node packages/cli/dist/cli.js materialize examples/simple-spa int_01M8QEDC0W000000000000000W obs_01M8QEDC1D000000000000001D
```

`toRawRequest(template)` and `toCurl(template)` write a template as text for Burp or a shell, for all four protocols; `openSlots(template)` lists the values still to supply. The explorer's composer uses `@wasms/rest-transformer`, which covers `rest` and `document`.
