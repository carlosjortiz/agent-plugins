// The board server: answers the herdr panels' reads from one process that keeps the store open, so a read
// costs milliseconds instead of a node start, and tells them when the board changes (/wait) so they need
// not poll. Writes stay with the CLI and the hooks; the server sees them through SQLite's data_version.
//   GET /health                     { board: true, pid, version }
//   GET /view?cwd=<dir>[&terminal=<id>]       what `board view` prints
//   GET /agents?cwd=<dir>[&cwd=<dir>...]      what `board agents` prints
//   GET /automations                what `board automations` prints
//   GET /wait?since=<version>       { version } once it differs from `since`, or after WAIT_MS
// It exits when its own code changes, so whoever restarts it runs the new code.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from './store.js'
import { claudeDir } from './sessions.js'

export const DEFAULT_PORT = 47913
const WAIT_MS = 20000
const POLL_MS = 250
const CODE_MS = 2000

const here = path.dirname(fileURLToPath(import.meta.url))
const codeFiles = () => [path.join(here, '..', 'board.mjs'), ...fs.readdirSync(here).filter((n) => n.endsWith('.js')).map((n) => path.join(here, n))]
const stamp = () => codeFiles().map((f) => f + ':' + fs.statSync(f).mtimeMs).join('|')

// `answer(route, params)` gives the JSON of /view and /agents; params is the URL's searchParams.
export function serve(root, answer, { port = DEFAULT_PORT, log = () => {} } = {}) {
  const db = openStore(root)
  const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version
  let version = 1
  let seen = dataVersion()
  const waiters = new Set()
  const changed = () => {
    version++
    for (const w of waiters) w(version)
  }

  const poll = setInterval(() => {
    const now = dataVersion()
    if (now !== seen) {
      seen = now
      changed()
    }
  }, POLL_MS)
  // Sessions starting and ending live in Claude's folder, not in the store.
  let sessions = null
  try {
    sessions = fs.watch(path.join(claudeDir(), 'sessions'), () => changed())
  } catch {} // no sessions folder yet: the next restart watches it

  const code = stamp()
  const reload = setInterval(() => {
    let now = null
    try {
      now = stamp()
    } catch {} // a file mid-write: look again next time
    if (now && now !== code) {
      log('code changed, exiting')
      close()
    }
  }, CODE_MS)

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const params = url.searchParams
    try {
      if (url.pathname === '/health') return send(res, 200, { board: true, pid: process.pid, version })
      if (url.pathname === '/wait') {
        if (Number(params.get('since')) !== version) return send(res, 200, { version })
        const done = (v) => {
          clearTimeout(timer)
          waiters.delete(done)
          send(res, 200, { version: v })
        }
        const timer = setTimeout(() => done(version), WAIT_MS)
        waiters.add(done)
        req.on('close', () => {
          clearTimeout(timer)
          waiters.delete(done)
        })
        return
      }
      if (url.pathname === '/automations') return send(res, 200, answer('automations', params))
      if (url.pathname === '/view' || url.pathname === '/agents') {
        if (!params.get('cwd')) return send(res, 400, { error: 'cwd is required' })
        return send(res, 200, answer(url.pathname.slice(1), params))
      }
      send(res, 404, { error: 'no route ' + url.pathname })
    } catch (error) {
      log('error on ' + req.url + ': ' + error.stack)
      send(res, 500, { error: error.message })
    }
  })

  function close() {
    clearInterval(poll)
    clearInterval(reload)
    sessions?.close()
    for (const w of waiters) w(version)
    server.close()
    server.closeAllConnections?.()
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      log('listening on 127.0.0.1:' + server.address().port)
      resolve({ port: server.address().port, close, closed: new Promise((done) => server.once('close', done)) })
    })
  })
}
