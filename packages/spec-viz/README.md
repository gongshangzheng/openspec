# spec-viz

Optional graph visualization subpackage of the `torcho-spec` repository. It consumes a layout-agnostic graph snapshot JSON and an optional runtime state overlay. It is not a dependency of the core CLI install, build, or release manifest.

## Scope

- Render tasks, waves, dependencies, lanes, FSM graphs, and spec graphs from one snapshot format.
- Provide host interfaces only: typed icon map, `--ltg-*` theme variables with `data-ltg-theme` modes, extension slots, and data source adapter contracts.
- Consume graph data exclusively through a host-supplied `GraphDataSource`.

## Boundaries

- The package does not invoke child processes, CLIs, or backend bridge servers.
- The package does not read files or hardcode host-private paths.
- The package does not ship host brand text or host-specific pages.
- The published core CLI manifest excludes this directory.

## Inputs

A snapshot carries `schemaVersion`, change identity, revision, nodes, edges, and optional model graph data. Layout and view state do not belong to the snapshot. A runtime overlay is a separate document keyed by node identity with `change` and `baseRevision`, and merging requires both to match the loaded snapshot.

## Host interfaces

- Icon map: `IconMap` and `IconOverrides` cover task, node, and agent status, wait kinds, roles, grouping modes, views, mode labels, and actions. Hosts pass partial or complete overrides.
- Theme: `ThemeOverrides`, `themeRootClass` (`.ltg-root`), `themeAttribute` (`data-ltg-theme`), and `LtgThemeVariable` (`--ltg-*`). Modes are `dark`, `light`, and `system`.
- Slots: `SpecVizSlots` retains `node`, `edge`, `toolbar`, `inspector`, `minimap`, and `replayDock`, and adds `header`, `help`, `settings`, `empty`, `loading`, and `error`. Slots receive graph data, view state, and callbacks only.
- Data source: `GraphDataSource` loads a snapshot and optionally subscribes to overlay deltas and connection state. Errors return as typed `DataSourceResult` values.

## Dependencies

Public open-source packages only: `@xyflow/react`, `mermaid`, and `elkjs`, with `react` and `react-dom` as peer dependencies.

## Status

Wave 0 skeleton. The entry point exports the host interface types and theme constants; rendering is implemented in later waves.

## Scripts

- `pnpm --dir packages/spec-viz typecheck`
- `pnpm --dir packages/spec-viz build`
- `pnpm --dir packages/spec-viz test`
