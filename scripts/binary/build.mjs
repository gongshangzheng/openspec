#!/usr/bin/env bun
// Builds standalone `tspec` executables with `bun build --compile`, so the
// CLI can be installed without Node.js. Run `pnpm build` first.
//
//   bun scripts/binary/build.mjs                  # this machine
//   bun scripts/binary/build.mjs --all            # every release asset
//   bun scripts/binary/build.mjs linux-x64-musl   # named assets
//
// Output: dist-bin/tspec-<asset>[.exe]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { packageRelease, RELEASE_TARGETS } from './release-package.mjs';

// Release asset → Bun target. x64 uses Bun's "baseline" builds, which drop
// the AVX2 requirement of the default ones so pre-2013 CPUs and some VMs work.
// The -musl assets are for Alpine and other non-glibc Linux.
const ASSETS = Object.fromEntries(RELEASE_TARGETS.map((target) => [target.asset, target.bunTarget]));
export { ASSETS };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const graphOnly = args.includes('--graph-only');
const noPackage = args.includes('--no-package');
const assets = graphOnly
  ? []
  : args.includes('--all')
  ? Object.keys(ASSETS)
  : args.filter((argument) => !argument.startsWith('--')).length > 0
    ? args.filter((argument) => !argument.startsWith('--'))
    : [`${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`];
for (const asset of assets) {
  if (!ASSETS[asset]) {
    console.error(`Unknown asset "${asset}". Known: ${Object.keys(ASSETS).join(', ')}`);
    process.exit(1);
  }
}

// A Node.js consumer imports one ESM bundle, so all graph dependencies and
// their relative imports resolve inside the installed package instead of the
// development checkout. The schemas stay outside the module as package files.
export async function buildGraphModule(rootDirectory = root) {
  const outfile = path.join(rootDirectory, 'dist-bin/graph/org-task-graph.mjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  const result = await Bun.build({
    entrypoints: [path.join(rootDirectory, 'dist/core/org-task-graph.js')],
    target: 'node',
    format: 'esm',
    sourcemap: 'none',
    outfile,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  const contents = fs.readFileSync(outfile, 'utf8');
  if (contents.includes(rootDirectory)) {
    throw new Error(`${path.relative(rootDirectory, outfile)} embeds the build path ${rootDirectory}`);
  }
  const graphModule = await import(outfile);
  const formatVersion = graphModule.ORG_TASK_GRAPH_FORMAT_VERSION;
  if (!Number.isInteger(formatVersion)) {
    throw new Error('The bundled graph module does not export a format version');
  }
  const interfaceVersion = `org-task-graph-v${formatVersion}`;
  fs.writeFileSync(
    path.join(rootDirectory, 'dist-bin/graph/interface.json'),
    `${JSON.stringify({ schemaVersion: 1, interfaceVersion, formatVersion }, null, 2)}\n`,
    { mode: 0o644 }
  );
  return { outfile, formatVersion, interfaceVersion };
}

// Node resolves `createRequire(import.meta.url)(...)` at runtime against the
// package directory, which a binary does not have. Turning those calls into
// plain `require` lets Bun bundle package.json and cross-spawn instead.
const staticRequire = {
  name: 'static-require',
  setup(build) {
    build.onLoad({ filter: /[\\/]dist[\\/].*\.js$/ }, async (args) => {
      const contents = (await Bun.file(args.path).text())
        .replace(/const require = createRequire\(import\.meta\.url\);/g, '')
        .replaceAll('createRequire(import.meta.url)(', 'require(');
      // A new call shape would otherwise ship a binary that fails at runtime.
      if (contents.includes('createRequire(import.meta.url)')) {
        throw new Error(`Unhandled createRequire(import.meta.url) in ${args.path}`);
      }
      return { contents, loader: 'js' };
    });
  },
};

// Sorted, so the same schemas give the same hash on every filesystem.
const files = {};
const schemasDir = path.join(root, 'schemas');
const schemaFiles = fs
  .readdirSync(schemasDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(schemasDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();
for (const relativePath of schemaFiles) {
  const bytes = fs.readFileSync(path.join(schemasDir, relativePath));
  const content = bytes.toString('utf8');
  // Embedded as text; anything else would be silently corrupted.
  if (!Buffer.from(content, 'utf8').equals(bytes)) {
    console.error(`schemas/${relativePath} is not UTF-8 text and cannot be embedded`);
    process.exit(1);
  }
  files[relativePath] = content;
}
const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16);

// What Windows shows in a file's properties, and what antivirus tools read to
// tell whose program it is. Left alone they say "Bun" by "Oven", which makes
// tspec.exe look like a renamed copy of another program (#2243). Bun only
// writes these when it runs on Windows and skips them elsewhere, so release
// builds of the Windows assets run on Windows (binaries.yml checks the result).
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const windows = {
  title: 'Torcho Spec',
  // The legal entity that builds and publishes the file, written as in LICENSE.
  publisher: 'FISSION AI INC',
  // Four numbers, as Windows wants; a prerelease suffix has no place in them.
  version: `${version.split('-')[0]}.0`,
  description: 'Torcho Spec CLI',
  copyright: 'Copyright (c) 2025 FISSION AI INC',
};

for (const asset of assets) {
  const outfile = path.join(root, 'dist-bin', `tspec-${asset}${asset.startsWith('windows') ? '.exe' : ''}`);
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dir, 'entry.mjs')],
    compile: { target: ASSETS[asset], outfile, ...(asset.startsWith('windows') && { windows }) },
    // Unminified, a crash names the real function and shows readable code
    // (about 1 MB more), so bug reports from binary users are actionable.
    minify: false,
    define: { TSPEC_EMBEDDED_SCHEMAS: JSON.stringify({ hash, files }) },
    plugins: [staticRequire],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  // Bun resolves some paths at build time; one baked into the binary points
  // at this machine and would mislead the CLI everywhere else.
  if (fs.readFileSync(outfile).includes(root)) {
    console.error(`${path.relative(root, outfile)} embeds the build path ${root}`);
    process.exit(1);
  }
  console.log(`Built ${path.relative(root, outfile)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildGraphModule();
  if (!noPackage) {
    const targets = graphOnly
      ? []
      : RELEASE_TARGETS.filter((target) => assets.includes(target.asset));
    if (targets.length > 0) {
      await packageRelease({
        root,
        targets,
      });
      console.log(`Packaged ${targets.length} release target in dist-bin/release`);
    }
  }
}
