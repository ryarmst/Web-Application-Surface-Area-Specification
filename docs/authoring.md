# Authoring a Model

Most of a model can come from importers: `wasms import har`, `burp` and `openapi` write into a store or a folder ([packages/import](../packages/import/README.md)). A language model can query a model through `wasms mcp`, and create or edit objects of a model in a store ([packages/mcp](../packages/mcp/README.md)). To have an agent do the mapping, see [Map an application with an agent](agent-mapping.md). You author or refine models as JSON files with the `wasms` CLI, or in the Explorer under `wasms serve`, on folders or on a store (see Step 6).

Because WASMS schemas validate **structure only** ([Validation](validation.md)), you can start small—with rough drafts and zero Observations—and build up coverage iteratively using `wasms lint` and `wasms matrix`.

---

## Setup

Build the workspace once from the repository root:

```bash
npm install && npm run build
```

```bash
npx wasms --help
```

*(From another directory, run `node <repository>/packages/cli/dist/cli.js` in place of `npx wasms`.)*

---

## Step 1: Create the Application & Target Scope

`wasms init` writes the first files: the Application, one Target Scope, one Interface and an Anonymous State, with ids of their own. It refuses a folder that is not empty.

```bash
npx wasms init my-model --name "My App" --url https://api.example.test
```

To write them by hand instead, or to add a Target Scope for another origin, mint IDs first, then create `application.json` and one `target-scopes/tgt_….json` file per reachable origin:

```bash
npx wasms new-id application
npx wasms new-id targetScope
```

