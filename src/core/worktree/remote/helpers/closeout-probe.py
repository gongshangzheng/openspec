"""Fixed, read-only paired worktree observation. Never imports project code."""
import copy
import hashlib
import json
import os
import re
import subprocess
import sys


def git(cwd, *args, allow=(0,)):
    result = subprocess.run(['git', *args], cwd=cwd, capture_output=True, timeout=10)
    if result.returncode not in allow:
        raise ValueError('Git closeout observation failed')
    return result.returncode, result.stdout.decode('utf-8').rstrip('\n')


def canonical(value):
    if not isinstance(value, str) or not os.path.isabs(value) or os.path.normpath(value) != value:
        raise ValueError('canonical absolute paths required')
    cursor = value
    while True:
        if os.path.lexists(cursor) and (os.path.islink(cursor) or os.path.realpath(cursor) != cursor):
            raise ValueError('unsafe closeout path')
        parent = os.path.dirname(cursor)
        if parent == cursor:
            return value
        cursor = parent


def status(cwd, ignored=False):
    args = ['status', '--porcelain=v1', '-z', '--untracked-files=all']
    if ignored:
        args.append('--ignored=matching')
    raw = git(cwd, *args)[1].split('\0')
    entries = []
    i = 0
    while i < len(raw):
        item = raw[i]
        i += 1
        if not item:
            continue
        code, name = item[:2], item[3:]
        entries.append({'code': code, 'path': name})
        if 'R' in code or 'C' in code:
            if i >= len(raw) or not raw[i]:
                raise ValueError('invalid rename/copy status')
            i += 1
    return {'clean': not entries, 'entries': [{'code': e['code'], 'path': e['path'][:256]} for e in entries[:20]],
            'truncated': len(entries) > 20 or any(len(e['path']) > 256 for e in entries[:20])}


def main():
    request = json.load(sys.stdin)
    if request.get('version') != 1:
        raise ValueError('unsupported closeout protocol')
    main_dir, target = canonical(request['main']), canonical(request['target'])
    target_sha = request['targetSha']
    if not isinstance(target_sha, str) or not re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})', target_sha):
        raise ValueError('full target SHA required')
    if os.path.commonpath([main_dir, target]) in (main_dir, target):
        raise ValueError('overlapping closeout paths')
    common = os.path.realpath(os.path.join(main_dir, git(main_dir, 'rev-parse', '--git-common-dir')[1]))
    records = git(main_dir, 'worktree', 'list', '--porcelain', '-z')[1].split('\0\0')
    if records[0].split('\0')[0] != 'worktree ' + main_dir or not os.path.isdir(os.path.join(main_dir, '.git')) or os.path.realpath(os.path.join(main_dir, '.git')) != common or git(main_dir, 'rev-parse', '--show-toplevel')[1] != main_dir:
        raise ValueError('remote main checkout identity mismatch')
    head = git(main_dir, 'rev-parse', 'HEAD')[1]
    branch = git(main_dir, 'symbolic-ref', '--quiet', '--short', 'HEAD', allow=(0, 1))[1] or None
    exists = git(main_dir, 'cat-file', '-e', target_sha + '^{commit}', allow=(0, 1, 128))[0] == 0
    contained = exists and git(main_dir, 'merge-base', '--is-ancestor', target_sha, head, allow=(0, 1))[0] == 0
    main_status = status(main_dir)
    task = {'state': 'missing'}
    record = next((r for r in records if r.split('\0')[0] == 'worktree ' + target), None)
    if os.path.lexists(target):
        if not record or 'detached' not in record.split('\0') or git(target, 'rev-parse', '--show-toplevel')[1] != target or os.path.realpath(os.path.join(target, git(target, 'rev-parse', '--git-common-dir')[1])) != common:
            raise ValueError('remote task ownership mismatch')
        filename = os.path.join(common, 'openspec', 'worktrees', hashlib.sha256(target.encode('utf-8')).hexdigest() + '.json')
        if os.path.islink(filename) or not os.path.isfile(filename):
            raise ValueError('remote task configuration unavailable or tracked')
        with open(filename, 'rb') as handle:
            config = json.load(handle)
        if not isinstance(config, dict) or config.get('version') != 2 or not isinstance(config.get('remotes'), dict):
            raise ValueError('remote task configuration baseline mismatch')
        for machine in config['remotes'].values():
            if isinstance(machine, dict):
                machine.pop('lastPairingCheck', None)
        requested = request.get('remote')
        if requested is not None:
            if not isinstance(requested, str) or requested not in config['remotes']:
                raise ValueError('remote task configuration baseline mismatch')
            remote = config['remotes'][requested]
        else:
            matches = [(name, machine) for name, machine in config['remotes'].items()
                       if isinstance(machine, dict) and machine.get('worktree') == target
                       and machine.get('mainCheckout') == main_dir and machine.get('host') == request['host']]
            if len(matches) != 1:
                raise ValueError('remote task configuration baseline mismatch')
            remote = matches[0][1]
        stored = remote.get('syncedConfigDigest')
        unsigned = copy.deepcopy(config)
        for machine in unsigned['remotes'].values():
            if isinstance(machine, dict):
                machine['syncedConfigDigest'] = None
        digest = hashlib.sha256(json.dumps(unsigned, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
        task_head = git(target, 'rev-parse', 'HEAD')[1]
        if not request.get('expectedDigest') or stored != request['expectedDigest'] or digest != stored or config.get('repository') != request['repository'] or config.get('task') != request['task'] or remote.get('host') != request['host'] or remote.get('mainCheckout') != main_dir or remote.get('worktree') != target or remote.get('syncedCommit') != request['expectedHead'] or task_head != request['expectedHead']:
            raise ValueError('remote task configuration baseline mismatch')
        task = {'state': 'observed', 'head': task_head, 'status': status(target, ignored=True)}
    elif record:
        raise ValueError('registered remote task path is missing')
    print(json.dumps({'version': 1, 'main': main_dir, 'target': target, 'targetSha': target_sha,
                      'mainHead': head, 'mainBranch': branch, 'mainStatus': main_status,
                      'sourceDelivery': 'contains-target' if contained else 'missing-target', 'taskWorktree': task}))


try:
    main()
except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
    sys.stderr.write('remote closeout identity or observation could not be verified\n')
    sys.exit(2)
