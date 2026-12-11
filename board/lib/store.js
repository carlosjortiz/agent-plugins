// The file store: one JSON file per session board and one per pending item, under ~/.agent-board.
// Every write replaces a whole file atomically (write a temp file, then rename), so a reader never
// sees half a file. Each session writes only its own board file, so sessions never overwrite each other.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function rootDir() {
  return process.env.AGENT_BOARD_HOME || path.join(os.homedir(), '.agent-board')
}

export const boardFile = (root, sessionId) => path.join(root, 'boards', sessionId + '.json')
export const pendingFile = (root, id) => path.join(root, 'pending', id + '.json')
export const cacheFile = (root, name) => path.join(root, 'cache', name + '.json')

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// Windows refuses a rename while another process (a reader, the antivirus) still holds the target
// open. Try again for a moment, then give up without leaving the temp file behind.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value))
  for (let wait = 10; ; wait *= 2) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (error) {
      if (!BUSY.has(error.code) || wait > 640) {
        removeFile(tmp)
        throw error
      }
      pause(wait)
    }
  }
}

export function removeFile(file) {
  fs.rmSync(file, { force: true })
}

function listJson(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names.filter((n) => n.endsWith('.json')).map((n) => readJson(path.join(dir, n))).filter(Boolean)
}

export const listBoards = (root) => listJson(path.join(root, 'boards'))
export const listPending = (root) => listJson(path.join(root, 'pending'))

// Run `fn` while holding a lock on `file`, so two writers of the same board (a hook and a `board` call
// that run at the same time) apply their changes one after the other. A lock older than 5 s is stale.
export function withLock(file, fn) {
  const lock = file + '.lock'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const start = Date.now()
  for (;;) {
    try {
      fs.mkdirSync(lock)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { recursive: true, force: true })
      } catch {}
      if (Date.now() - start > 5000) throw new Error('board: the lock ' + lock + ' stayed taken for 5 s')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    return fn()
  } finally {
    fs.rmSync(lock, { recursive: true, force: true })
  }
}
