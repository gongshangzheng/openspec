"""Read fixed progress metadata from an explicitly paired task output; never run user argv."""
import copy
import hashlib
import json
import os
import re
import resource
import stat
import subprocess
import sys
import time

MAX_FILE = 65536
MAX_OUTPUT = 8192
FILES = ('status.json', 'progress.jsonl', 'summary.json', 'failure.json', 'validated-summary.json')
FIELDS = ('policy', 'visually_reviewed', 'execution_status', 'completed_intervals',
          'total_intervals', 'last_counts', 'intervals', 'counts', 'elapsed_seconds',
          'validated', 'eligible_intervals', 'retained_intervals', 'excluded_intervals',
          'clips', 'offset', 'video', 'error')


def git(root, *args):
    return subprocess.run(['git', '-C', root, *args], check=True, capture_output=True,
                          text=True, timeout=5).stdout.strip()


def selected_name(config, requested):
    remotes = config.get('remotes')
    if not isinstance(remotes, dict) or not remotes:
        raise ValueError('remote configuration has no remotes')
    if requested is not None:
        if not isinstance(requested, str) or requested not in remotes:
            raise ValueError('unknown remote name')
        return requested
    default = config.get('defaultRemote')
    if default is not None:
        if not isinstance(default, str) or default not in remotes:
            raise ValueError('invalid default remote')
        return default
    if len(remotes) == 1:
        return next(iter(remotes))
    raise ValueError('multiple remotes require an explicit remote')


def strip_volatile(config):
    value = copy.deepcopy(config)
    remotes = value.get('remotes') if isinstance(value, dict) else None
    if isinstance(remotes, dict):
        for machine in remotes.values():
            if isinstance(machine, dict):
                machine.pop('lastPairingCheck', None)
    return value


def store_path(root):
    common = git(root, 'rev-parse', '--git-common-dir')
    common = os.path.realpath(common if os.path.isabs(common) else os.path.join(root, common))
    return os.path.join(common, 'openspec', 'worktrees', hashlib.sha256(root.encode('utf-8')).hexdigest() + '.json')


def regular_read(filename, maximum):
    fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            raise ValueError('progress file is not an owned regular file')
        if info.st_size > maximum:
            raise ValueError('progress file exceeds observation bound')
        data = os.read(fd, maximum + 1)
        after = os.fstat(fd)
        if len(data) > maximum or (info.st_ino, info.st_size, info.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
            raise ValueError('progress file changed during observation; retry later')
        return data, info
    finally:
        os.close(fd)


def evaluate(request):
    if (not {'version', 'config', 'run'} <= set(request) or set(request) - {'version', 'config', 'run', 'remote'}
            or request['version'] != 1):
        raise ValueError('invalid observation request')
    config = request['config']
    name = selected_name(config, request.get('remote'))
    remote = config['remotes'][name]
    root = remote['worktree']
    if not os.path.isabs(root) or os.path.realpath(root) != root:
        raise ValueError('noncanonical paired worktree')
    content, _ = regular_read(store_path(root), MAX_FILE)
    actual = json.loads(content)
    if not isinstance(actual, dict) or actual.get('version') != 2 or not isinstance(actual.get('remotes'), dict):
        raise ValueError('remote configuration identity mismatch')
    if strip_volatile(actual) != strip_volatile(config):
        raise ValueError('remote configuration differs from paired local configuration')
    unsigned = copy.deepcopy(actual)
    for machine in unsigned['remotes'].values():
        if isinstance(machine, dict):
            machine['syncedConfigDigest'] = None
    digest = hashlib.sha256(json.dumps(unsigned, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    if not remote.get('syncedCommit') or digest != remote.get('syncedConfigDigest'):
        raise ValueError('remote synchronized configuration digest mismatch')
    if git(root, 'rev-parse', '--show-toplevel') != root or git(root, 'rev-parse', 'HEAD') != remote['syncedCommit']:
        raise ValueError('remote paired revision mismatch')
    main = remote['mainCheckout']
    records = git(main, 'worktree', 'list', '--porcelain', '-z').split('\0\0')
    if records[0].split('\0')[0] != 'worktree ' + main:
        raise ValueError('remote main identity mismatch')
    record = next((r for r in records if r.split('\0')[0] == 'worktree ' + root), None)
    if not record or 'detached' not in record.split('\0'):
        raise ValueError('remote paired detached registration missing')
    if git(root, 'status', '--porcelain=v1', '--untracked-files=no'):
        raise ValueError('remote tracked files changed')
    run = request['run']
    if not isinstance(run, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+', run) or any(p in ('.', '..', '.git') for p in run.split('/')):
        raise ValueError('invalid run path')
    rule = next((r for r in config['paths'] if r['mode'] == 'per-task' and run.startswith(r['path'] + '/')), None)
    if rule is None:
        raise ValueError('run is outside declared per-task output')
    bindings = rule.get('remotes') if isinstance(rule.get('remotes'), dict) else {}
    binding = bindings.get(name) or rule.get('remote')
    if not isinstance(binding, dict) or not isinstance(binding.get('base'), str):
        raise ValueError('declared task output binding changed')
    base = os.path.join(binding['base'], config['task'])
    if os.path.realpath(base) != base or not os.path.isdir(base):
        raise ValueError('noncanonical task output root')
    declared = os.path.join(root, rule['path'])
    if os.path.realpath(declared) != base:
        raise ValueError('declared task output binding changed')
    directory = os.path.join(base, run[len(rule['path']) + 1:])
    if os.path.realpath(directory) != directory or not os.path.isdir(directory):
        raise ValueError('run directory missing or contains symlink')
    entries = {}
    for name in FILES:
        filename = os.path.join(directory, name)
        try:
            data, info = regular_read(filename, MAX_FILE)
        except FileNotFoundError:
            entries[name] = {'exists': False}
            continue
        if name == 'progress.jsonl':
            lines = data.splitlines(keepends=True)
            complete = [line for line in lines if line.endswith(b'\n')]
            value = [json.loads(line) for line in complete[-2:]]
        else:
            value = json.loads(data)
            if not isinstance(value, dict):
                raise ValueError('progress record must be an object')
            value = {k: value[k] for k in FIELDS if k in value}
            if name == 'summary.json':
                original = json.loads(data)
                if isinstance(original.get('batches'), list):
                    value['batches_count'] = len(original['batches'])
        entries[name] = {'exists': True, 'bytes': info.st_size, 'mtime': info.st_mtime,
                         'sha256': hashlib.sha256(data).hexdigest(), 'value': value}
    return {'version': 1, 'state': 'observed', 'observedAt': time.time(), 'run': run,
            'sha': remote['syncedCommit'], 'files': entries,
            'coverage': 'Fixed progress files only; no process-liveness or validation-success assertion.'}


def main():
    resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
    # The Linux remote enforces address-space bounds. macOS fixture execution
    # cannot enforce this rlimit; fixed read/output bounds still apply there.
    if sys.platform.startswith('linux'):
        resource.setrlimit(resource.RLIMIT_AS, (134217728, 134217728))
    raw = sys.stdin.buffer.read(MAX_FILE + 1)
    if len(raw) > MAX_FILE:
        raise ValueError('observation request too large')
    result = evaluate(json.loads(raw))
    output = json.dumps(result)
    if len(output.encode()) > MAX_OUTPUT:
        raise ValueError('observation output exceeds byte bound')
    print(output)


if __name__ == '__main__':
    main()
