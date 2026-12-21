# spec-viz integration

`packages/spec-viz` is an optional subpackage of the `torcho-spec` repository. It renders layout-agnostic graph snapshots and optional runtime overlays. The core CLI neither depends on this package nor ships its frontend dependencies.

## Core CLI zero-dependency boundary

The root `package.json` manifest and lockfile keep the visualization stack out of the CLI runtime:

- Root `dependencies` and `optionalDependencies` must not list `@xyflow/react`, `mermaid`, `elkjs`, or `spec-viz`.
- Root `files` publishes `dist`, `bin`, and `schemas`; `packages/` is excluded from the CLI package.
- `pnpm-workspace.yaml` contains only the root project, so the subpackage is not installed with the CLI.

Verify the dependency boundary before releasing:

```sh
node -e "const p=require('./package.json'); const banned=['@xyflow/react','mermaid','elkjs','spec-viz'].filter((n)=>Object.keys({...p.dependencies,...p.optionalDependencies}).includes(n)); if(banned.length){ console.error(banned); process.exit(1); }"
```

## Consumption modes

Hosts consume the subpackage through a fixed Git tag or a prebuilt `dist/` artifact. Do not track `main` and do not copy the source into a host repository with a subtree or a second copy.

### Fixed Git tag

Pin a release tag of the `torcho-spec` repository in the host build and build or bundle the package from that tag:

```sh
git archive --format=tar --prefix=spec-viz/ <fixed-tag> packages/spec-viz | tar -x
pnpm --dir spec-viz/packages/spec-viz install
pnpm --dir spec-viz/packages/spec-viz build
```

The host then consumes `spec-viz/packages/spec-viz/dist`.

### Prebuilt dist

A release pipeline may attach the compiled `packages/spec-viz/dist` directory (or a packed tarball built from the fixed tag) to the release. Hosts copy that artifact into their static asset pipeline or WebView bundle and import the compiled entry point. The source tree and its dev dependencies stay out of the host.

## Static host

The static host mounts a viewer from a graph snapshot JSON document. It reads data only through the `GraphDataSource` adapter and starts no bridge server, child process, or CLI command.

```ts
import { mountStaticHost } from 'spec-viz/static-host';

const handle = mountStaticHost({
  container: document.querySelector('#graph'),
  source: { kind: 'url', url: '/static/graph-snapshot.json' },
  renderViewer: ({ container, snapshot }) => {
    // Mount the graph viewer with the validated snapshot.
    return () => {
      // Dispose viewer resources.
    };
  }
});

const state = await handle.ready;
if (state.status === 'error') {
  console.error(state.error.code, state.error.message);
}
```

Local snapshot files follow the same adapter boundary. The host reads the file with its own runtime and passes the content or a loader callback:

```ts
import { readFile } from 'node:fs/promises';
import { mountStaticHost } from 'spec-viz/static-host';

const handle = mountStaticHost({
  container: document.querySelector('#graph'),
  source: {
    kind: 'load',
    load: async () => readFile('graph-snapshot.json', 'utf-8')
  },
  renderViewer: ({ snapshot }) => {
    // Mount the graph viewer with the validated snapshot.
  }
});
```

Hosts that already own a transport implement `GraphDataSource` and pass it as `source`:

```ts
import { mountStaticHost } from 'spec-viz/static-host';

const handle = mountStaticHost({
  container: document.querySelector('#graph'),
  source: {
    loadSnapshot: async () => ({ ok: true, value: snapshotFromHost })
  },
  renderViewer: ({ snapshot }) => {
    // Mount the graph viewer with the validated snapshot.
  }
});
```

### Behavior

- `mountStaticHost` sets the container to the generic loading state, loads the snapshot through the resolved `GraphDataSource`, validates it against the snapshot contract, and then invokes `renderViewer`.
- The viewer callback receives the validated snapshot, the data source, the container, and optional slots and theme overrides. The host injects all brand text, icons, and host-specific pages through those interfaces.
- Load, parse, unsupported-version, and schema failures transition to the error state with a typed `DataSourceError`, write the generic error title and message to the container, and skip the viewer callback.
- `dispose()` releases the viewer handle and ignores late load completions.
- The package never reads files, spawns processes, calls CLIs, or references private host paths. Local file access remains in the host.

## Snapshot and overlay inputs

The snapshot document is layout-agnostic and carries `schemaVersion: 1`, change identity, revision, nodes, edges, and optional model graphs. Layout and view state belong to the viewer or host storage. An optional runtime overlay is a separate document keyed by node id with matching `change` and `baseRevision`; mismatches are rejected instead of silently merged.
