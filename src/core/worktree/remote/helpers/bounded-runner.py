import contextlib
import copy
import hashlib
import json
import stat
import os
import resource
import select
import signal
import subprocess
import sys
import time
from gpu import GPUError, gpu_set, gpu_group_memory

POLL = 0.1


class Refused(Exception):
    pass


def read_request():
    line = sys.stdin.readline()
    try:
        request = json.loads(line)
        budget = request["budget"]
        python, cwd, argv, sha = request["python"], request["cwd"], request["argv"], request["sha"]
    except (ValueError, TypeError, KeyError):
        raise Refused("invalid run request") from None
    if not isinstance(python, str) or not os.path.isabs(python) or not os.access(python, os.X_OK):
        raise Refused("configured interpreter unavailable")
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not os.path.isdir(cwd):
        raise Refused("worktree unavailable")
    if not isinstance(argv, list) or not all(isinstance(x, str) for x in argv):
        raise Refused("invalid argv")
    if not isinstance(budget.get("cpu"), (int, float)) or budget["cpu"] <= 0:
        raise Refused("invalid CPU budget")
    output_max = request.get("outputMaxBytes")
    if output_max is not None and (type(output_max) is not int or not 1 <= output_max <= 8192):
        raise Refused("invalid output byte limit")
    return python, cwd, argv, sha, budget, output_max, request.get("gpuIdentity"), request.get("configDigest"), request.get("pythonIdentity"), request.get("remote")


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


def strip_volatile(config):
    value = copy.deepcopy(config)
    for machine in (value.get("remotes") or {}).values():
        if isinstance(machine, dict):
            machine.pop("lastPairingCheck", None)
    return value


def store_path(cwd):
    common = subprocess.run(["git", "-C", cwd, "rev-parse", "--git-common-dir"],
                            capture_output=True, text=True, timeout=8, check=True).stdout.strip()
    common = os.path.realpath(common if os.path.isabs(common) else os.path.join(cwd, common))
    return os.path.join(common, "openspec", "worktrees", hashlib.sha256(cwd.encode("utf-8")).hexdigest() + ".json")


