import json
import os
import re
import subprocess
import sys
from gpu import GPUError, gpu_set


class Unknown(Exception):
    pass


def read_request():
    try:
        value = json.load(sys.stdin)
        cwd = value["cwd"]
    except (ValueError, TypeError, KeyError, OSError):
        raise Unknown("invalid capacity request") from None
    if not isinstance(cwd, str) or not os.path.isabs(cwd):
        raise Unknown("invalid capacity request") from None
    return value


def run(argv, timeout):
    try:
        return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=True).stdout
    except OSError as error:
        raise Unknown(f"{argv[0]} errno {error.errno}") from error
    except subprocess.TimeoutExpired as error:
        raise Unknown(f"{argv[0]} timed out") from error
    except subprocess.CalledProcessError as error:
        raise Unknown(f"{argv[0]} exit code {error.returncode}") from error


def existing(path):
    while not os.path.exists(path):
        parent = os.path.dirname(path)
        if parent == path:
            raise Unknown("capacity path unavailable") from None
        path = parent
    return path


def memory_available():
    if os.path.exists("/proc/meminfo"):
        try:
            with open("/proc/meminfo") as handle:
                for line in handle:
                    if line.startswith("MemAvailable:"):
                        return int(line.split()[1]) * 1024
        except (OSError, ValueError, IndexError):
            pass
        raise Unknown("memory availability unknown") from None
    out = run(["vm_stat"], 5)
    size = re.search(r"page size of (\d+) bytes", out)
    pages = dict(re.findall(r"Pages (free|inactive|speculative):\s+(\d+)\.", out))
    if size is None or len(pages) != 3:
        raise Unknown("memory availability unknown") from None
    return sum(int(v) for v in pages.values()) * int(size.group(1))


def working_directories(uid):
    # Maps pid to cwd; None means the cwd of an existing process could not be read.
    found = {}
    if os.path.isdir("/proc/self"):
        try:
            names = os.listdir("/proc")
        except OSError:
            raise Unknown("process listing unavailable") from None
        for name in names:
            if not name.isdigit():
                continue
            try:
                found[int(name)] = os.readlink(f"/proc/{name}/cwd")
            except PermissionError:
                found[int(name)] = None
            except OSError:
                continue
        return found
    pid = None
    for line in run(["lsof", "-a", "-u", str(uid), "-d", "cwd", "-Fpn"], 10).splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
        elif line.startswith("n") and pid is not None:
            found[pid] = line[1:]
    return found


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def inside(path, bases):
    return any(path == base or path.startswith(base.rstrip("/") + "/") for base in bases)


def observe(target):
    uid, me = os.getuid(), os.getpid()
    bases = {target, os.path.realpath(target)}
    patterns = [re.compile(r"(?<![\w.-])" + re.escape(base) + r"(?=$|[\s/:=,\"'])") for base in bases]
    # List processes first: a process that starts later is absent from both views, not half-seen.
    listing = run(["ps", "-ax", "-o", "pid=,uid=,stat=,command="], 10).splitlines()
    cwds = working_directories(uid)
    related = unverified = outside = 0
    for line in listing:
        parts = line.split(None, 3)
        if len(parts) < 3 or not parts[0].isdigit() or not parts[1].isdigit():
            continue
        pid, owner = int(parts[0]), int(parts[1])
        if pid == me or parts[2].startswith("Z"):
            continue
        cmd = parts[3] if len(parts) > 3 else ""
        if owner != uid:
            outside += 1
        elif any(p.search(cmd) for p in patterns):
            related += 1
        elif cwds.get(pid) is not None:
            related += 1 if inside(cwds[pid], bases) else 0
        elif alive(pid):
            # Exclude known system session daemons or processes with root-owned links
            if re.match(r"^(sshd:|systemd|\(sd-pam\)|/usr/lib/systemd/)", cmd):
                continue
            try:
                if os.lstat(f"/proc/{pid}/cwd").st_uid == 0:
                    continue
            except OSError:
                pass
            unverified += 1
    return {"related": related, "unverified": unverified, "outOfScope": outside}


def main():
    request = read_request()
    cwd = request["cwd"]
    try:
        stat = os.statvfs(existing(cwd))
    except OSError as error:
        raise Unknown(f"capacity disk: statvfs errno {error.errno}") from error
    cpus = os.cpu_count()
    if not cpus:
        raise Unknown("capacity cpu: CPU count unavailable")
    try:
        memory = memory_available()
    except Unknown as error:
        raise Unknown(f"capacity memory: {error}") from error
    except OSError as error:
        raise Unknown(f"capacity memory: errno {error.errno}") from error
    try:
        processes = observe(cwd)
    except Unknown as error:
        raise Unknown(f"capacity process: {error}") from error
    except OSError as error:
        raise Unknown(f"capacity process: errno {error.errno}") from error
    response = {
        "version": 1,
        "diskAvailable": stat.f_bavail * stat.f_frsize,
        "memoryAvailable": memory,
        "load": os.getloadavg()[0],
        "cpus": cpus,
        "processes": processes,
    }
    if {"gpu", "gpus"}.intersection(request.get("budget", {})):
        try:
            devices = gpu_set(request["budget"])
            if "gpus" in request["budget"]:
                response["gpus"] = devices
            else:
                response["gpu"] = devices[0]
        except GPUError as error:
            raise Unknown(f"capacity gpu: {error}") from error
    print(json.dumps(response))


try:
    main()
except (Unknown, OSError) as error:
    sys.stderr.write(str(error) + "\n")
    sys.exit(2)
