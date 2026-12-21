# Overview

> Every available workflow schema and the artifacts it defines.

<!-- This group states the formats. How schemas shape artifacts and how to
change or write one is customize/schemas.md's job. -->

A schema defines which artifacts a change proposal produces, and in what order. On disk it's a folder with a schema.yaml in it. Every field of that file is on the [schema.yaml](schema-yaml.md) page.

## Available schemas

Two schemas ship with the CLI:

| Schema | Artifacts |
|---|---|
| `spec-driven-org` (default) | `proposal`, `specs`, `design`, `fsms/<name>.mmd` (optional), `tasks` (native `.org` + Mermaid `stateDiagram-v2`) |
| [spec-driven](spec-driven/index.md) | `proposal`, `specs`, `design`, `tasks` (Markdown) |

A project can add its own schemas, and a machine can override globally. Where those folders live and which copy wins is in schema.yaml's [Location](schema-yaml.md#location) section.

In your terminal, [`tspec schemas`](../cli.md#openspec-schemas) prints every schema your project can see.
