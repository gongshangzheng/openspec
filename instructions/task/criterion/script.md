---
description: Execute Criterion scripts with fixed root and stdin JSON protocol.
---

# Criterion Script Protocol

Each `script:<path>` Criterion resolves strictly inside `<change>/Scripts/<path>`. Absolute paths, parent traversal (`..`), symlinks escaping `Scripts/`, shell syntax, and whitespace are rejected.

## Execution Boundary

- Run only when both trusted authorization and an isolated execution environment are active; `submit` never expands permissions.
- Working directory is the fixed submission worktree root.
- Arguments list is empty (`[]`); do not pass CLI flags, task IDs, file paths, or JSON arguments.
- Environment is restricted to a minimal allowlist.

## Stdin Input Protocol

- Without `:INPUT:`: close `stdin` immediately (EOF).
- With `:INPUT:`: write only the single-line UTF-8 JSON object from the Criterion `:INPUT:` property, then close `stdin`.
- Do not inject Task, Spec, Evidence, Properties, or submit JSON into `stdin`.
- Scripts validate their own required keys and value types. Missing required keys exit non-zero and record `execution_error` (never `pass`, `fail`, or `review`).

## Stdout and Stderr Output Protocol

- On exit code `0`, `stdout` must contain exactly one JSON object with only `verdict` (`pass`, `fail`, or `review`) and non-empty `evidence` (Org text, optionally containing report links).
- Extra fields (such as task IDs, signatures, or recorder overrides), duplicate keys, empty `evidence`, or unknown `verdict` values record `execution_error`.
- Diagnostics, warnings, and progress logs go to `stderr`. When exit code is `0` and `stdout` is valid, `stderr` does not change `verdict`.
- Non-zero exit, timeout, output limit overflow, signal termination, or missing trust boundary record `execution_error` and keep the Task in `VERIFY` without dispatching a Verifier.

## Example (Python)

```python
#!/usr/bin/env python3
import json
import sys

raw = sys.stdin.read()
payload = json.loads(raw) if raw.strip() else {}
if "target" not in payload:
    sys.stderr.write("missing required key: target\n")
    sys.exit(2)

sys.stderr.write(f"checking {payload['target']}\n")
print(json.dumps({
    "verdict": "pass",
    "evidence": f"Checked target ~{payload['target']}~ successfully.",
}))
```
