// Git numbers per task: a snapshot of a working copy's changes when the task starts, compared with
// the changes when it finishes. Reads only (no index refresh, no locks), so it never disturbs git.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const READ = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false']
const MAX_COUNT_BYTES = 1024 * 1024

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...READ, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, windowsHide: true })
}

// Where `dir` belongs: inside a linked worktree, the same folder in the repository's main working
// copy, so work done in a worktree counts as the repository's. Anywhere else, `dir` itself.
// Read from the files git keeps, not by running git: herdr asks this for every open session many
// times a minute, and each git process is slow to start on Windows. The nearest `.git` above `dir`
// decides: a folder is a main working copy; a file points to a linked worktree's folder inside the
// repository's `.git/worktrees` (its `commondir` leads back to that `.git`) or to a submodule's.
export function homeOf(dir) {
  const known = homes.get(dir)
  if (known !== undefined) return known
  const home = findHome(dir)
  homes.set(dir, home)
  return home
}

const homes = new Map()

function findHome(dir) {
  const start = path.resolve(dir)
  if (!fs.existsSync(start)) return dir
  for (let top = start; ; top = path.dirname(top)) {
    const dot = path.join(top, '.git')
    let stat = null
    try {
      stat = fs.statSync(dot)
    } catch {}
    if (stat?.isDirectory()) return dir
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dot))
      if (!pointer) return dir
      const admin = path.resolve(top, pointer[1])
      const back = readText(path.join(admin, 'commondir')).trim()
      const common = back ? path.resolve(admin, back) : admin
      const main = path.dirname(common)
      if (path.basename(common) !== '.git' || main === top) return dir
      return path.join(main, path.relative(top, start))
    }
    if (path.dirname(top) === top) return dir
  }
}

// The nearest folder at or above `dir` that holds a `.git`, read from the files like homeOf, or null.
// For a linked worktree pass its home, so the answer is the repository's main working copy.
export function repoOf(dir) {
  const start = path.resolve(dir)
  for (let top = start; ; top = path.dirname(top)) {
    if (fs.existsSync(path.join(top, '.git'))) return top
    if (path.dirname(top) === top) return null
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// The root of the working copy that holds `dir`, or null outside git.
export function workingCopy(dir) {
  try {
    return path.resolve(git(dir, ['rev-parse', '--show-toplevel']).trim())
  } catch {
    return null
  }
}

// Where a session works, for a task it takes: the repository's main checkout, the branch and its commit,
// and, in a linked worktree, the branch of the main checkout (the base it merges into). null outside git.
export function branchInfo(dir) {
  try {
    const top = path.resolve(git(dir, ['rev-parse', '--show-toplevel']).trim())
    const home = homeOf(top)
    const repo = path.resolve(home) === top ? top : repoOf(home) ?? top
    const name = (d) => {
      const b = git(d, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
      return b && b !== 'HEAD' ? b : null
    }
    const branch = name(top)
    const base = repo !== top ? name(repo) : null
    return { repo, branch, base: base && base !== branch ? base : null, head: git(top, ['rev-parse', 'HEAD']).trim() }
  } catch {
    return null
  }
}

// The GitHub page of the repository holding `dir` (https://github.com/owner/repo), from its origin
// remote in either spelling (https or git@). null outside git or for another host.
export function webOf(dir) {
  try {
    const url = git(dir, ['remote', 'get-url', 'origin']).trim()
    const m = /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url)
    return m ? 'https://github.com/' + m[1] + '/' + m[2] : null
  } catch {
    return null
  }
}

// Whether `branch` moved past `from` and its tip is now in `base`: merged without a pull request.
// null when git can't say (no such branch, no repository).
export function mergedInto(repo, branch, base, from) {
  let tip = ''
  try {
    tip = git(repo, ['rev-parse', '--verify', '--quiet', branch + '^{commit}']).trim()
  } catch {
    return null
  }
  if (!tip || tip === from) return false
  try {
    execFileSync('git', ['-C', repo, ...READ, 'merge-base', '--is-ancestor', tip, base], { stdio: 'ignore', windowsHide: true })
    return true
  } catch (error) {
    return error.status === 1 ? false : null
  }
}

function countLines(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_COUNT_BYTES) return 0
    const text = fs.readFileSync(file, 'utf8')
    return text ? text.split('\n').length - Number(text.endsWith('\n')) : 0
  } catch {
    return 0
  }
}

// The changed files of a working copy: [{ path, added, removed, isUntracked }].
export function diffFiles(root) {
  const files = []
  let numstat = ''
  try {
    numstat = git(root, ['diff', '--numstat', 'HEAD'])
  } catch {
    numstat = '' // a repo with no commit yet
  }
  for (const line of numstat.split('\n')) {
    const [added, removed, ...rest] = line.split('\t')
    if (!rest.length) continue
    files.push({ path: rest.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0, isUntracked: false })
  }
  let untracked = ''
  try {
    untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
  } catch {}
  for (const file of untracked.split('\0').filter(Boolean)) {
    files.push({ path: file, added: countLines(path.join(root, file)), removed: 0, isUntracked: true })
  }
  return files
}
