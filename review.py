"""Local text review queue. No project code is executed."""
import argparse
import contextlib
import difflib
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
import unicodedata
import uuid

HOME = Path.home() / '.orca-change-review'
DIR = os.O_DIRECTORY | os.O_NOFOLLOW
LIMIT = 120000


def require(ok, message='请求无效'):
    if not ok:
        raise ValueError(message)


def clean(s):
    require(isinstance(s, str) and s.strip() and len(s) <= 500 and
            not re.search(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', s), '名称或指令无效')
    return s


def safe(name):
    parts = clean(name).split('/')
    for p in parts:
        require(p and not p.startswith('.') and '\\' not in p and
                not re.search(r'(^id_(rsa|ed25519)|credential|secret|password|\.pem$|\.key$|\.p12$|\.pfx$)', p, re.I),
                '拒绝越界、隐藏或敏感路径')
    return parts


@contextlib.contextmanager
def parent(root, name):
    parts = safe(name)
    require(os.path.isabs(root) and '..' not in Path(root).parts)
    fd = os.open('/', DIR)
    try:
        for p in list(Path(root).parts[1:]) + parts[:-1]:
            new = os.open(p, DIR, dir_fd=fd)
            os.close(fd)
            fd = new
        yield fd, parts[-1]
    finally:
        os.close(fd)


def read(fd, leaf):
    try:
        src = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        return [None, None]
    with os.fdopen(src, 'rb') as stream:
        info = os.fstat(src)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o7000,
                '只支持普通单链接文件')
        data = stream.read(LIMIT + 1)
        require(len(data) <= LIMIT and b'\0' not in data, '文件过大或含二进制内容')
        text = data.decode()
        require(text.count('\n') <= 3000 and not re.search(
            r'-----BEGIN .*PRIVATE KEY-----|[\u202a-\u202e\u2066-\u2069]', text), '行数超限或含私钥、方向控制符')
        require(len(lines(text)) <= 3000, '行数超限')
        return [text, stat.S_IMODE(info.st_mode)]


def snapshot(root, name):
    with parent(root, name) as (fd, leaf):
        return read(fd, leaf)


def replace(root, name, old, new):
    with parent(root, name) as (fd, leaf):
        tmp = '.review-' + uuid.uuid4().hex
        if new[0] is not None:
            out = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd)
        try:
            if new[0] is not None:
                with os.fdopen(out, 'wb') as stream:
                    stream.write(new[0].encode())
                    stream.flush()
                    os.fchmod(out, new[1])
                    os.fsync(out)
            require(read(fd, leaf) == old, '基线冲突 ' + name)
            if new[0] is None:
                os.unlink(leaf, dir_fd=fd)
            elif old[0] is None:
                os.link(tmp, leaf, src_dir_fd=fd, dst_dir_fd=fd)
            else:
                os.replace(tmp, leaf, src_dir_fd=fd, dst_dir_fd=fd)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp, dir_fd=fd)


def path(key):
    require(re.fullmatch('[0-9a-f]{32}', key))
    return HOME / (key + '.json')


def save(task):
    target = path(task['id'])
    with tempfile.NamedTemporaryFile(dir=HOME, mode='w', delete=False) as f:
        json.dump(task, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, target)


def load(key):
    with os.fdopen(os.open(path(key), os.O_RDONLY | os.O_NOFOLLOW)) as f:
        t = json.load(f)
    require(t['id'] == key)
    return t


def create(root, task, source, names):
    require(0 < len(names) <= 32 and len({unicodedata.normalize('NFD', n.casefold()) for n in names}) == len(names))
    require('..' not in Path(root).parts)
    root = clean(os.path.abspath(root))
    require(root != '/' and HOME not in Path(root).parents and Path(root) != HOME)
    key = uuid.uuid4().hex
    work = HOME / key
    files = []
    for name in names:
        before = snapshot(root, name)
        files.append(dict(name=name, before=before))
    work.mkdir()
    for file in files:
        dst = work / file['name']
        dst.parent.mkdir(parents=True, exist_ok=True)
        if file['before'][0] is not None:
            with dst.open('xb') as f:
                f.write(file['before'][0].encode())
    save(dict(id=key, root=root, task=clean(task), source=clean(source), time=time.time(),
              files=files, draft=True, rev=0, events=[]))
    return dict(id=key, work=str(work))


def lines(s):
    return (s or '').splitlines(keepends=True)


def changes(f):
    a, b = lines(f['before'][0]), lines(f['after'][0])
    if not a or not b:
        return [[0, len(a), 0, len(b)]]
    return [[i,j,k,l] for tag,i,j,k,l in difflib.SequenceMatcher(None,a,b,autojunk=False).get_opcodes()
            if tag != 'equal']


def submit(t):
    require(t['draft'], '已经提交')
    changed = []
    for f in t['files']:
        text = snapshot(str(HOME / t['id']), f['name'])[0]
        if text != f['before'][0]:
            mode = f['before'][1]
            f['after'] = [text, None if text is None else (0o600 if mode is None else mode)]
            changed.append(f)
    return publish(t, changed)