**Minimal `application.json`:**
```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/application.json",
  "id": "app_01J…",
  "name": "My App",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

**Minimal `target-scopes/tgt_01J….json`:**
```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/target-scope.json",
  "id": "tgt_01J…",
  "applicationRef": "app_01J…",
  "name": "Production API",
  "urlRegex": "^https://api\\.example\\.test/",
  "baseUrl": "https://api.example.test",
  "excludes": [
    "^https://api\\.example\\.test/auth/logout$"
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

Always populate `baseUrl` (needed to build requests) and `excludes` (logout, account deletion, billing) before pointing automated tools at the model. What one test may cover goes in an [Engagement](engagements.md) instead.

---

## Step 2: Define Actors (Roles, Principals & States)

1. Add **Roles** (`roles/rol_….json`) for each authorization tier (`Customer`, `Admin`).
2. Add **Principals** (`principals/prn_….json`) for your test accounts. Put external secret handles in `credential.secretRef` (never raw passwords), and list owned resource IDs in `owns` for IDOR checks.
3. Add **States** (`states/st_….json`)—start with an **Anonymous** State (no `principalRef`, no `roleRefs`) plus one State per test account. Signed-in States either point to a login Workflow in `establishedBy` or send a static `$secrets.<handle>` in `request.inputs` ([States, Sessions & Contexts](state.md)).

---

## Step 3: Add Interfaces & Interactions

Create one **Interface** (`interfaces/ifc_….json`) per protocol per Target Scope, declaring its `authSchemeRefs`, `applicableStateRefs`, and `defaultSignatures` (such as `denied: [{ "condition": "$statusCode == 403" }]`).

Then add **Interactions** (`interactions/int_….json`). A minimal draft REST Interaction needs only its route and metadata:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/interaction.json",
  "id": "int_01J…",
  "interfaceRef": "ifc_01J…",
  "name": "Get order",
  "protocol": "rest",
  "representation": {
    "method": "GET",
    "path": "/orders/{orderId}",
    "parameters": [
      {
        "name": "orderId",
        "in": "path",
        "presence": "required",
        "shape": { "kind": "uuid" }
      }
    ]
  },
  "safety": "safe",
  "group": "Orders",
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 1
  }
}
```

As you map each Interaction:
- **Keep Shapes inline by default**; promote to a standalone `shapes/shp_….json` only when a value is shared across endpoints, tracked as `essential`/`secret`, or used on an Entity ([Shapes](shapes.md)).
- **Set `safety`** on every non-GET/HEAD/OPTIONS Interaction (`WASMS-L204`) and `doNotFuzz: true` on risky endpoints.
- **Add Observations** for each State you test, including `response.signature` (if different from the Interface default) and `disposition`.
- **Name a Target Scope by its role** ("Shop API"), not by its host. The address in `baseUrl` is the one you mapped; tools rebind it by name for another deployment ([Engagements](engagements.md#addresses-and-scope-rules)).
- **Use the real method and an `x-` name for what the lists lack**: `"method": "PROPFIND"` is valid, and a Shape Kind or an HTTP parameter location that WASMS does not have is written `x-…` ([ADR 0037](decisions/0037-open-lists.md)).
- **Model what the application sends** (a webhook, a callback) as an Interaction with `"direction": "outbound"` on an Interface of the receiving side, and name what causes it in `triggeredBy` ([Protocols](protocols.md#direction-requests-the-application-sends)).
- **Say what it does** with `operation`: `{ "action": "read", "entityRef": "ent_01J…", "scope": "instance" }`. Tests are chosen by it ([Protocols](protocols.md#operation)).
- **State who should get in** with `intendedAccess` when you know it: `{ "who": { "roleRef": "rol_01J…" }, "access": "allowed", "objects": "own", "basis": "stated" }`. `wasms analyze` then reports Observations that contradict it ([Roles & Principals](roles-and-principals.md#intended-access)).
- **Give required parameters a `default`** when the Interaction has no Observation that got through, for example when it comes from documentation: `"default": { "literal": "MUG-01" }` or `"default": { "roleRelative": { "ownership": "self" } }`. A request can then be built without an Observation ([Materialization](materialization.md#requests-from-defaults), `WASMS-L209`).

An Observation is an entry in the Interaction's `observations` list, not a file. It needs an id of its own (`npx wasms new-id observation`) and the State that sent the request:

```json
"observations": [
  {
    "id": "obs_01J…",
    "name": "Owner reads an order",
    "stateRef": "st_01J…",
    "disposition": "allowed",
    "response": { "status": 200 }
  }
]
```

See [Observations](observations.md) for inputs, signatures, outputs and evidence.

---

## Step 4: Wire Up Workflows

Write the **login Workflow** first (`workflows/wf_….json`) so signed-in States can reference it in `establishedBy` and consume its outputs as `$session.<name>`. Add business-logic Workflows (checkout, password reset, OAuth) as you uncover them, using `teardown` steps to clean up test data ([Workflows](workflows.md)).

---

## Step 5: Record Controls & Findings

- Add **Technologies** (`technologies/tec_….json`) when an error, header or behaviour gives away a server, framework or parser ([Technologies](technologies.md)).
- Add **Controls** (`controls/ctl_….json`) when you observe a WAF, rate limiter, or bot defence responding ([Controls](controls.md)).
- Add **Findings** (`findings/fnd_….json`) for behavioral notes (`kind: "behavior"`) and vulnerabilities (`kind: "vulnerability"`), linking `targetRefs` and redacted `evidence` hashes ([Findings](findings.md)).

---

## Step 6: Validate, Lint & Review Coverage

Run the CLI checks as you iterate:

```bash
# 1. Catch broken schemas, dangling refs, duplicate signatures, and secret literals
npx wasms lint my-model --level error

# 2. Check human-readability completeness (descriptions, vocabularies, unused Shapes)
npx wasms lint my-model --level mapped

# 3. Check automation readiness (Observations, denied signatures, safety levels)
npx wasms lint my-model --level scan-ready

# 4. Print the authorization coverage matrix (State × Interaction)
npx wasms matrix my-model

# 5. Look for likely problems (heuristics; suppress accepted results with a reason)
npx wasms analyze my-model

# 6. Regenerate index.md (id → name lookup table for humans)
npx wasms index my-model
```

To edit a model in the browser instead of by hand, run `npx wasms serve my-model` (or a folder holding several models) and open the address it prints. The explorer saves each change to the model's files, checks documents against their schemas before writing, and reloads files you change in an editor. See the [explorer README](../apps/explorer/README.md#editing-model-folders-with-wasms-serve). A model kept in a store ([packages/store](../packages/store/README.md)) is served with `npx wasms serve --store <dir>`: each save is recorded as a changeset, the Inspector shows every document's history, and the **Changes** view reviews pending changesets such as a `wasms import --pending`.

> **Tip:** Browse the four complete models in [`examples/`](../examples/README.md) (`simple-spa`, `graphql-api`, `soap-service`, `oauth-flow`)—every example validates and lints clean at all three levels and is great to copy from.

---

**Next:** [Validation](validation.md) — understand how schemas, tiered linting, and `@wasms/core` work together.
