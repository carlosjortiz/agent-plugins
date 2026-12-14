// Board <-> GitHub Project: a task linked to an issue and that issue's project item keep one column.
// A place syncs when its .wade/tasks.json (the workspace root's, then its folder's, key by key) has
// both `project` ({ owner, number, scope }) and `sync` ({ field, stages: { <board stage>: <status> } }).
// Places are the herdr workspace roots and the folders right under them. Each sync reads the whole
// project first, so a change made on the board is pushed against fresh GitHub data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { webOf } from './git.js'
import { setStage, stageOfItem } from './model.js'
import { listTasks, loadTask, nextId, saveTask, writing } from './store.js'

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function workspaceRoots() {
  if (process.env.AGENT_BOARD_ROOTS) return JSON.parse(process.env.AGENT_BOARD_ROOTS)
  const shared = readJson(path.join(os.homedir(), '.config', 'herdr-app', 'shared.json'))
  return (shared?.workspaces ?? []).flatMap((w) => w.roots ?? [])
}

const subfolders = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name))
  } catch {
    return []
  }
}

// The places that sync: [{ folder, project, sync, checkouts: Map('owner/name' lowercased -> path) }].
export function syncPlaces() {
  const places = []
  for (const root of workspaceRoots()) {
    const rootSettings = readJson(path.join(root, '.wade', 'tasks.json')) ?? {}
    for (const folder of [root, ...subfolders(root)]) {
      const own = folder === root ? {} : readJson(path.join(folder, '.wade', 'tasks.json'))
      if (!own) continue
      const settings = { ...rootSettings, ...own }
      if (!settings.project || !settings.sync?.stages) continue
      const checkouts = new Map()
      for (const dir of [folder, ...subfolders(path.join(folder, 'repos'))]) {
        const web = fs.existsSync(path.join(dir, '.git')) && webOf(dir)
        if (web) checkouts.set(web.slice('https://github.com/'.length).toLowerCase(), dir)
      }
      places.push({ folder, project: settings.project, sync: settings.sync, checkouts })
    }
  }
  return places
}

// What one sync does for a task and its item's status: { stage } the board takes GitHub's, { push } GitHub
// takes the board's, with `seen`, the status both hold afterwards. The side that changed since the
// last sync (`syncStatus`) wins; when both did, the later change. null when nothing changes, or when
// GitHub's status has no column on the board.
export function decide(task, { status, at }, stages) {
  const github = status ?? null
  const mine = stages[stageOfItem(task)] ?? null
  const last = task.syncStatus ?? null
  const stageOf = Object.fromEntries(Object.entries(stages).map(([stage, name]) => [name, stage]))
  if (github !== null && !stageOf[github]) return null
  if (github === mine) return last === github ? null : { seen: github }
  const githubMoved = github !== last
  const boardMoved = mine !== last
  if (githubMoved && (!boardMoved || at > (task.stageAt ?? 0))) return github === null ? { push: mine, seen: mine } : { stage: stageOf[github], seen: github }
  return mine === null ? null : { push: mine, seen: mine }
}

const ITEMS = `items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id
  fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } }
  content { __typename ... on Issue { number title state url repository { nameWithOwner } } } } }`

// The project's status field and its issue items: { id, field: { id, options }, items: [...] }, or null.
function readProject(gh, { owner, number, scope }, field) {
  const who = scope === 'org' ? 'organization' : 'user'
  const query = `query($owner: String!, $number: Int!, $field: String!, $after: String) { ${who}(login: $owner) { projectV2(number: $number) { id
    field(name: $field) { ... on ProjectV2SingleSelectField { id options { id name } } } ${ITEMS} } } }`
  const items = []
  let project = null
  for (let after = null; ;) {
    const args = ['api', 'graphql', '-f', 'query=' + query, '-f', 'owner=' + owner, '-F', 'number=' + number, '-f', 'field=' + field]
    if (after) args.push('-f', 'after=' + after)
    project = gh(args)?.data?.[who]?.projectV2
    if (!project?.field) return null
    items.push(...project.items.nodes.filter((n) => n.content?.__typename === 'Issue'))
    if (!project.items.pageInfo.hasNextPage) break
    after = project.items.pageInfo.endCursor
  }
  return { id: project.id, field: project.field, items }
}

// Bring the tasks of every synced project and the project's items to one column each.
export function syncProjects(db, gh, now = Date.now()) {
  for (const place of syncPlaces()) {
    const fieldName = place.sync.field ?? 'Status'
    const project = readProject(gh, place.project, fieldName)
    if (!project) continue
    const stages = place.sync.stages
    const stageOf = Object.fromEntries(Object.entries(stages).map(([stage, name]) => [name, stage]))
    const webs = new Map()
    const webOfTask = (it) => {
      const dir = it.repo ?? it.origin?.home ?? it.origin?.cwd
      if (it.web) return it.web.toLowerCase()
      if (!webs.has(dir)) webs.set(dir, (dir && webOf(dir))?.toLowerCase() ?? null)
      return webs.get(dir)
    }
    const tasks = listTasks(db)
    for (const item of project.items) {
      const issue = item.content
      const web = 'https://github.com/' + issue.repository.nameWithOwner
      const status = { status: item.fieldValueByName?.name ?? null, at: Date.parse(item.fieldValueByName?.updatedAt ?? 0) || 0 }
      const task = tasks.find((it) => it.issue?.number === issue.number && webOfTask(it) === web.toLowerCase())
      if (!task) {
        const stage = status.status === null ? 'backlog' : stageOf[status.status]
        if (issue.state !== 'OPEN' || !stage || stage === 'done') continue
        const repo = place.checkouts.get(issue.repository.nameWithOwner.toLowerCase())
        const home = repo ?? place.folder
        writing(db, () => saveTask(db, {
          id: nextId(db), title: issue.title, detail: 'Issue #' + issue.number + ': ' + issue.url, createdAt: now,
          origin: { cwd: home, home, name: 'GitHub' }, stage, stageAt: now, issue: { number: issue.number },
          web, ...(repo ? { repo } : {}), syncStatus: status.status,
        }, 'sync'))
        continue
      }
      const step = decide(task, status, stages)
      if (!step) continue
      if (step.push) {
        const option = project.field.options.find((o) => o.name === step.push)
        if (!option) continue
        const mutation = `mutation { updateProjectV2ItemFieldValue(input: {projectId: "${project.id}", itemId: "${item.id}", fieldId: "${project.field.id}", value: {singleSelectOptionId: "${option.id}"}}) { clientMutationId } }`
        if (!gh(['api', 'graphql', '-f', 'query=' + mutation])?.data) continue
      }
      writing(db, () => {
        const fresh = loadTask(db, task.id)
        if (!fresh || stageOfItem(fresh) !== stageOfItem(task)) return
        if (step.stage) setStage(fresh, step.stage, now)
        fresh.syncStatus = step.seen
        saveTask(db, fresh, 'sync')
      })
    }
  }
}
