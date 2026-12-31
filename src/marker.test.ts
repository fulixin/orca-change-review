import { test, assert } from 'orca/testing'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { markers, markerName, validToken } from './marker'

function fixture(run: (home: string, bot: string, file: string) => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'marker-')))
  const bot = join(home, '.orca/bots/demo')
  try {
    mkdirSync(bot, { recursive: true })
    mkdirSync(join(home, '.orca-change-review'))
    run(home, bot, join(bot, markerName))
  } finally { rmSync(home, { recursive: true, force: true }) }
}
test('reuse one private random marker, recover missing marker and clean after restart', () => {
  fixture((home, bot, file) => {
    const first = markers(home).prepare(bot)
    assert.equal(validToken.test(first), true)
    assert.equal(readFileSync(file, 'utf8'), first)
    assert.equal(markers(home).prepare(bot), first)
    rmSync(file)
    assert.equal(markers(home).prepare(bot), first)
    markers(home).cleanup()
    assert.equal(existsSync(file), false)
    markers(home).cleanup()
    assert.equal(markers(home).prepare(bot) === first, false)
  })
})
test('never overwrite or remove a foreign, changed or linked marker', () => {
  fixture((home, bot, file) => {
    const slots = markers(home)
    writeFileSync(file, 'b'.repeat(48), { mode: 0o600 })
    let refused = false
    try { slots.prepare(bot) } catch { refused = true }
    assert.equal(refused, true)
    rmSync(file)
    slots.prepare(bot)
    writeFileSync(file, 'c'.repeat(48))
    slots.cleanup()
    assert.equal(readFileSync(file, 'utf8'), 'c'.repeat(48))
    rmSync(file)
    const target = join(home, 'other')
    writeFileSync(target, 'user')
    symlinkSync(target, file)
    slots.cleanup()
    assert.equal(readFileSync(file, 'utf8'), 'user')
  })
})
