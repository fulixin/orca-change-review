"""One event-driven reconciliation. Never edit Orca's managed metadata."""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
PLUGIN = Path(__file__).parent.parent.name
SUPPORTED = ('local.change-review', 'fuxiaoxin89.change-review')
TITLE = '## 项目文件变更审查'
RULE = """
## 项目文件变更审查

- 本机 Change Review 默认先审查再生效。自己处理或派给 worker 时均须以项目当前文件（含未提交、未跟踪内容）为基准，仅在隔离副本中生成候选变更。除非用户明确要求直接生效，提出修改需求本身不代表接受候选差异。不得将密钥或敏感凭据写入明文审查队列。
- 用 /Applications/Orca.app/Contents/Resources/bin/orca plugin list --environment local --json 查询已启用的 {plugin}，取其 source.contentHash（仅限 64 位小写十六进制），按本机实际目录名选择 orca 或 Orca，用 /usr/bin/python3 -I "$HOME/Library/Application Support/orca/plugins/{plugin}/<替换为该哈希>/review.py" 调用已安装工具。先执行 begin --root '<项目物理绝对路径>' --task '<用户需求>' --source '<Bot 名及任务标识>' -- '<相对文件路径>'，可列多个文件。只编辑返回的 work，再用同一工具 submit '<id>' 和 status '<id>'，报告审查编号、文件清单与差异，提醒用户在「变更审查」面板刷新待审列表。
- 工具不可用或不支持该变更时，在聊天展示脱敏差异并等用户明确确认。拒绝后不写入，接受时只应用批准的版本和范围，基线变化则停止并重新展示差异。插件已应用的变更不得重复写入。区分待审和已生效，验证后再报告完成。

""".strip().format(plugin=PLUGIN if PLUGIN in SUPPORTED else SUPPORTED[0])


def roster():
    result = json.loads(subprocess.check_output(
        [CLI, 'bot', 'list', '--environment', 'local', '--json'],
        timeout=20, stderr=subprocess.DEVNULL))
    if result.get('ok') is not True:
        raise ValueError()
    return result['result']['bots']


@contextlib.contextmanager
def owned(parent, name, flags=os.O_RDONLY | os.O_DIRECTORY):
    fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o7022:
            raise PermissionError()
        if not flags & os.O_DIRECTORY and not (
                stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
            raise PermissionError()
        yield fd
    finally:
        os.close(fd)


def read(fd):
    size = os.fstat(fd).st_size
    if not 0 < size <= 1024 * 1024:
        raise ValueError()
    data = os.pread(fd, size, 0)
    if len(data) != size or b'\0' in data:
        raise ValueError()
    return data.decode()


def identity(directory):
    with owned(directory, 'bot.json', os.O_RDONLY) as meta:
        bot = json.loads(read(meta))
        return bot['id'], bot['name'], bot['agent']


def enroll(bots, folder, expected, state):
    key = expected[0]
    with owned(bots, folder) as directory, owned(
            directory, 'SOUL.md', os.O_RDWR | os.O_APPEND) as soul:
        fcntl.flock(soul, fcntl.LOCK_EX | fcntl.LOCK_NB)
        text = read(soul)
        if not text.strip() or identity(directory) != expected:
            raise ValueError()
        for parent, name, fd in [(bots, folder, directory), (directory, 'SOUL.md', soul)]:
            if not os.path.samestat(os.stat(name, dir_fd=parent, follow_symlinks=False),
                                    os.fstat(fd)):
                raise ValueError()
        if TITLE not in text:
            newline = '\r\n' if '\r\n' in text else '\n'
            extra = ('\n\n' + RULE + '\n').replace('\n', newline).encode()
            if read(soul) != text or os.fstat(soul).st_nlink != 1:
                raise ValueError()
            if os.write(soul, extra) != len(extra):
                raise OSError()
            os.fsync(soul)
        with owned(state, key, os.O_CREAT | os.O_EXCL | os.O_WRONLY):
            pass


def reconcile(home, get_roster):
    if home.resolve(strict=True) != home:
        raise PermissionError()
    with owned(None, home) as base, owned(base, '.orca') as orca, owned(orca, 'bots') as bots:
        ledger = '.orca-bot-review'
        try:
            os.mkdir(ledger, 0o700, dir_fd=base)
        except FileExistsError:
            pass
        with owned(base, ledger) as state:
            fcntl.flock(state, fcntl.LOCK_EX | fcntl.LOCK_NB)
            done = set(os.listdir(state))
            pending = {}
            for folder in os.listdir(bots):
                try:
                    with owned(bots, folder) as directory:
                        entry = identity(directory)
                    key = entry[0]
                    if re.fullmatch('[a-zA-Z0-9_-]{8,64}', key) and key not in done:
                        pending.setdefault(key, []).append((folder, entry))
                except (OSError, TypeError, KeyError, ValueError):
                    continue
            # Never append during the initial inventory, even on upgrades.
            marker = '.baseline-v1'
            if marker not in done:
                for key in pending:
                    with owned(state, key, os.O_CREAT | os.O_EXCL | os.O_WRONLY):
                        pass
                with owned(state, marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY):
                    pass
                return True
            if not pending:
                return True
            ok = True
            for bot in get_roster():
                if 'server' in bot or bot['id'] not in pending:
                    continue
                matches = pending[bot['id']]
                expected = (bot['id'], bot['name'], bot['agent'])
                if len(matches) != 1 or matches[0][1] != expected:
                    ok = False
                    continue
                try:
                    enroll(bots, matches[0][0], expected, state)
                except (OSError, TypeError, ValueError, KeyError):
                    ok = False
            return ok


if __name__ == '__main__':
    home = Path.home()
    installed = {home / 'Library/Application Support' / app / 'plugins' / key
                 for app in ('orca', 'Orca') for key in SUPPORTED}
    script = Path(__file__)
    if (script.resolve() != script or script.parent.parent not in installed or
            not re.fullmatch('[a-f0-9]{64}', script.parent.name)):
        sys.exit(1)
    sys.exit(0 if reconcile(home, roster) else 1)
