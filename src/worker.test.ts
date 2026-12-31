import { assert, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as main from './worker'

test('concurrent batch accepts apply all pending files once and preserve rejections', async () => {
  const old = process.env.HOME
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'review-')))
  const script = fileURLToPath(new URL('../review.py', import.meta.url))
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync('/usr/bin/python3', ['-I', script, ...args], {
        encoding: 'utf8',
      }),
    )
  try {
    process.env.HOME = home
    const body = join(home, 'body.html')
    writeFileSync(body, '示例甲')
    const skipped = join(home, 'skip.txt')
    writeFileSync(skipped, 'original')
    const { id, work } = cli(
      'begin',
      '--root',
      home,
      '--source',
      'Bot',
      '--task',
      '校名',
      'body.html', 'skip.txt', 'new.txt',
    )
    writeFileSync(join(work, 'body.html'), '示例乙')
    writeFileSync(join(work, 'skip.txt'), 'skip')
    writeFileSync(join(work, 'new.txt'), 'new')
    cli('submit', id)
    const worker = await mountWorker(main)
    const status = await worker.request('enrollment', 'status') as { enabled: boolean }
    assert.equal(status.enabled, false)
    const unsupported = await worker.request('enrollment', 'enable') as { state: string }
    assert.equal(unsupported.state, '未启动')
    await worker.request('enrollment', 'disable')
    const detail = JSON.parse(
      String(await worker.request('review', { op: 'get', id })),
    )
    assert.equal(detail.files[0].after[0], '示例乙')
    assert.equal(readFileSync(body, 'utf8'), '示例甲')
    const rejected = JSON.parse(String(await worker.request('review', {
      op: 'reject', id, rev: 0, file: 1,
    })))
    assert.equal(rejected.pending, 2)
    const accept = async () => JSON.parse(
      String(await worker.request('review', { op: 'accept', id, rev: rejected.rev })),
    )
    const results = await Promise.all([accept(), accept()])
    assert.equal(results.filter(r => r.accepted === 2 && r.rejected === 1 && r.pending === 0).length, 1)
    assert.equal(results.filter(r => r.error === '任务已更新，请刷新').length, 1)
    const final = JSON.parse(String(await worker.request('review', { op: 'get', id })))
    assert.equal(final.rev, 2)
    assert.equal(final.events.length, 2)
    assert.equal(final.files[0].states[0], '接受')
    assert.equal(readFileSync(body, 'utf8'), '示例乙')
    assert.equal(readFileSync(skipped, 'utf8'), 'original')
    assert.equal(readFileSync(join(home, 'new.txt'), 'utf8'), 'new')
    // Two separate hunks. Accept only the first, then reject the rest.
    const original = 'one\nkeep\ntwo\n'
    writeFileSync(body, original)
    const next = cli('begin', '--root', home, '--source', 'test', '--task', 'hunks', 'body.html')
    writeFileSync(join(next.work, 'body.html'), 'ONE\nkeep\nTWO\n')
    cli('submit', next.id)
    const decide = async (op: string, id: string, rev: number, scope = {}) =>
      JSON.parse(String(await worker.request('review', { op, id, rev, ...scope })))
    const partial = await decide('accept', next.id, 0, { file: 0, block: 0 })
    assert.equal(partial.accepted, 1)
    assert.equal(partial.pending, 1)
    assert.equal(readFileSync(body, 'utf8'), 'ONE\nkeep\ntwo\n')
    const rest = await decide('reject', next.id, partial.rev)
    assert.equal(rest.accepted, 1)
    assert.equal(rest.rejected, 1)
    assert.equal(rest.pending, 0)
    assert.equal(readFileSync(body, 'utf8'), 'ONE\nkeep\ntwo\n')
    const reverse = await decide('rollback', next.id, rest.rev)
    assert.equal(reverse.source, next.id)
    assert.equal(reverse.pending, 1)
    assert.equal(reverse.accepted, 0)
    assert.equal(readFileSync(body, 'utf8'), 'ONE\nkeep\ntwo\n')
    const restored = await decide('accept', reverse.id, reverse.rev)
    assert.equal(restored.accepted, 1)
    assert.equal(readFileSync(body, 'utf8'), original)
    await worker.deactivate()
  } finally {
    if (old === undefined) delete process.env.HOME
    else process.env.HOME = old
    rmSync(home, { recursive: true, force: true })
  }
})
