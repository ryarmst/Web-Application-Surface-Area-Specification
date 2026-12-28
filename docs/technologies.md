# Technologies

A **Technology** (`tec_`) records one product the Application is believed to use, such as a server, framework, parser or database: what gave it away, and where it applies. A tester can then choose payloads for what is actually behind an endpoint, or find what to retest when a product has a new vulnerability.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/technology.json",
  "id": "tec_01M8QEDC230000000000000023",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "body-parser",
  "product": "body-parser",
  "category": "parser",
  "indicators": [
    {
      "description": "Malformed JSON returns a stack trace that names node_modules/body-parser/lib/types/json.js.",
      "seenAtRef": "int_01M8QEDC0X000000000000000X",
      "evidence": ["sha256:f040a465…"]
    }
  ],
  "appliesTo": { "interactionRefs": ["int_01M8QEDC0X000000000000000X"] },
  "provenance": { "origin": "observed", "verified": true, "confidence": 0.95 }
}
```

| Field | Meaning |
| --- | --- |
| `product` | Term from [`registry/technologies.json`](../registry/technologies.json), or your own. Required. |
| `version` | As seen, such as `2.15.2` or `2.x`. Leave it out when unknown. |
| `category` | Term from [`registry/technology-categories.json`](../registry/technology-categories.json), such as `framework` or `parser`. |
| `indicators` | What gave it away. Each has a `description`, and optionally `seenAtRef` (a Target Scope, Interface, Interaction or Observation) and `evidence`. |
| `appliesTo` | Where it is believed to be used. |

One product in two versions is two Technologies.

## Seen at and applies to

An error on `POST /orders` proves that a parser is used there. That it reads every JSON body on the API is a conclusion. `indicators` records the first and `appliesTo` the second.

`appliesTo` selects with one or more of these fields, and **any** match counts:

| Field | Selects |
| --- | --- |
| `targetScopeRefs` | Everything on these Target Scopes |
| `interfaceRefs` | Everything on these Interfaces |
| `interactionRefs` | These Interactions |
| `parameters` | Single parameters (`interactionRef` and `parameter`), for a component that handles one field, such as XML inside a JSON body |

Without `appliesTo`, the reach is **not known yet**. It does not mean the whole Application.

`technologiesOf(graph, interaction)` in `@wasms/core` lists what concerns an Interaction, and says whether each Technology applies to it or was only seen there.

## How sure you are

[Provenance](identifiers.md) holds the confidence. "The error names body-parser" is `origin: "observed"`. "The error format looks like body-parser" is `origin: "inferred"`, with a lower `confidence`.

## Controls and Findings

- A [Control](controls.md) names the product it is with `technologyRef`, so its version and evidence are recorded once.
- A vulnerable version is a [Finding](findings.md) that targets the Technology. The leaky error message itself is a separate `information-disclosure` Finding.

WASMS does not look up vulnerabilities for a version, or detect technologies in imported traffic.
