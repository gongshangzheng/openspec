import os
import re
import subprocess


class GPUError(Exception):
    pass


UUID = r"GPU-[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
INDEX = r"(?:0|[1-9][0-9]*)"
MIB = 1024 * 1024


def nvidia(*arguments):
    try:
        return subprocess.run(["nvidia-smi", *arguments], capture_output=True,
                              text=True, timeout=3, check=True).stdout
    except FileNotFoundError as error:
        raise GPUError("nvidia-smi not found") from error
    except OSError as error:
        raise GPUError(f"nvidia-smi errno {error.errno}") from error
    except subprocess.TimeoutExpired as error:
        raise GPUError("nvidia-smi timed out") from error
    except subprocess.CalledProcessError as error:
        raise GPUError(f"nvidia-smi exit code {error.returncode}") from error


def gpu_capacity(budget):
    if not isinstance(budget, dict):
        raise GPUError("invalid NVIDIA budget")
    selector = budget.get("device")
    memory = budget.get("memoryBytes")
    if not isinstance(selector, str) or not re.fullmatch(f"{INDEX}|{UUID}", selector):
        raise GPUError("invalid NVIDIA device selector")
    if type(memory) is not int or memory <= 0:
        raise GPUError("invalid NVIDIA memory budget")
    devices = []
    for line in nvidia("-L").splitlines():
        match = re.fullmatch(rf"GPU ({INDEX}): .+ \(UUID: ({UUID})\)", line)
        if not match:
            raise GPUError("invalid or MIG NVIDIA device listing")
        devices.append(match.groups())
    if any(len({device[column] for device in devices}) != len(devices) for column in (0, 1)):
        raise GPUError("duplicate NVIDIA device identity")
    selected = [device for device in devices if selector in device]
    if len(selected) != 1:
        raise GPUError("selected NVIDIA device not found")
    index, uuid = selected[0]
    fields = [part.strip() for part in nvidia(
        "-i", uuid, "--query-gpu=index,uuid,memory.total,memory.free",
        "--format=csv,noheader,nounits").strip().split(",")]
    if len(fields) != 4 or fields[:2] != [index, uuid]:
        raise GPUError("NVIDIA capacity identity mismatch or malformed response")
    if not all(re.fullmatch(INDEX, part) for part in fields[2:]):
        raise GPUError("invalid NVIDIA memory response")
    total, free = map(int, fields[2:])
    if not 0 <= free <= total or total == 0:
        raise GPUError("invalid NVIDIA free memory")
    return {"index": index, "uuid": uuid, "freeBytes": free * MIB,
            "totalBytes": total * MIB, "sufficient": free * MIB >= memory}


def gpu_set(budget):
    if "gpus" in budget and "gpu" in budget:
        raise GPUError("gpu and gpus are mutually exclusive")
    requests = budget["gpus"] if "gpus" in budget else [budget["gpu"]]
    if not isinstance(requests, list) or not requests:
        raise GPUError("nonempty GPU device list required")
    devices = [gpu_capacity(entry) for entry in requests]
    if len({device["uuid"] for device in devices}) != len(devices):
        raise GPUError("duplicate physical GPU requested")
    return devices


def gpu_group_memory(uuid, pgid):
    total = 0
    for line in nvidia("-i", uuid, "--query-compute-apps=pid,used_gpu_memory",
                       "--format=csv,noheader,nounits").splitlines():
        fields = [part.strip() for part in line.split(",")]
        if len(fields) != 2 or not all(re.fullmatch(INDEX, field) for field in fields) or fields[0] == "0":
            raise GPUError("invalid NVIDIA process memory response")
        pid, memory = map(int, fields)
        try:
            group = os.getpgid(pid)
        except ProcessLookupError:
            continue
        except OSError as error:
            raise GPUError(f"GPU process group errno {error.errno}") from error
        if group == pgid:
            total += memory * MIB
    return total
