// Git numbers per task: a snapshot of a working copy's changes when the task starts, compared with
// the changes when it finishes. Reads only (no index refresh, no locks), so it never disturbs git.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const READ = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false']
const MAX_COUNT_BYTES = 1024 * 1024

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...READ, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
}

// Where `dir` belongs: inside a linked worktree, the same folder in the repository's main working
// copy, so work done in a worktree counts as the repository's. Anywhere else, `dir` itself.
export function homeOf(dir) {
  try {
    const [top, common] = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']).trim().split(/\r?\n/)
    const main = path.resolve(path.dirname(common))
    if (path.basename(common) !== '.git' || main === path.resolve(top)) return dir
    return path.join(main, path.relative(path.resolve(top), path.resolve(dir)))
  } catch {
    return dir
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
