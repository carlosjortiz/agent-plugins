// session-place.js - tells a session what kind of place it started in.
//
// SessionStart hook. Reads the hook's JSON from stdin (`cwd`), looks the folder up in the kind
// records herdr keeps for its spaces, and adds one short note to the session's context: workspace,
// devspace or repo, and where the CodeGraph indexes are. Prints nothing when the folder has no kind.
//
// Sources: the folder's own .space/config.json (`kind`), which wins, then the "space.kinds" key of herdr's shared state (~/.config/herdr-app/shared.json), one
// record per space: { kind: "workspace"|"devspace"|"code"|"test"|"docs"|null, folder, at }, or
// { of: <space id>, folder, at } for a worktree (it takes its repo's kind). The user sets the kind
// when a space is created or edited in herdr; nothing here guesses it from a folder's name.
// The file is read directly, so herdr does not have to be running.
//
// Lookup: the record whose folder is the session's folder, else the nearest one above it. A git repo
// in the `repos/` folder of the matched devspace or workspace that has no space of its own is a code
// repo (that is where their repos live). Any other unrecorded git repo below a workspace or devspace
// gets no note: it may be a devspace nobody has opened yet, and this script does not guess.
//
// Run by hand: node session-place.js <folder>
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SHARED = path.join(os.homedir(), ".config", "herdr-app", "shared.json");
const norm = (p) => path.resolve(String(p || "")).replace(/[\\/]+$/, "").toLowerCase();
const isUnder = (dir, base) => dir === base || dir.startsWith(base + path.sep);
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

// The places above `cwd` that say what they are in their own .space/config.json. The file is the
// source for a workspace or a devspace, so it wins over herdr's record of the same folder, and it
// works on a machine herdr has never seen.
function declared(cwd) {
  const out = [];
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    try {
      const kind = JSON.parse(fs.readFileSync(path.join(at, ".space", "config.json"), "utf8")).kind;
      if (typeof kind === "string") out.push({ id: `file:${at}`, kind, worktree: false, repo: null, folder: at, key: norm(at), at: Infinity });
    } catch {}
    if (path.dirname(at) === at) break;
  }
  return out;
}

function records() {
  let kinds;
  try { kinds = JSON.parse(fs.readFileSync(SHARED, "utf8"))["space.kinds"]; } catch { return []; }
  if (!kinds || typeof kinds !== "object") return [];
  const out = [];
  for (const [id, r] of Object.entries(kinds)) {
    if (!r || typeof r !== "object" || !r.folder || r.machine) continue;
    let kind = r.kind ?? null;
    let worktree = false;
    if (r.of) { worktree = true; kind = kinds[r.of]?.kind ?? null; }
    const repo = worktree ? kinds[r.of]?.folder ?? null : null;
    out.push({ id, kind, worktree, repo, folder: r.folder, key: norm(r.folder), at: r.at ?? 0 });
  }
  return out;
}

// Deepest record at or above `dir`; the most recently written one when two share a folder.
function nearest(recs, dir) {
  let best = null;
  for (const r of recs) {
    if (!isUnder(dir, r.key)) continue;
    if (!best || r.key.length > best.key.length || (r.key.length === best.key.length && r.at > best.at)) best = r;
  }
  return best;
}

function gitTop(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
  } catch { return null; }
}

// The git repos a devspace or workspace holds in repos/, each with whether it has an index.
function codeRepos(folder) {
  const base = path.join(folder, "repos");
  let names;
  try { names = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return null; }
  const repos = names.filter((n) => exists(path.join(base, n, ".git")));
  if (!repos.length) return null;
  const indexed = repos.filter((n) => exists(path.join(base, n, ".codegraph")));
  const plain = repos.filter((n) => !indexed.includes(n));
  const parts = [`Its code repos are in ${base.replace(/\\/g, "/")}/. To query one with CodeGraph, pass that repo's path as projectPath.`];
  if (!plain.length) parts.push(`All ${repos.length} have a CodeGraph index: ${repos.join(", ")}.`);
  else if (indexed.length > 8) parts.push(`${indexed.length} of ${repos.length} have a CodeGraph index; the ones without (use grep there): ${plain.join(", ")}.`);
  else {
    if (indexed.length) parts.push(`With a CodeGraph index: ${indexed.join(", ")}.`);
    parts.push(`Without an index (use grep there): ${plain.join(", ")}.`);
  }
  return parts.join(" ");
}

function describe(cwd) {
  const dir = norm(cwd);
  const recs = [...records(), ...declared(cwd)];
  let hit = nearest(recs, dir);
  if (!hit) return null;
  let kind = hit.kind;
  let folder = hit.folder;
  let worktree = hit.worktree;
  let repo = hit.repo;
  // A git repo below the matched workspace or devspace that has no space of its own.
  if (kind === "workspace" || kind === "devspace") {
    const top = gitTop(cwd);
    if (top && norm(top).length > hit.key.length) {
      if (norm(path.dirname(top)) !== norm(path.join(hit.folder, "repos"))) return null;
      kind = "code"; folder = top; worktree = false; repo = null;
    } else if (kind === "workspace" && hit.key !== dir) return null; // a plain folder of a workspace
  }
  if (!kind) return null;
  const name = worktree && repo ? path.basename(repo) : path.basename(folder);
  const at = folder.replace(/\\/g, "/");
  if (kind === "workspace" || kind === "devspace") {
    const what = kind === "workspace"
      ? `a WORKSPACE (${name}): the root that groups devspaces and repos`
      : `a DEVSPACE (${name}): planning for one project (business and technical decisions, docs, research)`;
    const repos = codeRepos(folder);
    return `This session started in ${what}, at ${at}. It holds no code of its own and has no CodeGraph index: a CodeGraph query with this folder as projectPath answers "not indexed", which does not mean CodeGraph is unavailable. ${repos ?? ""}`.trim();
  }
  const label = { code: "CODE", test: "TEST", docs: "DOCS" }[kind] ?? kind.toUpperCase();
  const parent = nearest(recs.filter((r) => r.key !== norm(folder) && !r.worktree && (r.kind === "devspace" || r.kind === "workspace")), norm(folder));
  const inside = parent ? `, inside the ${parent.kind} ${path.basename(parent.folder)} (${parent.folder.replace(/\\/g, "/")})` : "";
  const index = exists(path.join(folder, ".codegraph")) ? "It has a CodeGraph index." : "It has no CodeGraph index: use grep.";
  return `This session started in a ${label} REPO (${name}${worktree ? `, worktree ${path.basename(folder)}` : ""}), at ${at}${inside}. ${index}`;
}

function main() {
  if (process.argv[2]) { console.log(describe(process.argv[2]) ?? "(no kind for this folder)"); return; }
  let input = "";
  try { input = fs.readFileSync(0, "utf8"); } catch {}
  let cwd = process.cwd();
  try { cwd = JSON.parse(input).cwd || cwd; } catch {}
  const text = describe(cwd);
  if (text) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } }));
}

try { main(); } catch { /* never block a session */ }
