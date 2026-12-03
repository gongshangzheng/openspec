/**
 * Fixed bootstrap for the remote POSIX side of `git-protocol-v1`. It is the only
 * program sent over SSH; the request arrives as base64 JSON and is never evaluated.
 * It reads the checkout, refuses an unowned or unsafe target, performs at most one
 * requested checkout or configuration write, and answers with a bounded observation.
 * `state` answers with the observation and the configuration digest read on the same
 * connection; `checkout`, `config-write` and `config-verify` are the only writes.
 */
export const SSH_GIT_BOOTSTRAP: string = String.raw`import os,sys,json,base64,subprocess,re,hashlib,uuid,stat,zlib,bisect,copy
from contextlib import ExitStack
r=json.loads(base64.b64decode(sys.stdin.readline(),validate=True))
if r.get('version')!=1 or r.get('action') not in ('observe','state','checkout','config-write','config-verify'): raise ValueError('invalid protocol')
for k in ('sha','commonCommit'):
 if not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})',r.get(k,'')): raise ValueError('invalid SHA')
main=os.path.realpath(r['main']); target=r['target']
if not os.path.isabs(target) or os.path.normpath(target)!=target or not os.path.isabs(r['main']): raise ValueError('canonical paths required')
def git_bytes(cwd,*args):
 try:
  return subprocess.run(['git',*args],cwd=cwd,check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10).stdout
 except subprocess.CalledProcessError as error:
  detail=next((phrase for phrase in ['index.lock','would be overwritten by checkout','Permission denied'] if phrase.encode() in error.stderr),'')
  sys.stderr.write(f'git {args[0]} exit code {error.returncode}; {detail}\n');sys.exit(error.returncode if error.returncode>0 else 1)
 except subprocess.TimeoutExpired:
  sys.stderr.write('remote Git timed out\n');sys.exit(124)
def git(cwd,*args): return git_bytes(cwd,*args).decode('utf-8','surrogateescape').rstrip('\n')
def target_tree(proof):
 if not isinstance(proof,dict) or type(proof.get('version')) is not int or proof['version']!=1 or proof.get('sha')!=r['sha']: raise ValueError('invalid sync tree proof')
 if set(proof)=={'version','sha','unavailable'} and proof['unavailable'] is True: return None
 if set(proof)!={'version','sha','zlib'} or not isinstance(proof['zlib'],str) or not 0<len(proof['zlib'])<=65536: raise ValueError('invalid sync tree proof')
 try:
  stream=zlib.decompressobj()
  raw=stream.decompress(base64.b64decode(proof['zlib'],validate=True),1048577)
 except (ValueError,zlib.error): raise ValueError('invalid sync tree proof') from None
 if len(raw)>1048576 or not stream.eof or stream.unused_data or stream.unconsumed_tail or (raw and not raw.endswith(b'\0')): raise ValueError('invalid sync tree proof')
 paths=raw.split(b'\0')[:-1]
 if any(any(part in (b'',b'.',b'..') for part in p.split(b'/')) for p in paths) or len(paths)!=len(set(paths)): raise ValueError('invalid sync tree paths')
 return sorted(paths)
def store_file(common): return os.path.join(common,'openspec','worktrees',hashlib.sha256(target.encode('utf-8')).hexdigest()+'.json')
def normalize_config(value,clear):
 out=copy.deepcopy(value)
 remotes=out.get('remotes')
 if isinstance(remotes,dict):
  for machine in remotes.values():
   if isinstance(machine,dict):
    machine.pop('lastPairingCheck',None)
    if clear: machine['syncedConfigDigest']=None
 return out
def serial_config(value,clear): return json.dumps(normalize_config(value,clear),ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')
def config_digest(value,clear): return hashlib.sha256(serial_config(value,clear)).hexdigest()
def remote_name(config,requested):
 remotes=config.get('remotes')
 if not isinstance(remotes,dict) or not remotes: raise ValueError('remote configuration has no remotes')
 if requested is not None:
  if not isinstance(requested,str) or requested not in remotes: raise ValueError('unknown remote name')
  return requested
 default=config.get('defaultRemote')
 if default is not None:
  if not isinstance(default,str) or default not in remotes: raise ValueError('invalid default remote')
  return default
 if len(remotes)==1: return next(iter(remotes))
 raise ValueError('multiple remotes require an explicit remote')
def effective_binding(rule,name):
 overrides=rule.get('remotes') if isinstance(rule.get('remotes'),dict) else {}
 return overrides.get(name) or rule.get('remote')
def validate_config(config,requested):
 def text(value): return isinstance(value,str) and value!='' and re.search(r'[\x00-\x1f\x7f]',value) is None
 def abs_path(value): return isinstance(value,str) and os.path.isabs(value) and re.search(r'[\x00-\x1f\x7f]',value) is None
 def identifier(value): return isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*',value) is not None
 if not isinstance(config,dict) or set(config)-{'version','revision','repository','task','branch','change','local','remotes','defaultRemote','paths','checks','status'}: raise ValueError('remote configuration schema mismatch')
 if config.get('version')!=2 or type(config.get('revision')) is not int or not 1<=config['revision']<=9007199254740991: raise ValueError('invalid remote configuration schema')
 if not identifier(config.get('repository')) or not identifier(config.get('task')) or not text(config.get('branch')) or ('change' in config and not text(config['change'])): raise ValueError('invalid remote identity')
 local=config.get('local')
 if not isinstance(local,dict) or set(local)!={'worktree','mainCheckout','mainPython','python'}: raise ValueError('invalid remote local machine')
 if not abs_path(local.get('worktree')) or not abs_path(local.get('mainCheckout')) or (local.get('mainPython') is not None and not abs_path(local['mainPython'])) or (local.get('python') is not None and not abs_path(local['python'])): raise ValueError('invalid remote path')
 remotes=config.get('remotes')
 if not isinstance(remotes,dict) or not remotes: raise ValueError('remote configuration has no remotes')
 modes={'shared','per-task','shared-environment','deps','config','local','forbidden'}
 for key,machine in remotes.items():
  if not text(key) or '/' in key or '\\' in key or key in ('.','..') or not isinstance(machine,dict) or set(machine)-{'host','worktree','mainCheckout','mainPython','python','gitRemote','syncedCommit','syncedConfigDigest','helper','lastPairingCheck'}: raise ValueError('invalid remote machine')
  if not text(machine.get('host')) or not text(machine.get('gitRemote')) or not abs_path(machine.get('worktree')) or not abs_path(machine.get('mainCheckout')): raise ValueError('invalid remote binding')
  if (machine.get('mainPython') is not None and not abs_path(machine['mainPython'])) or (machine.get('python') is not None and not abs_path(machine['python'])): raise ValueError('invalid remote path')
  if machine.get('syncedCommit') is not None and not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})',machine['syncedCommit']): raise ValueError('invalid remote commit')
  if machine.get('syncedConfigDigest') is not None and (not isinstance(machine['syncedConfigDigest'],str) or not re.fullmatch(r'[0-9a-f]{64}',machine['syncedConfigDigest'])): raise ValueError('invalid remote digest')
  if 'lastPairingCheck' in machine and not isinstance(machine['lastPairingCheck'],dict): raise ValueError('invalid pairing check')
  if 'helper' in machine:
   h=machine['helper']
   if not isinstance(h,dict) or not {'installDir','gitUrl','commit'}<=set(h) or set(h)-{'installDir','gitUrl','commit','ownership'} or not abs_path(h.get('installDir')) or not text(h.get('gitUrl')) or not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})',h.get('commit','')): raise ValueError('invalid helper config')
 default=config.get('defaultRemote')
 if default is not None and (not text(default) or default not in remotes): raise ValueError('invalid default remote')
 name=remote_name(config,requested)
 paths=config.get('paths')
 if not isinstance(paths,list): raise ValueError('invalid remote paths')
 seen=[]
 for rule in paths:
  if not isinstance(rule,dict) or set(rule)-{'path','mode','local','remote','remotes'}: raise ValueError('invalid remote path rule')
  path=rule.get('path')
  if not isinstance(path,str) or not path or path.startswith('/') or re.search(r'[\\*?\[\]\x00-\x1f\x7f]',path) or any(x in ('','.','..') or x.lower()=='.git' for x in path.split('/')): raise ValueError('invalid remote path rule')
  if any(p==path or p.startswith(path+'/') or path.startswith(p+'/') for p in seen): raise ValueError('overlapping remote path rule')
  seen.append(path)
  if rule.get('mode') not in modes: raise ValueError('invalid remote path mode')
  for label in ('local','remote'):
   if label in rule and (not isinstance(rule[label],dict) or len(rule[label])!=1): raise ValueError('invalid remote binding')
  if 'remotes' in rule:
   if not isinstance(rule['remotes'],dict): raise ValueError('invalid remote binding')
   for override_key,override in rule['remotes'].items():
    if not isinstance(override_key,str) or not override_key or override_key in ('.','..') or '/' in override_key or '\\' in override_key or not isinstance(override,dict) or len(override)!=1: raise ValueError('invalid remote binding')
  required='base' if rule['mode']=='per-task' else 'source' if rule['mode'] in ('shared','deps','config') else None
  binding=effective_binding(rule,name)
  if required is None:
   if rule.get('local') is not None or rule.get('remote') is not None or rule.get('remotes') is not None: raise ValueError('invalid remote binding')
  else:
   for candidate in [rule.get('local'),rule.get('remote')]+list((rule.get('remotes') or {}).values()):
    if candidate is None: continue
    if set(candidate)!={required} or not abs_path(candidate[required]): raise ValueError('invalid remote binding')
   if binding is None: raise ValueError('missing remote binding')
 checks=config.get('checks')
 if not isinstance(checks,dict) or set(checks)-{'projectCheck'}!={'dependencyFiles','projectModules','requiredEnvNames','resourceAdapter'}: raise ValueError('invalid remote checks')
 for key in ('dependencyFiles','projectModules','requiredEnvNames'):
  if not isinstance(checks.get(key),list) or any(not text(x) for x in checks[key]): raise ValueError('invalid remote checks')
 if any(re.search(r'[\\*?\[\]]',x) or os.path.isabs(x) or any(y in ('','.','..') or y.lower()=='.git' for y in x.split('/')) for x in checks['dependencyFiles']): raise ValueError('invalid dependency file')
 if checks.get('resourceAdapter') is not None and not abs_path(checks['resourceAdapter']): raise ValueError('invalid remote adapter')
 if checks.get('projectCheck') is not None and not abs_path(checks['projectCheck']): raise ValueError('invalid project check')
 status=config.get('status')
 if not isinstance(status,dict) or set(status)!={'provisioning','verification'} or any(not text(x) for x in status.values()): raise ValueError('invalid remote status')
 return name
def read_store_config(common):
 fn=store_file(common)
 try: s=os.lstat(fn)
 except OSError: raise ValueError('invalid remote configuration') from None
 if stat.S_ISLNK(s.st_mode) or not stat.S_ISREG(s.st_mode): raise ValueError('invalid remote configuration')
 try:
  with open(fn,'rb') as f: value=json.loads(f.read())
 except (ValueError,UnicodeDecodeError,OSError): raise ValueError('invalid remote configuration') from None
 if not isinstance(value,dict): raise ValueError('invalid remote configuration')
 return value
def ensure_store_dir(common):
 base=os.path.join(common,'openspec')
 if os.path.lexists(base) and (os.path.islink(base) or not os.path.isdir(base)): raise ValueError('configuration store directory must not redirect')
 os.makedirs(base,mode=0o700,exist_ok=True)
 if os.path.realpath(base)!=base: raise ValueError('configuration store directory must not redirect')
 store=os.path.join(base,'worktrees')
 if os.path.lexists(store) and (os.path.islink(store) or not os.path.isdir(store)): raise ValueError('configuration store directory must not redirect')
 os.makedirs(store,mode=0o700,exist_ok=True)
 if os.path.realpath(store)!=store: raise ValueError('configuration store directory must not redirect')

def observe():
 common=os.path.realpath(os.path.join(main,git(main,'rev-parse','--git-common-dir')))
 if os.path.realpath(git(main,'rev-parse','--show-toplevel'))!=main or os.path.commonpath([main,target]) in (main,target): raise ValueError('invalid remote boundary')
 git(main,'merge-base','--is-ancestor',r['commonCommit'],'HEAD')
 records=git(main,'worktree','list','--porcelain','-z').split('\0\0')
 first=records[0].split('\0')
 if not first[0].startswith('worktree ') or 'bare' in first or r['main']!=main: raise ValueError('remote main checkout identity mismatch')
 firstpath=os.path.realpath(first[0][9:])
 if firstpath!=main and firstpath!=common: raise ValueError('remote main checkout identity mismatch')
 dotgit=os.path.join(main,'.git')
 if os.path.islink(dotgit) or not os.path.isdir(dotgit) or os.path.realpath(dotgit)!=common: raise ValueError('separate git directory is unsupported')
 if firstpath!=main: raise ValueError('remote main checkout identity mismatch')
 protected=[main,common]+[x.split('\0')[0][9:] for x in records if x.split('\0')[0].startswith('worktree ') and x.split('\0')[0][9:]!=target]
 cursor=target
 while True:
  if os.path.lexists(cursor):
   if os.path.islink(cursor) or os.path.realpath(cursor)!=cursor: raise ValueError('target has unsafe ancestor')
  parent=os.path.dirname(cursor)
  if parent==cursor: break
  cursor=parent
 for p in protected:
  if os.path.commonpath([target,p]) in (target,p): raise ValueError('target overlaps protected Git path')
 exists=os.path.lexists(target)
 record=next((x for x in records if x.split('\0')[0]=='worktree '+target),None)
 if exists and (not record or os.path.realpath(target)!=target): raise ValueError('unowned target')
 head=git(target,'rev-parse','HEAD') if exists else None
 raw=git(target,'status','--porcelain=v1','-z','--untracked-files=all','--ignored=matching') if exists else ''
 records=raw.split('\0'); entries=[]; i=0
 while i<len(records):
  item=records[i];i+=1
  if not item: continue
  code=item[:2];entries.append(dict(code=code,path=item[3:]))
  if 'R' in code or 'C' in code:
   if i>=len(records) or not records[i]: raise ValueError('invalid Git rename/copy status')
   i+=1
 old=None; name=None; selected=None; outputs={}; parents=set()
 if exists and (r.get('expectedDigest') or 'syncTree' in r):
  old=read_store_config(common)
  name=validate_config(old,r.get('remote'))
  selected=old['remotes'][name]
  if selected.get('worktree')!=target or selected.get('mainCheckout')!=main or old.get('repository')!=r.get('repository') or old.get('task')!=r.get('task'): raise ValueError('remote configuration identity mismatch')
  if r.get('expectedDigest'):
   stored=selected.get('syncedConfigDigest')
   if stored!=r['expectedDigest'] or config_digest(old,True)!=stored or selected.get('syncedCommit')!=r.get('expectedHead'): raise ValueError('remote configuration baseline mismatch')
   expected=r.get('expectedConfig')
   if not expected or any(old.get(k)!=expected.get(k) for k in ('version','repository','task','branch','local')) or any(selected.get(k)!=expected['remote'].get(k) for k in ('host','worktree','mainCheckout','gitRemote','syncedCommit')): raise ValueError('remote configuration identity mismatch')
  outputs={rule['path']:rule for rule in old['paths'] if rule['mode']=='per-task'}
  parents={p.rsplit('/',1)[0] for p in outputs if '/' in p}
  parents.update(parent[:i] for parent in tuple(parents) for i,ch in enumerate(parent) if ch=='/')
 residue_policy='syncTree' in r
 incoming=target_tree(r['syncTree']) if residue_policy else None
 if residue_policy and exists:
  has_target=subprocess.run(['git','--no-replace-objects','cat-file','-t',r['sha']],cwd=main,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=10)
  if has_target.returncode==0:
   if has_target.stdout!=b'commit\n': raise ValueError('target object is not a commit')
   if incoming is not None:
    actual=sorted(git_bytes(main,'--no-replace-objects','ls-tree','-rz','--name-only',r['sha']).split(b'\0')[:-1])
    if incoming!=actual: raise ValueError('sync tree proof does not match target commit')
    incoming=actual
  elif r.get('requireTargetObject') is True or r['action'] not in ('observe','state'): raise ValueError('target commit unavailable for sync recheck')
 if exists and old is not None:
  incoming_set=set(incoming or ())
  def conflicts(relative):
   raw=os.fsencode(relative)
   if raw in incoming_set or any(raw[:i] in incoming_set for i,b in enumerate(raw) if b==47): return True
   prefix=raw+b'/'
   i=bisect.bisect_left(incoming,prefix)
   return i<len(incoming) and incoming[i].startswith(prefix)
  test_dir='results/tests'
  if residue_policy: parents.add('results')
  directory_flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
  def open_directory(stack,name,parent=None):
   fd=os.open(name,directory_flags,dir_fd=parent)
   stack.callback(os.close,fd)
   return fd
  def parent_directory(stack,relative):
   fd=open_directory(stack,target)
   parts=relative.split('/')
   for part in parts[:-1]: fd=open_directory(stack,part,fd)
   return fd,parts[-1]
  def expand_children(parent,name,relative):
   # Never enumerate an undeclared subtree or follow a link into an output.
   if relative in parents and relative not in outputs and stat.S_ISDIR(os.stat(name,dir_fd=parent,follow_symlinks=False).st_mode):
    with ExitStack() as stack:
     fd=open_directory(stack,name,parent)
     children=sorted(os.listdir(fd))
     if children:
      for child in children: yield from expand_children(fd,child,relative+'/'+child)
      return
   yield dict(code='!!',path=relative)
  def exact_entries(entry):
   name=entry['path']
   if entry['code']!='!!' or not name.endswith('/') or name[:-1] not in parents:
    yield entry; return
   with ExitStack() as stack:
    fd,leaf=parent_directory(stack,name[:-1])
    yield from expand_children(fd,leaf,name[:-1])
  def managed_output(entry):
   if entry['code']!='!!': return False
   rule=outputs.get(entry['path'])
   if rule is None: return False
   base=effective_binding(rule,name).get('base'); output=os.path.join(base,old['task']); link=os.path.join(target,rule['path'])
   def overlaps(a,b): return os.path.commonpath([a,b]) in (a,b)
   if os.path.normpath(base)!=base or os.path.realpath(base)!=base or os.path.realpath(output)!=output or not os.path.isdir(output): return False
   if not os.path.islink(link) or os.readlink(link)!=output or os.path.realpath(link)!=output: return False
   if os.path.realpath(os.path.dirname(link))!=os.path.dirname(link): return False
   if git(target,'ls-files','--',rule['path']): return False
   # The incoming object is absent before transfer; local preview checks its tracked paths.
   has_sha=subprocess.run(['git','cat-file','-e',r['sha']+'^{commit}'],cwd=main,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10).returncode==0
   if has_sha and git(main,'ls-tree','-r','--name-only',r['sha'],'--',rule['path']): return False
   if overlaps(base,common): return False
   for wt in git(main,'worktree','list','--porcelain','-z').split('\0\0'):
    first=wt.split('\0')[0]
    if not first.startswith('worktree '): continue
    directory=os.path.realpath(first[9:])
    if directory==main:
     if os.path.commonpath([main,base])==base: return False
     if os.path.commonpath([base,main])==main:
      if git(main,'ls-files','--',os.path.relpath(base,main)): return False
      ignored=subprocess.run(['git','check-ignore','-q','--',os.path.relpath(output,main)+'/'],cwd=main,timeout=10)
      if ignored.returncode!=0: return False
    elif overlaps(base,directory): return False
   for other in old['paths']:
    if other['mode'] in ('shared','deps','config'):
     source=effective_binding(other,name)
     if source is not None and overlaps(base,os.path.realpath(source['source'])): return False
   for key in ('mainPython','python'):
    python=selected[key]
    if python:
     prefix=os.path.dirname(os.path.realpath(os.path.dirname(python)))
     if not any(os.path.exists(os.path.join(prefix,p)) for p in ('pyvenv.cfg','conda-meta')) or overlaps(base,prefix): return False
   return True
  verified_outputs=set()
  def residue_kind(relative):
   if relative==test_dir: return 'test-dir'
   parts=relative.split('/')
   if parts[-1]=='__pycache__' or len(parts)>1 and parts[-2]=='__pycache__': return 'cache'
   return None
  def cache_file(parent,name):
   return bool(re.fullmatch(r'.+\.[a-zA-Z0-9_-]+-[0-9]+(?:\.opt-[a-zA-Z0-9]+)?\.pyc',name)) and stat.S_ISREG(os.stat(name,dir_fd=parent,follow_symlinks=False).st_mode)
  def residue_reason(relative,kind):
   with ExitStack() as stack:
    fd,leaf=parent_directory(stack,relative)
    mode=os.stat(leaf,dir_fd=fd,follow_symlinks=False).st_mode
    if stat.S_ISLNK(mode): return 'unsafe-link'
    if kind=='test-dir':
     if not stat.S_ISDIR(mode) or os.listdir(open_directory(stack,leaf,fd)): return 'test-directory-not-empty'
    elif leaf=='__pycache__':
     if not stat.S_ISDIR(mode): return 'invalid-cache-entry'
     directory=open_directory(stack,leaf,fd)
     if not all(cache_file(directory,n) for n in os.listdir(directory)): return 'invalid-cache-entry'
    elif not cache_file(fd,leaf): return 'invalid-cache-entry'
    if incoming is None: return 'unverified-target-tree'
    # A single file status can still protect the containing cache directory.
    protected_path=relative.rsplit('/',1)[0] if kind=='cache' and leaf!='__pycache__' else relative
    return 'target-path-conflict' if conflicts(protected_path) else None
  blockers=[]
  for entry in entries:
   for item in exact_entries(entry):
    if managed_output(item):
     verified_outputs.add(item['path']); continue
    if residue_policy and item['code']=='!!':
     relative=item['path'].rstrip('/')
     kind=residue_kind(relative)
     if relative in outputs: reason='invalid-output-link'
     elif kind: reason=residue_reason(relative,kind)
     else: reason='unknown-ignored-entry'
     if reason is None: continue
     item=dict(item,reason=reason)
    blockers.append(item)
  if residue_policy and 'results' not in verified_outputs and not any(e['path'].rstrip('/') in ('results',test_dir) or e['path'].startswith(test_dir+'/') for e in blockers):
   # Git does not list an empty directory. Probe only the exact path and do not enter links.
   with ExitStack() as stack:
    fd=open_directory(stack,target)
    try: mode=os.stat('results',dir_fd=fd,follow_symlinks=False).st_mode
    except FileNotFoundError: mode=0
    if stat.S_ISDIR(mode):
     fd=open_directory(stack,'results',fd)
     try: mode=os.stat('tests',dir_fd=fd,follow_symlinks=False).st_mode
     except FileNotFoundError: mode=0
     if stat.S_ISDIR(mode) and not git(target,'ls-files','--',test_dir):
      reason=residue_reason(test_dir,'test-dir')
      if reason is not None: blockers.append(dict(code=None,path=test_dir,reason=reason))
  entries=blockers
 clean=not entries
 truncated=len(entries)>20 or any(len(entry['path'])>256 for entry in entries[:20])
 untracked=sum(entry['code']=='??' for entry in entries);ignored=sum(entry['code']=='!!' for entry in entries);checked=sum(entry['code'] is None for entry in entries)
 status=dict(entries=[dict(entry,path=entry['path'][:256]) for entry in entries[:20]],truncated=truncated,total=len(entries),tracked=len(entries)-untracked-ignored-checked,untracked=untracked,ignored=ignored)
 if checked: status['checked']=checked
 return dict(main=main,commonDir=common,target=target,head=head,clean=clean,registered=bool(record),detached=bool(record and 'detached' in record.split('\0')),status=status)
def remote_digest(common):
 try:
  value=read_store_config(common)
  name=validate_config(value,r.get('remote'))
  selected=value['remotes'][name]
  if value.get('repository')!=r.get('repository') or value.get('task')!=r.get('task'): return None
  if selected.get('worktree')!=target or selected.get('mainCheckout')!=main: return None
  return config_digest(value,True)
 except (OSError,ValueError,KeyError,TypeError): return None
o=observe()
if r['action']=='state':
 digest=remote_digest(o['commonDir']) if o['head'] is not None and o['registered'] else None
 print(json.dumps(dict(version=1,observation=o,configDigest=digest)));sys.exit(0)
if r['action']=='config-verify':
 if not o['clean'] or o['head']!=r['sha'] or not o['detached']: raise ValueError('remote state changed')
 candidate=r['candidate']; name=validate_config(candidate,r.get('remote')); selected=candidate['remotes'][name]
 if selected.get('syncedCommit')!=r['sha'] or candidate.get('repository')!=r.get('repository') or candidate.get('task')!=r.get('task') or selected.get('worktree')!=target or selected.get('mainCheckout')!=main: raise ValueError('candidate digest or identity mismatch')
 fn=store_file(o['commonDir'])
 s=os.lstat(fn)
 if stat.S_ISLNK(s.st_mode) or not stat.S_ISREG(s.st_mode): raise ValueError('invalid remote configuration')
 expected=serial_config(candidate,False)
 with open(fn,'rb') as f: actual=f.read()
 if actual!=expected: raise ValueError('configuration byte mismatch')
 print(json.dumps(dict(version=1,observation=o)));sys.exit(0)
if r['action']=='config-write':
 if not o['registered'] or not o['detached'] or not o['clean'] or o['head']!=r['sha']: raise ValueError('target state changed')
 candidate=r['candidate']; name=validate_config(candidate,r.get('remote')); selected=candidate['remotes'][name]
 written=serial_config(candidate,False)
 if config_digest(candidate,True)!=selected.get('syncedConfigDigest') or selected.get('syncedCommit')!=r['sha'] or candidate.get('repository')!=r.get('repository') or candidate.get('task')!=r.get('task') or selected.get('worktree')!=target or selected.get('mainCheckout')!=main: raise ValueError('candidate digest or identity mismatch')
 ensure_store_dir(o['commonDir'])
 fn=store_file(o['commonDir'])
 if os.path.lexists(fn) and not r.get('expectedDigest'): raise ValueError('existing configuration not owned')
 if not os.path.lexists(fn) and r.get('expectedDigest'): raise ValueError('remote configuration missing')
 lock=fn+'.lock'
 fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
 try:
  os.close(fd)
  if r.get('expectedDigest'):
   current=observe()
   if not current['clean'] or current['head']!=r['sha'] or not current['detached'] or remote_digest(o['commonDir'])!=r['expectedDigest']: raise ValueError('target changed before configuration update')
  temp=fn+'.'+uuid.uuid4().hex+'.tmp'
  try:
   configfd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
   with os.fdopen(configfd,'wb') as f: f.write(written)
   os.replace(temp,fn)
  finally:
   if os.path.lexists(temp): os.unlink(temp)
  with open(fn,'rb') as f:
   if f.read()!=written: raise ValueError('configuration readback mismatch')
  if git(target,'rev-parse','HEAD')!=r['sha']: raise ValueError('HEAD changed')
 finally: os.unlink(lock)
 print(json.dumps(dict(version=1,observation=o)));sys.exit(0)
if r['action']=='checkout':
 if o['head'] is not None:
  if not o['detached'] or not o['clean'] or o['head']!=r['expectedHead']: raise ValueError('existing target changed')
  if 'syncTree' in r:
   git(target,'--no-replace-objects','checkout','--no-overwrite-ignore','--detach',r['sha'])
  else: git(target,'checkout','--detach',r['sha'])
 else:
  if r['expectedHead'] is not None: raise ValueError('target missing')
  os.makedirs(os.path.dirname(target),exist_ok=True);git(main,'worktree','add','--detach',target,r['sha'])
 o=observe()
print(json.dumps(dict(version=1,observation=o)))
`;
