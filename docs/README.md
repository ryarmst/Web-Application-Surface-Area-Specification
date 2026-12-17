# WASMS 0.6 documentation

WASMS describes the observable surface of a web application or API as a graph of JSON documents. These pages are the reference for version 0.6. Examples are taken from [examples/simple-spa](../examples/simple-spa), the Acme Store; ids in the pages are shortened (`int_01M8…0W`) where the full value adds nothing.

## Start here

- [Overview](overview.md): what WASMS records, and the principles behind it
- [Ontology](ontology.md): every object type and how they connect
- [Authoring](authoring.md): how to map an application with the CLI

## Reference

- [Identifiers, references and files](identifiers.md)
- [Protocols and Interactions](protocols.md): `rest`, `graphql`, `soap`, `websocket`, `document`, and interaction identity
- [Observations](observations.md): inputs, responses, outputs, field access and dispositions
- [Expressions and value sources](expressions.md)
- [Shapes, Kinds and Encodings](shapes.md)
- [Data model](data-model.md): Entities and data flow
- [States, sessions and Contexts](state.md)
- [Auth schemes](auth-schemes.md)
- [Roles and Principals](roles-and-principals.md)
- [Workflows](workflows.md)
- [Controls](controls.md): WAFs, rate limiters and other middleware
- [Findings](findings.md)
- [Evidence](evidence.md)
- [Validation](validation.md) and [lint rules](lint-rules.md)
- [Migrating from 0.5](migration-0.5.md)

## Background

- [Decision records](decisions/README.md): why 0.6 looks the way it does
- [CHANGELOG](../CHANGELOG.md)
