# Releasing this fork

This repository is a fork of `Fission-AI/OpenSpec` used for work that upstream
does not carry yet — currently the Org task tree and dependency graph
(`task current`, `task graph --format mermaid`, `task next --runnable`,
`task abort`).

Do not open a pull request upstream for these changes, and do not run the
`release-openspec` skill's npm path here: it stops when the canonical repository
is not `Fission-AI/OpenSpec`, and it is right to stop. A fork release means a tag
plus a GitHub Release with an installable tarball.

## What a fork release is

| Artifact | Made here | Notes |
| --- | --- | --- |
| Version bump in `package.json` | yes | Use a suffixed version such as `2.4.0-fork.1` so it is never mistaken for an upstream release. |
| Git commit + annotated tag `v<version>` | yes | Push with SSH (`git@github.com:...`); HTTPS to GitHub fails with `Connection reset by peer` on this machine. |
| GitHub Release on the fork | yes | `--prerelease`, notes in Chinese, tarball attached. |
| npm publish | no | The package name belongs to upstream and the fork has no npm token. |
| Tarball asset | yes | `pnpm pack` after `node build.js`. |

## Steps

```sh
# 1. version + build + package
python3 - <<'PY'
import json
p='package.json'; d=json.load(open(p)); d['version']='2.4.0-fork.1'
json.dump(d,open(p,'w'),indent=2,ensure_ascii=False); open(p,'a').write("\n")
PY
node build.js
pnpm pack            # -> fission-ai-openspec-<version>.tgz

# 2. verify the packaged artifact, not the source tree
rm -rf /tmp/openspec-fork-check
npm i --prefix /tmp/openspec-fork-check ./fission-ai-openspec-<version>.tgz
/tmp/openspec-fork-check/node_modules/.bin/openspec --version
/tmp/openspec-fork-check/node_modules/.bin/openspec task --help   # current, graph, abort

# 3. commit and tag
git add package.json
git commit -m "chore(release): <version>"
git tag -a v<version> -m "<one paragraph on what this fork carries>"

# 4. push over SSH
git push git@github.com:gongshangzheng/openspec.git main v<version>

# 5. release with the tarball
gh release create v<version> -R gongshangzheng/openspec \
  --title "<version> (fork)" --notes-file <notes.md> --prerelease <tarball>
```

## Traps

- A delegated executor cannot commit here: its sandbox answers
  `fatal: Unable to create '.git/index.lock': Operation not permitted`. It can
  still confirm the version, check the lockfile, and report the failure; the
  planner does the commit, tag, push and release.
- `git push` over HTTPS fails on this machine; use the SSH remote explicitly even
  when `origin` is an HTTPS URL.
- `pnpm-lock.yaml` does not record this package's own version, so a version bump
  needs no lockfile change.
- Mark the release `--prerelease`. A stable-looking fork tag invites people to
  compare it with upstream's version numbers.
