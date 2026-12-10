// Inside Herdr (TERM_PROGRAM=herdr), a clicked file opens in Herdr's file preview, the
// my-file-preview mod, at the line its path names, in the tab already showing it when there is
// one. Returns false outside Herdr or when Herdr does not answer, and the click goes on to the
// file manager as before.
import type { EngineInterface } from 'claude-code'

// The file -> the pane Herdr made for it. `herdr-app do` drops one level of backslash escapes
// before it parses its JSON, so paths travel with forward slashes.
const panes = new Map<string, string>()

export async function previewInHerdr ($: EngineInterface, path: string, line: number | undefined): Promise<boolean> {
  if ((await $.env.get('TERM_PROGRAM')) !== 'herdr') return false
  const herdr = (...args: string[]) => $.process.run(['herdr-app', 'do', ...args]).catch(() => null)
  const file = path.replaceAll('\\', '/')
  const known = panes.get(file)
  if (known && (await herdr('pane.focus', '--pane', known))?.exitCode === 0) {
    if (line !== undefined) await goTo($, file, line)
    return true
  }
  const name = file.slice(file.lastIndexOf('/') + 1)
  const made = await herdr('tab.new', JSON.stringify({ name, mod: 'my-file-preview', props: { file, on: null, line } }))
  if (made?.exitCode !== 0) return false
  try {
    const { pane } = JSON.parse(made.stdout) as { pane?: string }
    if (pane) panes.set(file, pane)
  } catch {}
  return true
}

// An open preview takes a line from data/my-file-preview/goto.json in Herdr's home, which it watches.
async function goTo ($: EngineInterface, file: string, line: number) {
  const home = (await $.env.get('HERDR_APP_HOME')) ?? `${(await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))}/.config/herdr-app`
  await $.fs.write(`${home}/data/my-file-preview/goto.json`, JSON.stringify({ file, line, at: Date.now() })).catch(() => undefined)
}
