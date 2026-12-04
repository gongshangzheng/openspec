"""Fixed, installation-free resource protocol. Input and output are JSON."""
import copy
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys


def serial(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def digest(value):
    return hashlib.sha256(serial(value)).hexdigest()


def git(root, *args):
    return subprocess.run(["git", "-C", root, *args], check=True, capture_output=True,
                          text=True, timeout=10).stdout.rstrip("\n")


def inside(value, root):
    return value == root or value.startswith(root.rstrip("/") + "/")


def overlap(a, b):
    return inside(a, b) or inside(b, a)


def common_dir(root):
    value = git(root, "rev-parse", "--git-common-dir")
    return os.path.realpath(value if os.path.isabs(value) else os.path.join(root, value))


def store_path(root):
    common = common_dir(root)
    name = hashlib.sha256(root.encode("utf-8")).hexdigest() + ".json"
    return os.path.join(common, "openspec", "worktrees", name)


def selected_name(config, requested):
    remotes = config.get("remotes")
    if not isinstance(remotes, dict) or not remotes:
        raise ValueError("remote configuration has no remotes")
    if requested is not None:
        if not isinstance(requested, str) or requested not in remotes:
            raise ValueError("unknown remote name")
        return requested
    default = config.get("defaultRemote")
    if default is not None:
        if not isinstance(default, str) or default not in remotes:
            raise ValueError("invalid default remote")
        return default
    if len(remotes) == 1:
        return next(iter(remotes))
    raise ValueError("multiple remotes require an explicit remote")


def binding(rule, name, key):
    overrides = rule.get("remotes") if isinstance(rule.get("remotes"), dict) else {}
    value = overrides.get(name) or rule.get("remote")
    return None if not isinstance(value, dict) else value.get(key)


def relative(value):
    if (not isinstance(value, str) or os.path.isabs(value) or re.search(r"[\\*?\[\]\x00-\x1f\x7f]", value)
            or any(p in ("", ".", "..") or p.lower() == ".git" for p in value.split("/"))):
        raise ValueError("invalid relative resource path")
    return value


def safe_parents(root, name):
    current = root
    for part in name.split("/")[:-1]:
        current = os.path.join(current, part)
        if os.path.lexists(current) and (os.path.islink(current) or not os.path.isdir(current)):
            raise ValueError("unsafe resource parent: " + current)


def fingerprint(path):
    if not os.path.lexists(path):
        return {"path": path, "missing": True}
    s = os.lstat(path)
    item = {"path": path, "dev": s.st_dev, "ino": s.st_ino, "mode": s.st_mode,
            "size": s.st_size, "mtime": s.st_mtime_ns, "ctime": s.st_ctime_ns}
    if stat.S_ISLNK(s.st_mode):
        item.update(target=os.path.realpath(path), targetIno=os.stat(path).st_ino)
    elif stat.S_ISREG(s.st_mode):
        with open(path, "rb") as f:
            item["digest"] = hashlib.sha256(f.read()).hexdigest()
    elif stat.S_ISDIR(s.st_mode):
        item["entries"] = sorted(os.listdir(path))
    return item


def python_identity(python):
    if not isinstance(python, str) or not os.path.isabs(python) or not os.access(python, os.X_OK):
        raise ValueError("remote Python missing or unavailable")
    real = os.path.realpath(python)
    s = os.stat(real)
    with open(real, "rb") as f:
        content = f.read()
    stamp = f"{s.st_dev}:{s.st_ino}:{s.st_size}:{s.st_mtime_ns}:{s.st_ctime_ns}"
    return {"path": python, "real": real, "digest": hashlib.sha256(content + stamp.encode()).hexdigest()}


def dependencies(config, remote_name):
    remote = config["remotes"][remote_name]
    for name in config["checks"]["dependencyFiles"]:
        relative(name)
        with open(os.path.join(remote["mainCheckout"], name), "rb") as f:
            main = f.read()
        with open(os.path.join(remote["worktree"], name), "rb") as f:
            if f.read() != main:
                raise ValueError("dependency mismatch: " + name)


def environment(config, identity, name):
    remote, checks = config["remotes"][name], config["checks"]
    missing = [name for name in checks["requiredEnvNames"] if not os.environ.get(name)]
    if missing:
        raise ValueError("missing environment variables: " + ", ".join(missing))
    dependencies(config, name)
    script = ('import importlib.util,json,sys\n'
              'names=json.loads(sys.argv[1])\n'
              'print(json.dumps({"prefix":sys.prefix,"version":sys.version,"modules":'
              '{n:(lambda s:s.origin if s else None)(importlib.util.find_spec(n)) for n in names}}))')
    result = subprocess.run([remote["python"], "-c", script, json.dumps(checks["projectModules"])],
                            cwd=remote["worktree"], capture_output=True, text=True, timeout=10)
    if result.returncode != 0:
        raise ValueError("interpreter or module probe failed: " + result.stderr[-1000:])
    value = json.loads(result.stdout)
    if not isinstance(value.get("prefix"), str) or not os.path.isabs(value["prefix"]):
        raise ValueError("invalid environment prefix")
    for name, origin in value["modules"].items():
        if not isinstance(origin, str) or not os.path.isabs(origin):
            raise ValueError("module origin unavailable: " + name)
        actual = os.path.realpath(origin)
        if not inside(actual, remote["worktree"]):
            raise ValueError("module outside worktree: " + name + ": " + actual)
        value["modules"][name] = actual
    if python_identity(remote["python"]) != identity:
        raise ValueError("interpreter changed during verification")
    return {"executable": identity["real"], **value}


def validate_paths(config, remote_name):
    seen = []
    modes = ("shared", "per-task", "shared-environment", "deps", "config", "local", "forbidden")
    for rule in config["paths"]:
        path = relative(rule["path"])
        if any(overlap(path, p) for p in seen) or rule["mode"] not in modes:
            raise ValueError("invalid or overlapping resource rule")
        seen.append(path)
        if rule["mode"] in ("shared", "per-task", "deps", "config"):
            key = "base" if rule["mode"] == "per-task" else "source"
            value = binding(rule, remote_name, key)
            if not isinstance(value, str) or not os.path.isabs(value):
                raise ValueError("missing or invalid remote binding")


def load(request):
    root = request["root"]
    if not os.path.isabs(root) or os.path.realpath(root) != root:
        raise ValueError("noncanonical task root")
    filename = store_path(root)
    s = os.lstat(filename)
    if stat.S_ISLNK(s.st_mode) or not stat.S_ISREG(s.st_mode):
        raise ValueError("remote configuration must be a regular file")
    with open(filename, "rb") as f:
        text = f.read()
    config = json.loads(text)
    if not isinstance(config, dict) or config.get("version") != 2 or not isinstance(config.get("remotes"), dict):
        raise ValueError("remote configuration identity mismatch")
    name = selected_name(config, request.get("remote"))
    remote = config["remotes"][name]
    for machine in config["remotes"].values():
        if isinstance(machine, dict):
            machine.pop("lastPairingCheck", None)
    if remote["worktree"] != root or remote["syncedCommit"] != request["sha"]:
        raise ValueError("remote configuration identity mismatch")
    # Legacy helper metadata remains part of the synchronized bytes, never executable input.
    unsigned = copy.deepcopy(config)
    for machine in unsigned["remotes"].values():
        if isinstance(machine, dict):
            machine["syncedConfigDigest"] = None
    if not remote.get("syncedConfigDigest") or digest(unsigned) != remote["syncedConfigDigest"]:
        raise ValueError("remote configuration lacks verified sync digest")
    if request.get("configDigest") != digest(config):
        raise ValueError("remote configuration differs from confirmed local configuration")
    validate_paths(config, name)
    main = remote["mainCheckout"]
    if os.path.realpath(main) != main or git(main, "rev-parse", "--show-toplevel") != main:
        raise ValueError("remote main checkout identity mismatch")
    records = git(main, "worktree", "list", "--porcelain", "-z").split("\0\0")
    if records[0].split("\0")[0] != "worktree " + main:
        raise ValueError("remote main checkout identity mismatch")
    record = next((r for r in records if r.split("\0")[0] == "worktree " + root), None)
    if not record or "detached" not in record.split("\0") or overlap(root, main):
        raise ValueError("remote task checkout identity mismatch")
    if git(root, "rev-parse", "--show-toplevel") != root or git(root, "rev-parse", "HEAD") != request["sha"]:
        raise ValueError("remote Git identity mismatch")
    status = git(root, "status", "--porcelain=v1", "--untracked-files=all")
    declared = {r["path"] for r in config["paths"]}
    for line in status.splitlines():
        if not line.startswith("?? ") or (line[3:].rstrip("/") not in declared):
            raise ValueError("remote worktree contains tracked or unexpected untracked changes")
    return config, text, records, name


def output_boundary(config, rule, env, records, name):
    remote = config["remotes"][name]
    main = remote["mainCheckout"]
    base = binding(rule, name, "base")
    if not isinstance(base, str) or not os.path.isabs(base):
        raise ValueError("missing or invalid remote binding")
    actual_base = os.path.realpath(base)
    if base != actual_base:
        raise ValueError("output base is not canonical or contains a symlink")
    if os.path.lexists(base):
        if not os.path.isdir(base):
            raise ValueError("output base is not a directory")
    else:
        parent = os.path.dirname(base)
        if not os.path.isdir(parent) or os.path.realpath(parent) != parent:
            raise ValueError("output base requires an existing canonical parent")
    output = os.path.join(base, config["task"])
    actual = os.path.realpath(output)
    for record in records:
        entry = record.split("\0")[0]
        if not entry.startswith("worktree "):
            continue
        worktree = os.path.realpath(entry[9:])
        if worktree == main:
            if inside(main, actual_base):
                raise ValueError("output overlaps main checkout")
            if inside(actual_base, main):
                if git(main, "ls-files", "--", os.path.relpath(actual_base, main)):
                    raise ValueError("output base contains tracked content")
                git(main, "check-ignore", "-q", "--", os.path.relpath(actual, main) + "/")
        elif overlap(actual_base, worktree):
            raise ValueError("output overlaps a worktree")
    for protected in (os.path.join(main, ".git"), os.path.join(common_dir(remote["worktree"]), "openspec")):
        if overlap(actual_base, os.path.realpath(protected)):
            raise ValueError("output overlaps protected path")
    for python in {remote["mainPython"], remote["python"]} - {None}:
        if env is not None and python == remote["python"]:
            prefix = env["prefix"]
        else:
            prefix = os.path.dirname(os.path.realpath(os.path.dirname(python)))
            if not any(os.path.exists(os.path.join(prefix, p)) for p in ("pyvenv.cfg", "conda-meta")):
                raise ValueError("cannot determine environment prefix: " + python)
        if overlap(actual_base, os.path.realpath(prefix)):
            raise ValueError("output overlaps environment")
    for other in config["paths"]:
        if other["mode"] in ("shared", "deps", "config"):
            source = binding(other, name, "source")
            if source is not None and overlap(actual_base, os.path.realpath(source)):
                raise ValueError("output overlaps shared input or protected source")
        elif (other != rule and other["mode"] == "per-task"
              and binding(other, name, "base") is not None):
            other_base = binding(other, name, "base")
            if overlap(actual, os.path.realpath(os.path.join(other_base, config["task"]))):
                raise ValueError("outputs overlap")
    return output


def plan(config, env, records, name):
    remote = config["remotes"][name]
    root = remote["worktree"]
    items = []
    for rule in config["paths"]:
        target = os.path.join(root, rule["path"])
        item = {"path": rule["path"], "mode": rule["mode"], "target": target, "action": "blocked"}
        items.append(item)
        try:
            safe_parents(root, rule["path"])
            mode = rule["mode"]
            if mode == "local":
                item["action"] = "keep"
                continue
            if mode == "forbidden":
                raise ValueError("path is forbidden")
            if git(root, "ls-files", "--", rule["path"]):
                raise ValueError("resource path is tracked: " + rule["path"])
            if mode == "shared-environment":
                if env is None:
                    raise ValueError("environment requires verification")
                source = env["prefix"]
            elif mode == "per-task":
                source = output_boundary(config, rule, env, records, name)
                base = binding(rule, name, "base")
                if not os.path.lexists(base):
                    item["createBase"] = base
            else:
                source = binding(rule, name, "source")
                if not os.path.exists(source):
                    raise ValueError("missing source: " + source)
                if mode == "config" and not os.path.isfile(source):
                    raise ValueError("config source must be a file")
                if mode == "deps":
                    if not config["checks"]["dependencyFiles"]:
                        raise ValueError("dependency checks are required")
                    dependencies(config, name)
                if mode == "shared" and os.access(source, os.W_OK):
                    item["warning"] = "shared source is writable; symlinks do not enforce read-only access"
            item["source"] = source
            if os.path.lexists(target):
                if mode != "config" and os.path.islink(target) and os.path.realpath(target) == os.path.realpath(source):
                    if not os.path.exists(source):
                        raise ValueError("source is missing")
                    item["action"] = "keep"
                    continue
                if mode == "config" and os.path.isfile(target) and not os.path.islink(target):
                    with open(target, "rb") as f, open(source, "rb") as g:
                        if f.read() == g.read():
                            item["action"] = "keep"
                            continue
                raise ValueError("destination already exists")
            if mode == "per-task" and os.path.lexists(source):
                raise ValueError("output directory already exists; refusing to claim")
            item["action"] = "copy" if mode == "config" else "link"
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            item["error"] = str(error)
    return {"machine": "remote", "items": items}


def removal(request):
    """Preview and re-check a synchronized detached checkout. Never force Git removal."""
    config, text, records, name = load(request)
    target, remote = request['root'], config['remotes'][name]
    main, sha = remote['mainCheckout'], request['sha']
    fields = next(r.split('\0') for r in records if r.split('\0')[0] == 'worktree ' + target)
    if (config['task'] != request['task'] or config['repository'] != request['repository']
            or os.path.basename(target) != config['task'] or os.path.basename(os.path.dirname(target)) != config['repository']
            or main != request['main'] or remote['host'] != request['host']
            or any(f.startswith(('locked', 'prunable')) for f in fields)):
        raise ValueError('paired removal target does not match')
    git(main, 'check-ref-format', 'refs/worktree-lifecycle/' + config['repository'] + '/' + config['task'])
    if git(main, 'rev-parse', '--verify', 'refs/worktree-lifecycle/' + config['repository'] + '/' + config['task']) != sha:
        raise ValueError('task ref changed')
    # Skip-worktree / assume-unchanged flags can hide modified tracked files from status.
    if any(not row.startswith('H ') for row in git(target, 'ls-files', '-v', '-z').split('\0') if row):
        raise ValueError('hidden or unmerged index entries')
    status = git(target, 'status', '--porcelain=v1', '--ignore-submodules=none', '-z', '--untracked-files=all', '--ignored=matching')
    rules = {rule['path']: rule for rule in config['paths']}
    preserved = []
    for item in filter(None, status.split('\0')):
        relative_path = item[3:]
        rule = rules.get(relative_path)
        link = os.path.join(target, relative_path)
        if item[:2] != '!!' or not rule or not os.path.islink(link):
            raise ValueError('uncommitted or unowned files; remote worktree retained')
        safe_parents(target, relative_path)
        mode = rule['mode']
        if mode == 'per-task':
            expected = output_boundary(config, rule, None, records, name)
        elif mode in ('shared', 'deps'):
            expected = binding(rule, name, 'source')
        elif mode == 'shared-environment' and remote['python']:
            expected = os.path.dirname(os.path.dirname(remote['python']))
        else:
            raise ValueError('unverified resource; remote worktree retained')
        actual = os.path.realpath(link)
        if not os.path.exists(link) or actual != os.path.realpath(expected) or overlap(actual, target):
            raise ValueError('resource link changed')
        preserved.append(actual)
    try:
        st = os.stat(target)
    except OSError as error:
        raise ValueError('cannot verify remote worktree identity') from error
    snapshot = digest([text.decode(), fields, status, sorted(preserved), st.st_dev, st.st_ino, st.st_ctime_ns])
    result = {'version': 1, 'target': target, 'sha': sha, 'snapshot': snapshot, 'preserved': sorted(preserved)}
    if request['action'] == 'remove-preview':
        return dict(result, state='ready', taskState='not-checked')
    if snapshot != request.get('snapshot'):
        raise ValueError('removal snapshot changed')
    git(main, 'worktree', 'remove', '--', target)
    if os.path.lexists(target) or any(r.split('\0')[0] == 'worktree ' + target for r in git(main, 'worktree', 'list', '--porcelain', '-z').split('\0\0')):
        raise ValueError('removal outcome unknown')
    return dict(result, state='removed')


def evaluate(request):
    if request.get('version') == 1 and request.get('action') in ('remove-preview', 'remove-apply'):
        return removal(request)
    if (request.get("version") != 1 or request.get("action") not in ("identity", "preview", "apply")
            or not isinstance(request.get("root"), str)
            or not re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", request.get("sha", ""))):
        raise ValueError("invalid resource request")
    config, text, records, name = load(request)
    remote = config["remotes"][name]
    identity = python_identity(remote["python"]) if remote["python"] else None
    if request["action"] == "identity":
        if identity is None:
            raise ValueError("remote Python missing")
        return {"snapshot": digest({"text": text.decode(), "python": identity}), "pythonIdentity": identity}
    needs_python = bool(remote["python"]) or any(r["mode"] == "shared-environment" for r in config["paths"]) or bool(config["checks"]["projectModules"])
    if needs_python and (identity is None or request.get("pythonIdentity") != identity):
        raise ValueError("remote interpreter trust missing or identity changed")
    env = environment(config, identity, name) if needs_python else None
    resource_plan = plan(config, env, records, name)
    paths = sorted({p for item in resource_plan["items"] for p in (item["target"], item.get("source")) if p})
    paths += sorted({p for item in resource_plan["items"] if "createBase" in item
                     for p in (item["createBase"], os.path.dirname(item["createBase"]))})
    paths += [os.path.join(root, name) for name in config["checks"]["dependencyFiles"]
              for root in (remote["mainCheckout"], remote["worktree"])]
    resources = [fingerprint(p) for p in paths]
    snapshot = digest({"text": text.decode(), "sha": request["sha"], "plan": resource_plan,
                       "environment": env, "resources": resources, "pythonIdentity": identity})
    # Interpreter probes may execute project code; detect their side effects before returning a plan.
    if load(request)[1] != text:
        raise ValueError("remote configuration changed during verification")
    if request["action"] == "preview":
        return {"snapshot": snapshot, "plan": resource_plan, "environment": env}
    if request.get("confirmed") is not True or request.get("snapshot") != snapshot:
        raise ValueError("confirmation missing or plan changed")
    if any(i["action"] == "blocked" for i in resource_plan["items"]):
        return {"snapshot": snapshot, "result": resource_plan, "environment": env, "incomplete": True}
    for item in resource_plan["items"]:
        if item["action"] == "keep":
            continue
        try:
            safe_parents(remote["worktree"], item["path"])
            os.makedirs(os.path.dirname(item["target"]), exist_ok=True)
            safe_parents(remote["worktree"], item["path"])
            if item["mode"] == "per-task":
                rule = next(r for r in config["paths"] if r["path"] == item["path"])
                if output_boundary(config, rule, env, records, name) != item["source"]:
                    raise ValueError("output boundary changed")
                if "createBase" in item:
                    os.mkdir(item["createBase"])
                os.mkdir(item["source"])
            if item["action"] == "link":
                os.symlink(item["source"], item["target"])
            else:
                with open(item["source"], "rb") as source, open(item["target"], "xb") as target:
                    shutil.copyfileobj(source, target)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            item.update(action="blocked", error=str(error))
            return {"snapshot": snapshot, "result": resource_plan, "environment": env, "incomplete": True}
    return {"snapshot": snapshot, "result": resource_plan, "environment": env}


try:
    result = evaluate(json.load(sys.stdin))
    print(json.dumps({"ok": True, **result}))
except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
    print(json.dumps({"ok": False, "error": str(error)}))
    sys.exit(1)
