# ADR 0029: Technology is an object

- Status: Accepted
- Date: 2026-12-27
- Changes: [ADR 0015](0015-controls.md) (`Control.technology` becomes `technologyRef`)

## Context

0.6 folded the Technology documents of 0.5 into `technologies` lists on the Application and its Interfaces, each entry a name, a version and evidence. Testing reveals components one at a time, often through one endpoint: a malformed request returns a stack trace that names a parser. A list entry could not say which part uses the component, what gave it away or what kind of product it is.

## Decision

- A top-level type, **Technology** (`tec_`), holds a `product`, `version`, `category`, `indicators` and `appliesTo` ([Technologies](../technologies.md)). The lists are removed.
- **What was seen and what is concluded stay apart.** `indicators` say what gave it away and where. `appliesTo` says where it is believed to be used, down to one parameter. Without `appliesTo`, the reach is unknown, not the whole Application.
- **Confidence uses `provenance`**, as everywhere else. There is no separate field for the basis of a claim.
- `Control.technology` becomes **`technologyRef`**, so a product's version and evidence are recorded once.
- A page's `client.framework` stays: it also holds values that are not products, such as `server-rendered`.

## Consequences

- `technologiesOf` in `@wasms/core` lists the Technologies of an Interaction and says whether each applies or was only seen there.
- Naming a Control's product needs a Technology first. The explorer creates both in one step.
- Looking up vulnerabilities by version stays outside WASMS ([ADR 0019](0019-testing-boundary.md)). Detecting technologies in imported traffic, and how components depend on each other, are left for later.
- `wasms migrate` turns 0.5 Technology documents into Technologies. There is no migration from earlier 0.6 drafts, except that the explorer converts copies kept in the browser.