def publish(t, files):
    require(files, '没有改动')
    for f in files:
        f['blocks'] = changes(f)
        f['states'] = ['待审'] * len(f['blocks'])
    t.update(files=files, draft=False, time=time.time())
    require(len(json.dumps(t,ensure_ascii=False).encode()) < 350000 and
            sum(len(f['blocks']) for f in files) <= 500, '请拆分任务')
    save(t)
    return summary(t)


def current(f):
    if all(s == '接受' for s in f['states']):
        return f['after']
    a, b = lines(f['before'][0]), lines(f['after'][0])
    for state, (i,j,k,l) in reversed(list(zip(f['states'], f['blocks']))):
        if state == '接受':
            a[i:j] = b[k:l]
    return [''.join(a), f['before'][1]] if a else f['before']


def summary(t):
    states = [s for f in t['files'] for s in f['states']]
    return dict({k:t[k] for k in ('id','task','root','source','time','rev')},
                pending=states.count('待审'), accepted=states.count('接受'),
                rejected=states.count('拒绝'), interrupted='journal' in t)


def recover(t):
    # A crash may leave only a prefix written. Never overwrite a third value.
    for name, old, new in reversed(t['journal']):
        actual = snapshot(t['root'], name)
        if actual == new:
            replace(t['root'], name, new, old)
        else:
            require(actual == old, '恢复冲突，需人工核对 ' + name)
    del t['journal']
    save(t)


def decide(t, req):
    action = req['op']
    fi, bi = req.get('file'), req.get('block')
    writes = []
    chosen = []
    for n, f in enumerate(t['files']):
        if fi is not None and fi != n:
            continue
        old = current(f)
        for m, state in enumerate(f['states']):
            if state == '待审' and (bi is None or bi == m):
                chosen.append([n,m])
                f['states'][m] = '接受' if action == 'accept' else '拒绝'
        new = current(f)
        if new != old:
            require(snapshot(t['root'], f['name']) == old, '基线冲突 ' + f['name'])
            writes.append([f['name'], old, new])
    require(chosen, '没有待审改动')
    t['rev'] += 1
    t['events'].append([time.time(), action, chosen])
    if writes:
        previous = load(t['id'])
        previous['journal'] = writes
        save(previous)
        done = []
        try:
            for w in writes:
                replace(t['root'], *w)
                done.append(w)
            save(t)
        except Exception:
            previous['journal'] = done
            save(previous)
            recover(previous)
            raise
    else:
        save(t)
    return summary(t)


def rollback(t):
    files = []
    for f in t['files']:
        if '接受' in f['states']:
            old = current(f)
            require(snapshot(t['root'], f['name']) == old, '回滚基线冲突 ' + f['name'])
            files.append(dict(name=f['name'], before=old, after=f['before']))
    return publish(dict(id=uuid.uuid4().hex, task='回滚 · '+t['task'][:490], root=t['root'],
                        source=t['id'], rev=0, events=[]), files)


def panel(req):
    op = req['op']
    if op == 'list':
        items = [summary(t) for p in HOME.glob('*.json') for t in [load(p.stem)] if not t['draft']]
        items.sort(key=lambda x:x['time'], reverse=True)
        start = req.get('offset', 0)
        return dict(items=items[start:start+50], total=len(items))
    t = load(req['id'])
    require(not t['draft'])
    if op == 'get':
        if 'journal' in t:
            t['journal'] = True
        return t
    require(req['rev'] == t['rev'], '任务已更新，请刷新')
    if op == 'recover' and 'journal' in t:
        recover(t)
        return summary(t)
    require('journal' not in t, '上次写入中断，请先恢复')
    if op == 'rollback':
        return rollback(t)
    require(op in ('accept','reject'))
    return decide(t, req)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    subs = parser.add_subparsers(dest='cmd', required=True)
    begin = subs.add_parser('begin')
    for arg in ('root','task','source'):
        begin.add_argument('--'+arg, required=True)
    begin.add_argument('files', nargs='+')
    subs.add_parser('submit').add_argument('id')
    subs.add_parser('status').add_argument('id')
    subs.add_parser('_panel', help='仅供面板内部调用')
    args = parser.parse_args()
    req = json.load(sys.stdin) if args.cmd == '_panel' else {}
    HOME.mkdir(mode=0o700, exist_ok=True)
    info = HOME.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and
            info.st_mode & 0o077 == 0, '队列目录权限异常')
    with os.fdopen(os.open(HOME/'lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'r+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.cmd == 'begin':
            return create(args.root,args.task,args.source,args.files)
        if args.cmd == 'submit':
            return submit(load(args.id))
        if args.cmd == 'status':
            t = load(args.id)
            return dict(draft=True) if t['draft'] else summary(t)
        return panel(req)


if __name__ == '__main__':
    try:
        print(json.dumps(main(), ensure_ascii=False, separators=(',',':')))
    except Exception as e:
        print(json.dumps(dict(error=str(e) if type(e) is ValueError else
                              '操作失败，请核对文件类型、路径、权限和队列状态 '+type(e).__name__), ensure_ascii=False))
        sys.exit(0 if sys.argv[1:] == ['_panel'] else 1)
