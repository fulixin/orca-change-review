import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const markerName = '.变更审阅.orcareview'
export const validToken = /^[a-f0-9]{48}$/

function directory(path: string) {
  const info = lstatSync(path)
  if (!info.isDirectory() || realpathSync(path) !== path ||
      info.uid !== process.getuid?.() || info.mode & 0o022)
    throw Error('目录不安全')
}

function read(path: string) {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
        info.mode & 0o077 || info.size !== 48) throw Error('占位文件异常')
    const value = readFileSync(fd, 'utf8')
    if (!validToken.test(value)) throw Error('占位内容异常')
    return value
  } finally { closeSync(fd) }
}

// Record ownership before creating the tab file. Never adopt a coincidental name.
export function markers(home: string) {
  const bots = join(home, '.orca/bots')
  const queue = join(home, '.orca-change-review')
  const ledger = join(queue, '.review-markers')
  function paths(folder: string) {
    if (dirname(folder) !== bots || folder !== join(bots, basename(folder)))
      throw Error('仅支持当前本机 Bot')
    directory(bots)
    directory(folder)
    return [join(ledger, basename(folder)), join(folder, markerName)]
  }
  function prepare(folder: string) {
    const [record, file] = paths(folder)
    directory(queue)
    mkdirSync(ledger, { recursive: true, mode: 0o700 })
    directory(ledger)
    let value = read(record)
    const existing = read(file)
    if (existing && value !== existing) throw Error('占位文件被修改，已保留')
    if (!value) {
      value = randomBytes(24).toString('hex')
      writeFileSync(record, value, { flag: 'wx', mode: 0o600 })
    }
    if (!existing) writeFileSync(file, value, { flag: 'wx', mode: 0o600 })
    return value
  }
  function cleanup() {
    let entries: string[]
    try {
      directory(queue)
      directory(ledger)
      entries = readdirSync(ledger)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('审阅标记目录异常')
      return
    }
    for (const name of entries) {
      try {
        const [record, file] = paths(join(bots, name))
        const value = read(record)
        const actual = read(file)
        if (!value || (actual && actual !== value)) throw Error('标记不匹配')
        if (actual) unlinkSync(file)
        unlinkSync(record)
      } catch { console.warn('审阅占位清理失败，保留异常文件') }
    }
  }
  return { prepare, cleanup }
}
