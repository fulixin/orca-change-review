import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import review


class Review(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.root = self.home / 'demo'
        self.root.mkdir()
        self.body = self.root / 'body.html'
        self.page = self.root / 'page.html'
        self.body.write_text('示例甲\n原文\n页尾\n')
        self.page.write_text('<p>示例甲</p>\n')
        self.cli('begin', '--root', str(self.root), '--task', '示例甲改示例乙',
                 '--source', '测试 Bot', 'body.html', 'page.html')
        self.key = self.result['id']
        self.work = Path(self.result['work'])
        (self.work / 'body.html').write_text('示例乙\n原文\n新页尾\n')
        (self.work / 'page.html').write_text('<p>示例乙</p>\n')

    def cli(self, *args, req=None):
        run = subprocess.run([sys.executable, '-I', review.__file__, *args],
                             env=dict(os.environ, HOME=str(self.home)), text=True,
                             input=json.dumps(req), capture_output=True)
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout)
        self.result = json.loads(run.stdout)
        return self.result

    def panel(self, op, rev=0, **kw):
        return self.cli('_panel', req=dict(op=op, id=self.key, rev=rev, **kw))

    def test_restart_selective(self):
        self.cli('submit', self.key)
        (self.work / 'body.html').write_text('提交后篡改')
        self.assertIn('示例甲', self.body.read_text())
        self.assertEqual(self.panel('list')['items'][0]['pending'], 3)
        self.assertEqual(self.panel('accept', file=0, block=0)['accepted'], 1)
        self.assertEqual(self.body.read_text(), '示例乙\n原文\n页尾\n')
        self.assertIn('error', self.panel('accept'))
        self.assertEqual(self.panel('reject', 1, file=0)['rejected'], 1)
        self.assertEqual(self.panel('accept', 2, file=1)['pending'], 0)
        self.assertIn('示例乙', self.page.read_text())
        self.assertIn('error', self.panel('accept', 3))
        self.assertEqual(len(self.panel('get')['events']), 3)

    def test_reject(self):
        self.cli('submit', self.key)
        stamp = self.body.stat().st_mtime_ns
        self.assertEqual(self.panel('reject')['rejected'], 3)
        self.assertEqual(stamp, self.body.stat().st_mtime_ns)

    def test_batch_and_rollback(self):
        self.cli('submit', self.key)
        self.assertEqual(self.panel('accept')['accepted'], 3)
        key = self.panel('rollback', 1)['id']
        self.assertIn('示例乙', self.body.read_text())
        self.page.write_text('用户修改')
        self.assertIn('error', self.panel('rollback', 1))
        self.key = key
        self.assertIn('error', self.panel('accept'))
        self.assertIn('示例乙', self.body.read_text())
        self.page.write_text('<p>示例乙</p>\n')
        self.assertEqual(self.panel('accept')['pending'], 0)
        self.assertIn('示例甲', self.body.read_text())
        self.assertIn('示例甲', self.page.read_text())

    def test_conflict(self):
        self.cli('submit', self.key)
        self.page.write_text('外部改动')
        self.assertIn('error', self.panel('accept'))
        self.assertIn('示例甲', self.body.read_text())
        self.assertEqual(self.page.read_text(), '外部改动')

    def test_recovery(self):
        self.cli('submit', self.key)
        original = review.replace

        def fail_second(root, name, old, new):
            if name == 'page.html':
                raise OSError()
            original(root, name, old, new)

        with patch.object(review, 'HOME', self.home/'.orca-change-review'), patch.object(review, 'replace', fail_second):
            with self.assertRaises(OSError):
                review.panel(dict(id=self.key, op='accept', rev=0))
        self.assertIn('示例甲', self.body.read_text())
        self.assertEqual(self.panel('list')['items'][0]['pending'], 3)

    def test_interrupted_recovery(self):
        self.cli('submit', self.key)
        with patch.object(review, 'HOME', self.home/'.orca-change-review'):
            t = review.load(self.key)
            t['journal'] = [[f['name'], f['before'], f['after']] for f in t['files']]
            review.save(t)
            review.replace(t['root'], *t['journal'][0])
        self.assertIn('示例乙', self.body.read_text())
        self.assertTrue(self.panel('list')['items'][0]['interrupted'])
        self.assertIn('error', self.panel('accept'))
        self.assertFalse(self.panel('recover')['interrupted'])
        self.assertIn('示例甲', self.body.read_text())

    def test_dirty_tracked_and_untracked(self):
        def git(*args):
            return subprocess.check_output(['/usr/bin/git', *args], cwd=self.root)
        git('init', '-q')
        git('add', 'page.html')
        self.page.write_text('未暂存')
        self.cli('begin', '--root', str(self.root), '--task', '生成', '--source', 'Bot',
                 'body.html', 'page.html')
        work = Path(self.result['work'])
        self.assertEqual((work/'page.html').read_text(), '未暂存')
        self.assertIn('示例甲', (work/'body.html').read_text())
        self.assertIn('示例甲', git('show', ':page.html').decode())

    def test_links(self):
        for name in ('../escape', '/abs', '.env', 'dir/.git/config'):
            with self.assertRaises(ValueError):
                review.snapshot(str(self.root), name)
        (self.root/'link').symlink_to(self.root)
        with self.assertRaises(OSError):
            review.snapshot(str(self.root), 'link/body.html')
        self.cli('submit', self.key)
        self.page.unlink()
        self.page.symlink_to(self.body)
        self.assertIn('error', self.panel('accept'))
        self.assertIn('示例甲', self.body.read_text())

    def test_rename_empty_and_binary(self):
        (self.root/'empty').touch()
        self.cli('begin', '--root', str(self.root), '--task', '重命名', '--source', 'Bot',
                 'empty', 'renamed')
        self.key = self.result['id']
        work = Path(self.result['work'])
        (work/'empty').rename(work/'renamed')
        self.assertEqual(self.cli('submit', self.key)['pending'], 2)
        self.assertEqual(self.panel('accept')['accepted'], 2)
        self.assertFalse((self.root/'empty').exists())
        self.assertEqual((self.root/'renamed').read_bytes(), b'')
        for binary in (bytes([0]), bytes([255])):
            self.body.write_bytes(binary)
            with self.assertRaises(ValueError):
                review.snapshot(str(self.root), 'body.html')

    def test_new_delete(self):
        self.cli('begin', '--root', str(self.root), '--task', '生成', '--source', 'Bot',
                 'body.html', 'new.html')
        self.key = self.result['id']
        work = Path(self.result['work'])
        (work/'body.html').unlink()
        (work/'new.html').write_text('新页面')
        self.cli('submit', self.key)
        self.assertEqual(self.panel('accept')['pending'], 0)
        self.assertFalse(self.body.exists())
        self.assertEqual((self.root/'new.html').read_text(), '新页面')
        self.key = self.panel('rollback', 1)['id']
        self.assertEqual(self.panel('accept')['pending'], 0)
        self.assertFalse((self.root/'new.html').exists())
        self.assertIn('示例甲', self.body.read_text())


if __name__ == '__main__':
    unittest.main()
