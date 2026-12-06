# Github Workflows

## Testing CI Locally

Test GitHub Actions workflows locally using [act](https://nektosact.com/):

```bash
# Test all PR checks
act pull_request

# Test specific job
act pull_request -j nix-flake-validate

# Dry run to see what would execute
act pull_request --dryrun
```

The `.actrc` file configures act to use the appropriate Docker image.

## Targeted Verification (manual, fast feedback)

`targeted-verify.yml` is an independent, manually triggered workflow for
shortening the Windows debugging loop. It runs one fixed target on
`windows-latest` and publishes phase-by-phase timing evidence.

**It does not replace full CI.** Pull requests, merge groups, pushes to `main`,
and releases keep running the complete gates in `ci.yml` (platform matrix,
lint, Emacs, upgrade and Nix checks), and `binaries.yml`,
`release-prepare.yml` and `security.yml` are unchanged. Nothing in
`targeted-verify.yml` is triggered by `pull_request`, `merge_group`, `push`, or
a release event, and it performs no publishing action.

### Triggering

The workflow is `workflow_dispatch` only. Run it from the Actions tab
(**Targeted Verify** → *Run workflow*) or with the GitHub CLI:

```bash
gh workflow run targeted-verify.yml \
  --ref <branch-with-the-target-tests> \
  -f target=windows-graph \
  -f cache_mode=warm
```

```bash
gh run list --workflow=targeted-verify.yml
gh run watch <run-id>
gh run download <run-id> -n targeted-verify-windows-graph-warm-<run-id>-1
```

Inputs are restricted enums — there is no free-text command, no arbitrary
Vitest argument, and no arbitrary test path:

| Input | Type | Required | Default | Allowed values |
| --- | --- | --- | --- | --- |
| `target` | choice | yes | `windows-graph` | `windows-graph` |
| `cache_mode` | choice | yes | `warm` | `warm`, `cold` |

The job runs on `windows-latest` with `shell: pwsh`, Node `22.20.0`,
`VITEST_MAX_WORKERS=2` and a 15-minute timeout, matching the `windows-pwsh`
job in `ci.yml`. Permission is read-only (`contents: read`, `actions: read`);
`actions: read` is used solely to read the current run's `created_at` and job
`id`/`html_url` for queue timing. Concurrency group
`targeted-verify-<target>-<cache_mode>-<ref>` with `cancel-in-progress: false`
keeps cold and warm benchmark runs from cancelling each other and never
touches the `ci-<ref>` group.

### The fixed `windows-graph` target

`windows-graph` is a hard-coded entry in `TARGETS` inside
`scripts/targeted-verify.mjs`; it runs exactly three things in order:

1. `pnpm install --frozen-lockfile`
2. `pnpm run build`
3. `pnpm exec vitest run test/commands/graph.test.ts test/core/org-task-graph-changes.test.ts test/core/org-task-graph-svg-sample.test.ts`

Any other target name is rejected with a non-zero exit code before a single
command runs. Preflight also verifies that all three test files exist and fails
fast, listing the missing paths, if one is absent — a missing file is never
reported as a pass. The three graph tests currently live on
`feat/task-graph-animated-svg`; until that branch merges, dispatching against a
branch without them fails at preflight by design.

### Cold vs warm cache benchmarking

`cache_mode` selects one of two mutually exclusive `actions/setup-node` steps:

- `warm` — `cache: 'pnpm'`; restores and saves the pnpm store. The evidence
  records the real hit state as `cacheHit: true` or `cacheHit: false`.
- `cold` — `package-manager-cache: false`; no cache read and no cache write.
  The evidence records `cacheMode: "cold"` and `cacheHit: "disabled"`.

Collect a comparable pair (or triple) from the same commit and branch:

1. One `cold` run — cold baseline.
2. One `warm` run — expected `cacheHit: false`; this populates the cache.
3. One `warm` run — expected `cacheHit: true`; this is the warm data point used
   for the speedup ratio.

Download each JSON artifact, then compute the comparison against the full CI
baseline. The verified full Windows job baseline is run `47595368858` at commit
`28a1ce86`: 14m10s = `850000` ms.

```bash
node scripts/targeted-verify.mjs compare \
  --baseline-ms 850000 \
  --cold targeted-verify-windows-graph-cold-<run-id>-1.json \
  --warm targeted-verify-windows-graph-warm-<run-id>-1.json \
  --format markdown
```

`compare` accepts `--format json` (default) or `--format markdown`, and
`--out <file>` to write the result; it prints to stdout either way. Output
includes `cold`/`warm` `speedupVsBaseline`, `warm.speedupVsCold`,
`savedMsVsBaseline`, per-phase `phaseDiffsMs`, and `targetSpeedupRange`
(`10x`–`20x`, `role: "measurement_target"`, `guaranteed: false`).

The **10x–20x speedup is a measurement target, not a guarantee and not a
pass/fail gate.** Because the install and build steps are intentionally kept
(no skip-build shortcut), the achieved ratio is reported from measured
durations and the decision to optimize further is made from that data.

### Evidence artifact

Every run, including a failed one, uploads one JSON artifact named
`targeted-verify-<target>-<cache_mode>-<run_id>-<run_attempt>` (retention 14
days) and appends a Markdown summary to the run's Step Summary. The `finalize`
step runs under `if: always()`; phases are recorded as `passed`, `failed`, or
`not_run` (the `queue` phase may also be `not_recorded` or `unavailable`).

Top-level fields:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Evidence schema version (`1`). |
| `target`, `targetConfig` | Target name plus its fixed `os`, `shell`, `nodeVersion`, `vitestWorkers`. |
| `outcome` | `passed` or `failed` for the run. |
| `disclaimer` | Statement that the run does not replace full CI gates. |
| `commitSha`, `ref` | Tested commit and git ref. |
| `workflow` | `name`, `runId`, `runAttempt`, `runUrl`. |
| `job` | `id`, `name`, `url`, `runnerOs`. |
| `os`, `nodeVersion` | Runner/platform/arch/release and the Node runtime used. |
| `cacheMode`, `cacheHit` | `warm`/`cold` and `true`, `false`, or `disabled`. |
| `commands` | Exact `install`, `build`, `test` argument arrays executed. |
| `testFiles`, `missingFiles` | Fixed test list and any preflight failures. |
| `phases` | `queue`, `setup`, `install`, `build`, `test` timing records. |
| `totals` | `queueMs`, `setupMs`, `installMs`, `buildMs`, `testMs`, `executionMs`, `totalWithQueueMs`. |
| `createdAt`, `finalizedAt` | UTC timestamps. |

Each of the five `phases` entries carries `status`, `command`, `startedAt`,
`finishedAt`, `durationMs` (monotonic), `exitCode`, `signal` and `error`. The
`queue` phase (run `created_at` → job start) is read-only via the GitHub API;
when it cannot be determined it is `null` with a recorded error, never a
fabricated `0`. Local execution without `--github-api` leaves `queue` as
`not_recorded`/`null`.

### Running the phases locally

The script uses Node built-ins only, so `preflight` works before `pnpm install`:

```bash
node scripts/targeted-verify.mjs preflight \
  --target windows-graph --cache-mode warm --state ./targeted-verify-state.json
node scripts/targeted-verify.mjs run-phase --phase install --state ./targeted-verify-state.json
node scripts/targeted-verify.mjs run-phase --phase build --state ./targeted-verify-state.json
node scripts/targeted-verify.mjs run-phase --phase test --state ./targeted-verify-state.json
node scripts/targeted-verify.mjs finalize --state ./targeted-verify-state.json --print-summary
```

`finalize` uses `--summary-file` or `GITHUB_STEP_SUMMARY` for the Markdown
summary and `--out` to write the JSON evidence elsewhere.