def verify_run_identity(python, cwd, sha, expected_digest, expected_python, requested):
    if os.path.realpath(cwd) != cwd:
        raise Refused("remote worktree path changed before launch")
    try:
        filename = store_path(cwd)
        if not stat.S_ISREG(os.lstat(filename).st_mode):
            raise Refused("remote configuration must be a regular file")
        with open(filename, "rb") as source:
            raw = source.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise Refused("remote configuration exceeds read limit")
        config = strip_volatile(json.loads(raw))
        name = selected_name(config, requested)
        remote = config["remotes"][name]
        encoded = json.dumps(config, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        if (hashlib.sha256(encoded).hexdigest() != expected_digest or config["version"] != 2
                or remote["worktree"] != cwd or remote["syncedCommit"] != sha or remote["python"] != python):
            raise Refused("remote configuration changed before launch")
        real = os.path.realpath(python)
        state = os.stat(real)
        digest = hashlib.sha256()
        with open(real, "rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        digest.update(f"{state.st_dev}:{state.st_ino}:{state.st_size}:{state.st_mtime_ns}:{state.st_ctime_ns}".encode())
        if expected_python != {"path": python, "real": real, "digest": digest.hexdigest()}:
            raise Refused("remote interpreter changed before launch")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        raise Refused("remote run identity could not be verified") from None


def head(cwd):
    try:
        return subprocess.run(["git", "-C", cwd, "rev-parse", "HEAD"], capture_output=True, text=True, timeout=8, check=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        raise Refused("worktree revision cannot be verified") from None


def verify_code_state(cwd, sha, phase="after execution"):
    if head(cwd) != sha:
        raise Refused(f"worktree is not at the confirmed commit {phase}")
    try:
        status = subprocess.run(["git", "-C", cwd, "status", "--porcelain=v1", "--untracked-files=no"],
                                capture_output=True, text=True, timeout=8, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        raise Refused(f"worktree tracked state cannot be verified {phase}") from None
    if status.strip():
        # Keep the diff on disk; never send potentially sensitive file contents to the controller.
        raise Refused(f"tracked files differ {phase}; changes retained for review")


def group_rss(pgid):
    try:
        out = subprocess.run(["ps", "-ax", "-o", "pgid=,rss="], capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        raise Refused("memory usage cannot be observed") from None
    total = 0
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit() and int(parts[0]) == pgid:
            total += int(parts[1]) * 1024
    return total


def kill_group(pgid):
    with contextlib.suppress(ProcessLookupError):
        os.killpg(pgid, signal.SIGKILL)


def main():
    python, cwd, argv, sha, budget, output_max, gpu_identity, config_digest, python_identity, requested = read_request()
    wall = budget["timeoutMs"] / 1000.0 * 0.9
    cpu_seconds = max(1, int(wall * budget["cpu"]))

    def limits():
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds))

    sink = subprocess.PIPE if output_max is not None else subprocess.DEVNULL
    devices = []
    env = None
    if "gpu" in budget or "gpus" in budget:
        try:
            devices = gpu_set(budget)
        except GPUError as error:
            raise Refused(f"GPU launch: {error}") from error
        identities = [{"uuid": device["uuid"], "index": device["index"]} for device in devices]
        if gpu_identity != (identities if "gpus" in budget else identities[0]):
            raise Refused("GPU identity changed before launch")
        if not all(device["sufficient"] for device in devices):
            raise Refused("GPU available memory below budget before launch")
        env = {**os.environ, "CUDA_DEVICE_ORDER": "PCI_BUS_ID", "CUDA_VISIBLE_DEVICES": ",".join(device["uuid"] for device in devices)}
    verify_run_identity(python, cwd, sha, config_digest, python_identity, requested)
    verify_code_state(cwd, sha, "before launch")
    child = subprocess.Popen([python, *argv], cwd=cwd, stdin=subprocess.DEVNULL, stdout=sink,
                             stderr=sink, start_new_session=True, preexec_fn=limits, env=env)
    streams = {stream: bytearray() for stream in (child.stdout, child.stderr) if stream is not None}
    active = list(streams)
    for stream in active:
        os.set_blocking(stream.fileno(), False)
    total = 0

    def collect(timeout):
        nonlocal total
        readable, _, _ = select.select([sys.stdin.fileno(), *(s.fileno() for s in active)], [], [], timeout)
        if sys.stdin.fileno() in readable and sys.stdin.readline() == "":
            raise Refused("controller disconnected; task stopped")
        for stream in active.copy():
            if stream.fileno() not in readable:
                continue
            data = os.read(stream.fileno(), 4096)
            if not data:
                active.remove(stream)
            else:
                total += len(data)
                if total > output_max:
                    raise Refused("output byte limit exceeded; task stopped")
                streams[stream].extend(data)
    pgid = child.pid
    start = time.monotonic()
    next_gpu_check = start
    try:
        while child.poll() is None:
            collect(POLL)
            if time.monotonic() - start > wall:
                raise Refused("wall-clock limit exceeded; task stopped")
            if group_rss(pgid) > budget["rssBytes"]:
                raise Refused("memory limit exceeded; task stopped")
            if devices and time.monotonic() >= next_gpu_check:
                try:
                    gpu_limits = budget["gpus"] if "gpus" in budget else [budget["gpu"]]
                    for index, device in enumerate(devices):
                        limit = gpu_limits[index]
                        if gpu_group_memory(device["uuid"], pgid) > limit["memoryBytes"]:
                            raise Refused(f"GPU memory limit exceeded on {device['uuid']}; task stopped")
                except GPUError as error:
                    raise Refused(f"GPU monitor: {error}; task stopped") from error
                next_gpu_check = time.monotonic() + 0.5
        kill_group(pgid)
        while active:
            collect(POLL)
            if time.monotonic() - start > wall:
                raise Refused("wall-clock limit exceeded; task stopped")
    except BaseException:
        kill_group(pgid)
        child.wait()
        raise
    finally:
        for stream in streams:
            stream.close()
    if child.returncode < 0:
        raise Refused(f"task terminated by signal {-child.returncode}")
    verify_code_state(cwd, sha)
    result = {"state": "completed", "code": child.returncode}
    if output_max is not None:
        if child.stdout is None or child.stderr is None:
            raise Refused("requested output pipes unavailable")
        try:
            result.update(stdout=streams[child.stdout].decode("utf-8"),
                          stderr=streams[child.stderr].decode("utf-8"))
        except UnicodeDecodeError:
            raise Refused("command output is not UTF-8") from None
    print(json.dumps(result))


try:
    main()
except Refused as error:
    if str(error) == "output byte limit exceeded; task stopped":
        print(json.dumps({"state": "blocked", "code": None, "diagnostic": str(error)}))
    else:
        sys.stderr.write(str(error) + "\n")
        sys.exit(3)
