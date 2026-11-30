"""Bounded, explicit preservation of legacy runtime files; never Git cleanup/adoption."""
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path

MAX_FILES = 5000
MAX_BYTES = 512 * 1024 * 1024


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True, timeout=10).stdout


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def canonical(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def allowed_file(relative):
    parts = relative.split("/")
    if relative in (".worktree.json", "data/papers.db", "data/papers.db-wal", "data/papers.db-shm"):
        return True
    if parts[0] == ".run" and len(parts) > 1:
        return True
    return any(p in ("__pycache__", ".pytest_cache", ".ruff_cache") for p in parts[:-1])


def assert_idle(target):
    """Read-only process check; no process is killed by preservation."""
    output = subprocess.run(["ps", "-ax", "-o", "pid=,uid=,stat=,command="],
                            check=True, capture_output=True, text=True, timeout=10).stdout
    me, uid = os.getpid(), os.getuid()
    for line in output.splitlines():
        parts = line.split(None, 3)
        if len(parts) < 3 or not parts[0].isdigit() or not parts[1].isdigit():
            continue
        pid, owner = int(parts[0]), int(parts[1])
        if pid == me or owner != uid or parts[2].startswith("Z"):
            continue
        command = parts[3] if len(parts) > 3 else ""
        if str(target) in command:
            raise ValueError(f"related process active: {pid}; no files moved")
        if os.path.isdir("/proc/self"):
            try:
                cwd = os.readlink(f"/proc/{pid}/cwd")
            except FileNotFoundError:
                continue
            except PermissionError:
                if command.startswith(("sshd:", "systemd", "(sd-pam)", "/usr/lib/systemd/")):
                    continue
                raise ValueError(f"process cwd unknown: {pid}; no files moved") from None
            if cwd == str(target) or cwd.startswith(str(target) + "/"):
                raise ValueError(f"related process active: {pid}; no files moved")


def tree_inventory(target):
    """Hash a bounded whole worktree without following links or reading Git admin bytes."""
    entries, total, pending = [], 0, [target]
    while pending:
        parent = pending.pop()
        for path in sorted(parent.iterdir()):
            relative = path.relative_to(target).as_posix()
            if relative == ".git":
                if not path.is_file() or path.is_symlink():
                    raise ValueError("registered worktree Git file required")
                continue
            info = path.lstat()
            entry = {"path": relative, "mode": stat.S_IMODE(info.st_mode)}
            if stat.S_ISDIR(info.st_mode):
                if (path / ".git").exists():
                    raise ValueError("nested repository retained")
                entry["kind"] = "directory"
                pending.append(path)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                total += info.st_size
                if total > MAX_BYTES:
                    raise ValueError("whole-tree byte bound exceeded")
                entry.update(kind="file", size=info.st_size, sha256=sha(path), mtime_ns=info.st_mtime_ns)
            elif stat.S_ISLNK(info.st_mode):
                link = os.readlink(path)
                resolved = path.resolve()
                internal = target in resolved.parents
                lexical = Path(os.path.normpath(str(path.parent / link)))
                stable = (os.path.isabs(link) and not internal and resolved != target) or (
                    not os.path.isabs(link) and internal and target in lexical.parents)
                if not path.exists() or not stable:
                    raise ValueError(f"unstable or broken link retained: {relative} -> {link}")
                entry.update(kind="symlink", target=link)
            else:
                raise ValueError("special or hardlinked file retained")
            entries.append(entry)
            if len(entries) > MAX_FILES:
                raise ValueError("whole-tree file bound exceeded")
    return sorted(entries, key=lambda entry: entry["path"])


def inspect(request):
    main, target = Path(request["main"]), Path(request["target"])
    for p in (main, target):
        if not p.is_absolute() or p.resolve(strict=True) != p or p.is_symlink():
            raise ValueError("canonical existing Git paths required")
    current = target
    while current != current.parent:
        if current.is_symlink():
            raise ValueError("linked target ancestor")
        current = current.parent
    if main in target.parents or target in main.parents:
        raise ValueError("target overlaps main")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", request["task"]):
        raise ValueError("invalid task")
    if target.name != request["task"] or target.parent.name != request["repository"]:
        raise ValueError("target pairing path mismatch")
    if git(main, "rev-parse", "--show-toplevel").decode().strip() != str(main):
        raise ValueError("main checkout identity mismatch")
    common = (main / git(main, "rev-parse", "--git-common-dir").decode().strip()).resolve(strict=True)
    other_common = (target / git(target, "rev-parse", "--git-common-dir").decode().strip()).resolve(strict=True)
    if common != other_common or (main / ".git").resolve(strict=True) != common or not (main / ".git").is_dir():
        raise ValueError("Git common directory mismatch")
    records = git(main, "worktree", "list", "--porcelain", "-z").decode().split("\0\0")
    record = next((r for r in records if r.split("\0")[0] == "worktree " + str(target)), None)
    if record is None or "detached" not in record.split("\0"):
        raise ValueError("registered detached worktree required")
    assert_idle(target)
    head = git(target, "rev-parse", "HEAD").decode().strip()
    raw = git(target, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching")
    fields = [f.decode("utf-8", "strict") for f in raw.split(b"\0") if f]
    relocate = request.get("mode") == "relocate"
    whole_tree = tree_inventory(target) if relocate else []
    entries, files, blocked = [], {}, []
    for item in fields:
        code, relative = item[:2], item[3:]
        if code not in ("??", "!!"):
            # Renames may have an extra field: reject all tracked changes before parsing paths.
            raise ValueError("tracked changes present; preservation refused")
        if any(p in ("", ".", "..", ".git") for p in relative.rstrip("/").split("/")) or relative.startswith("/"):
            raise ValueError("unsafe status path")
        entries.append({"code": code, "path": relative})
        pending = [target / relative.rstrip("/")]
        while pending:
            path = pending.pop()
            rel = path.relative_to(target).as_posix()
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode):
                if relocate:
                    files[rel] = next(e for e in whole_tree if e["path"] == rel)
                else:
                    blocked.append({"path": rel, "reason": "symlink retained; not followed"})
            elif stat.S_ISDIR(info.st_mode):
                children = sorted(path.iterdir())
                if not children and not relocate:
                    blocked.append({"path": rel, "reason": "empty unowned directory retained"})
                if len(children) + len(pending) + len(files) + len(blocked) > MAX_FILES:
                    raise ValueError("preservation directory inventory exceeds file bound")
                pending.extend(children)
            elif not stat.S_ISREG(info.st_mode) or (not relocate and not allowed_file(rel)):
                blocked.append({"path": rel, "reason": "unapproved file type/path retained"})
            else:
                if info.st_nlink != 1:
                    raise ValueError("hardlinked runtime file retained")
                if info.st_size + sum(f.get("size", 0) for f in files.values()) > MAX_BYTES:
                    raise ValueError("preservation byte inventory exceeds bounded budget")
                files[rel] = {"path": rel, "size": info.st_size, "sha256": sha(path),
                              "backup_path": "files/" + hashlib.sha256(rel.encode()).hexdigest(),
                              "mtime_ns": info.st_mtime_ns, "mode": stat.S_IMODE(info.st_mode)}
                if len(files) > MAX_FILES or sum(f.get("size", 0) for f in files.values()) > MAX_BYTES:
                    raise ValueError("preservation inventory exceeds bounded budget")
    inventory = {"version": 1, "main": str(main), "target": str(target), "commonDir": str(common),
                 "task": request["task"], "repository": request["repository"], "head": head,
                 "status": entries, "files": sorted(files.values(), key=lambda x: x["path"]), "blocked": blocked}
    if relocate:
        inventory["mode"] = "relocate"
        inventory["tree"] = {"sha256": canonical(whole_tree), "entries": len(whole_tree),
                             "bytes": sum(e.get("size", 0) for e in whole_tree)}
    snapshot = canonical(inventory)
    destination = main / "results" / "worktree-recovery" / (request["task"] + ("-relocated-" if relocate else "-") + snapshot[:20])
    git(main, "check-ignore", "-q", "--", str(destination.relative_to(main)) + "/manifest.json")
    # Recovery tree must not resolve through links or overlap any registered worktree except main/results.
    cursor = destination
    while cursor != main:
        if cursor.is_symlink():
            raise ValueError("recovery destination has linked ancestor")
        cursor = cursor.parent
    for registered in records:
        first = registered.split("\0")[0]
        if first.startswith("worktree "):
            other = Path(first[9:])
            if other == main:
                continue
            if destination == other or destination in other.parents or other in destination.parents:
                raise ValueError("recovery destination overlaps a registered worktree")
    return {"state": "blocked" if blocked else "preview", "snapshot": snapshot,
            "destination": str(destination), "inventory": inventory}


def apply(request):
    preview = inspect(request)
    if preview["state"] != "preview" or request.get("snapshot") != preview["snapshot"]:
        raise ValueError("blocked or changed preservation snapshot")
    destination = Path(preview["destination"])
    if destination.exists():
        raise ValueError("recovery destination already exists; no overwrite")
    target, files = Path(request["target"]), preview["inventory"]["files"]
    # Preflight complete source snapshot again before writing anything.
    if inspect(request) != preview:
        raise ValueError("runtime files changed during confirmation")
    destination.mkdir(parents=True, exist_ok=False)
    (destination / "manifest.json").write_text(json.dumps(preview, ensure_ascii=False, indent=2), encoding="utf-8")
    if request.get("mode") == "relocate":
        return relocate_worktree(request, preview, destination, target)
    for entry in files:
        source = target / entry["path"]
        out = destination / entry["backup_path"]
        out.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive backup creation. Any error retains original files and partial backup.
        with source.open("rb") as src, out.open("xb") as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
        if sha(out) != entry["sha256"]:
            raise ValueError("backup hash mismatch; originals retained")
    if inspect(request) != preview:
        raise ValueError("source snapshot changed after backup; originals retained")
    for entry in files:
        source = target / entry["path"]
        if source.is_symlink() or sha(source) != entry["sha256"] or source.stat().st_mtime_ns != entry["mtime_ns"]:
            raise ValueError("source changed before move; backups retained")
        source.unlink()
        parent = source.parent
        while parent != target:
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent
    if git(target, "rev-parse", "HEAD").decode().strip() != preview["inventory"]["head"]:
        raise ValueError("HEAD changed during preservation; state unknown")
    result = {"state": "preserved", "files": len(files), "snapshot": preview["snapshot"],
              "destination": str(destination), "note": "no ownership adoption or Git ref change performed"}
    (destination / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def relocate_worktree(request, preview, destination, target):
    tree = tree_inventory(target)
    if canonical(tree) != preview["inventory"]["tree"]["sha256"]:
        raise ValueError("whole-tree changed before relocation; originals retained")
    (destination / "tree-manifest.json").write_text(json.dumps(tree, ensure_ascii=False, indent=2))
    if inspect(request) != preview:
        raise ValueError("source changed before relocation; originals retained")
    moved = destination / "worktree"
    git(Path(request["main"]), "worktree", "move", str(target), str(moved))
    if target.exists() or tree_inventory(moved) != tree:
        raise ValueError(f"relocation verification failed; inspect retained worktree at {moved}")
    if git(moved, "rev-parse", "HEAD").decode().strip() != preview["inventory"]["head"]:
        raise ValueError("relocated HEAD mismatch; no automatic rollback")
    records = git(Path(request["main"]), "worktree", "list", "--porcelain", "-z").decode().split("\0\0")
    record = next((r for r in records if r.split("\0")[0] == "worktree " + str(moved)), None)
    if record is None or "detached" not in record.split("\0"):
        raise ValueError("relocated Git registration mismatch")
    result = {"state": "preserved", "mode": "relocate", "snapshot": preview["snapshot"],
              "destination": str(destination), "worktree": str(moved), "tree": preview["inventory"]["tree"],
              "note": "whole worktree retained; original path vacant; no ownership adoption or ref changes"}
    (destination / "result.json").write_text(json.dumps(result, indent=2))
    return result


def main():
    request = json.load(sys.stdin)
    if request.get("version") != 1 or request.get("action") not in ("preview", "apply") or request.get("mode", "files") not in ("files", "relocate"):
        raise ValueError("invalid preservation request")
    result = inspect(request) if request["action"] == "preview" else apply(request)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(json.dumps({"state": "blocked", "diagnostic": str(error)}, ensure_ascii=False))
        sys.exit(1)
