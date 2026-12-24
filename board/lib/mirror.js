// Board -> GitHub project: a task linked to an issue sets that issue's project item to its column.
// One way only: what changes on GitHub stays there, and tasks with no issue stay on the board.
// A task mirrors when the folders above it give both a project and the column map:
//   the `tasks` section of each .space/config.json, nearest first, key by key:
//   `sync: { field, stages: { <board stage>: <status> } }` and `project: { owner, number, scope }`,
//   else the first .space/config.json above it that names a project
//   ({ owner, projectNumber, projectScope }, a devspace's).
import fs from 'node:fs'
import path from 'node:path'
import { webOf } from './git.js'
import { stageOfItem } from './model.js'
import { listTasks, loadTask, saveTask, writing } from './store.js'

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// What a folder mirrors to: { project, field, stages }, or null.
export function mirrorOf(dir) {
  const files = []
  let devspace = null
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const config = readJson(path.join(at, '.space', 'config.json'))
    if (config?.tasks) files.push(config.tasks)
    if (config?.projectNumber) devspace ??= config
    if (path.dirname(at) === at) break
  }
  const settings = Object.assign({}, ...files.reverse())
  const project = settings.project ?? (devspace?.projectNumber
    ? { owner: devspace.owner, number: devspace.projectNumber, scope: devspace.projectScope }
    : null)
  if (!project || !settings.sync?.stages) return null
  return { project, field: settings.sync.field ?? 'Status', stages: settings.sync.stages }
}

// The issue's id and item in the project, and the project's field: null when gh can't tell.
function readItem(gh, { owner, name, number }, { project, field }) {
  const who = project.scope === 'org' ? 'organization' : 'user'
  const query = `query($owner: String!, $name: String!, $number: Int!, $powner: String!, $pnumber: Int!, $field: String!) {
    repository(owner: $owner, name: $name) { issue(number: $number) { id projectItems(first: 20) { nodes { id project { id }
      fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } } } } } }
    ${who}(login: $powner) { projectV2(number: $pnumber) { id field(name: $field) { ... on ProjectV2SingleSelectField { id options { id name } } } } } }`
  const data = gh(['api', 'graphql', '-f', 'query=' + query, '-f', 'owner=' + owner, '-f', 'name=' + name, '-F', 'number=' + number,
    '-f', 'powner=' + project.owner, '-F', 'pnumber=' + project.number, '-f', 'field=' + field])?.data
  const board = data?.[who]?.projectV2
  const issue = data?.repository?.issue
  if (!board?.field || !issue) return null
  return { board, issue, item: issue.projectItems.nodes.find((n) => n.project.id === board.id) ?? null }
}

// Set the item to `status`, adding the issue to the project first when it is not there. true when done.
function push(gh, { board, issue, item }, status) {
  if (item?.fieldValueByName?.name === status) return true
  const option = board.field.options.find((o) => o.name === status)
  if (!option) return false
  const set = (itemId) => `set: updateProjectV2ItemFieldValue(input: {projectId: "${board.id}", itemId: ${itemId}, fieldId: "${board.field.id}", value: {singleSelectOptionId: "${option.id}"}}) { clientMutationId }`
  const mutation = item
    ? `mutation { ${set(`"${item.id}"`)} }`
    : `mutation { add: addProjectV2ItemById(input: {projectId: "${board.id}", contentId: "${issue.id}"}) { item { id } } }`
  const done = gh(['api', 'graphql', '-f', 'query=' + mutation])?.data
  if (!done || item) return Boolean(done)
  const added = done.add?.item?.id
  return Boolean(added && gh(['api', 'graphql', '-f', 'query=' + `mutation { ${set(`"${added}"`)} }`])?.data)
}

// Send every task of an issue whose column changed since it was last mirrored. A task that mirrors
// nowhere counts as mirrored, so it is not looked at again until it moves.
export function mirrorTasks(db, gh) {
  const places = new Map()
  for (const task of listTasks(db)) {
    const stage = stageOfItem(task)
    if (!task.issue || task.mirrored === stage) continue
    const dir = task.origin?.home ?? task.repo ?? task.origin?.cwd
    if (!places.has(dir)) places.set(dir, dir ? mirrorOf(dir) : null)
    const place = places.get(dir)
    const web = task.web ?? (dir && webOf(task.repo ?? dir))
    const repo = /github\.com\/([^/]+)\/([^/]+)$/i.exec(web ?? '')
    const status = place?.stages[stage]
    if (place && repo && status) {
      const found = readItem(gh, { owner: repo[1], name: repo[2], number: task.issue.number }, place)
      if (!found || !push(gh, found, status)) continue
    }
    writing(db, () => {
      const fresh = loadTask(db, task.id)
      if (!fresh || stageOfItem(fresh) !== stage) return
      fresh.mirrored = stage
      saveTask(db, fresh, 'mirror')
    })
  }
}
