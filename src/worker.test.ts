import { assert, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync, existsSync, mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as main from './worker'
import { markerName, markers } from './marker'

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
    const workspaceId = 'folder:demo'
    const bot = join(home, '.orca/bots/demo')
    mkdirSync(bot, { recursive: true })
    const marker = join(bot, markerName)
    markers(home).prepare(bot) // orphan from an interrupted run
    let token = ''
    const commands: string[][] = []
    const worker = await mountWorker({
      default(orca) {
        main.bind(orca, home, () => {}, async args => {
          commands.push(args)
          return args[0] === 'file' ? { opened: true, worktree: workspaceId } : {
            worktrees: [{ worktreeId: workspaceId, botHome: true, hostId: 'local',
              workspaceKind: 'folder-workspace', path: bot }],
          }
        })
      },
      deactivate: main.deactivate,
    })
    assert.equal(existsSync(marker), false)
    const context = { workspaceId, displayName: 'demo', branch: '', terminals: [] }
    worker.host.respond('workspace.readContext', context)
    await worker.emit('workspace.changed', { context })
    async function open(id: string, file: number) {
      const opened = await worker.request('review', { op: 'open', workspaceId, file, id, rev: 0 })
      assert.equal(opened, '{}')
      assert.equal(JSON.stringify(commands.at(-1)), JSON.stringify(
        ['file','open','--path',markerName,'--worktree',workspaceId,'--focus']))
      token = readFileSync(marker, 'utf8')
      const data = JSON.parse(String(await worker.request('review', { op: 'page', workspaceId, token })))
      assert.equal(data.file, file)
      return { workspaceId, token, session: String(data.session), file }
    }
    const stale = await open(id, 0)
    const selected = await open(id, 1)
    const refused = await worker.request('review', { ...stale, op: 'accept', id, rev: 0 })
    assert.equal(!!JSON.parse(String(refused)).error, true)
    const detail = JSON.parse(
      String(await worker.request('review', { op: 'summary', id })),
    )
    assert.equal(detail.files[0].add, 1)
    assert.equal('after' in detail.files[0], false)
    assert.equal(readFileSync(body, 'utf8'), '示例甲')
    const rejected = JSON.parse(String(await worker.request('review', {
      op: 'reject', id, rev: 0, ...selected,
    })))
    assert.equal(rejected.pending, 2)
    const accept = async () => JSON.parse(
      String(await worker.request('review', { op: 'accept', id, rev: rejected.rev })),
    )
    const results = await Promise.all([accept(), accept()])
    assert.equal(results.filter(r => r.accepted === 2 && r.rejected === 1 && r.pending === 0).length, 1)
    assert.equal(results.filter(r => r.error === '任务已更新，请刷新').length, 1)
    const final = JSON.parse(String(await worker.request('review', { op: 'summary', id })))
    assert.equal(final.rev, 2)
    assert.equal(final.files[0].accepted, 1)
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
    const partial = await decide('accept', next.id, 0, { ...await open(next.id, 0), block: 0 })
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
    await worker.emit('workspace.changed', { context: null })
    const closed = await worker.request('review', { op: 'page', workspaceId, token })
    assert.equal(!!JSON.parse(String(closed)).error, true)
    assert.equal(existsSync(marker), true)
    await worker.deactivate()
    assert.equal(existsSync(marker), false)
  } finally {
    if (old === undefined) delete process.env.HOME
    else process.env.HOME = old
    rmSync(home, { recursive: true, force: true })
  }
})
