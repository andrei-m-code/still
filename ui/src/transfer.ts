// Export and import: every workspace with its sessions and windows, and the settings, in one file, with
// the latest part of the conversations that are open (carry.ts). No terminal output and no sign-in (the user's choice). The file may come from someone else, so what it says is checked field by field, and nothing it brings is started.

import { conversationCall, removingSince, windowSessions } from './actions'
import { boot, rpc, windows } from './bridge'
import { putDown, sift, takeAlong } from './carry'
import { commands, resetTable } from './keymap'
import { groups, newGroup, normalize, removeKey, vkey } from './layout'
import { applyLanguage, applyTheme, openSettings } from './settings'
import { isWorkspace,
  type Canvas, type Group, type Kind, type Node, type Project, type Session, type Settings, type View,
  basename, dirname, invalidate, isAgent, proj, save, sess, syncBadge, tildify, uid, ws,
} from './store'
import { terms } from './term'
import { themeById } from './themes'
import { h, ibtn, kindIcon, icon, toast } from './ui'
import { LANGS, sentences } from './lang'
import { tr } from './words'

type Rec = Record<string, unknown>
type FileView = { t: 's'; sid: string } | { t: 'f'; root: string; path: string }
interface PackedSession {
  id: string; root: string; kind: Kind; name: string; cwd: string; created: number; command?: string; conversation?: string
  model?: string; effort?: string; theme?: string; named?: boolean; pinned?: boolean; muted?: boolean; terminal?: boolean
  /** What its agent goes on from: the latest part of its conversation. */
  talk?: Rec[]
}
interface PackedProject { id: string; name: string; roots: { id: string; path: string }[]; sessions: PackedSession[]; canvas?: Rec; open?: boolean; historyOpen?: boolean }
export interface Pack { projects: PackedProject[]; canvases: Rec[]; settings?: Rec; skipped: number }

/** Never in a file, and never taken from one: arguments can turn off an agent's permission prompts, and the editor
 *  names a program to open. */
const PRIVATE = ['claudeArgs', 'codexArgs', 'agyArgs', 'editor', 'askHost']
const KINDS: Kind[] = ['claude', 'codex', 'agy', 'shell', 'process']

// ------------------------------------------------------------ export

const kept = (v: View): boolean => v.t === 's' || (v.t === 'f' && !v.pre && !v.chat)

function packCanvas(c: Canvas): Rec {
  const node = (n: Node): Rec => n.t === 'split'
    ? { t: n.t, dir: n.dir, sizes: n.sizes, kids: n.kids.map(node) }
    : { t: n.t, id: n.id, active: Math.max(0, n.tabs.filter(kept).indexOf(n.tabs[n.active])), tabs: n.tabs.filter(kept) }
  const { name, grid, gridFocus, gridSize, gridOrder, gridCustom } = c
  return { name, tree: node(c.tree), focus: c.focus, grid, gridFocus, gridSize, gridOrder, gridCustom, gridViews: c.gridViews?.filter(kept) }
}

const inside = (path: string, dir: string): string | undefined =>
  path === dir ? '.' : path.startsWith(dir + '/') ? path.slice(dir.length + 1) : undefined

/** This computer's own: a workspace on a server isn't its to pack, one joins it with an invite. */
const mine = (): Project[] => ws.projects.filter(p => isWorkspace(p) && (!p.shared || p.own))

export async function pack(): Promise<string> {
  const chosen = mine()
  const talks = new Map<string, Rec[]>()
  for (const s of chosen.flatMap(p => windowSessions(p.id))) { // those at hand, not the ones under History
    const talk = s.kind === 'claude' && s.claudeId && !s.host && await takeAlong(s.claudeId)
    if (talk) talks.set(s.id, talk)
  }
  const projects = chosen.map(p => ({
    id: p.id, name: p.name, open: p.open, historyOpen: p.historyOpen,
    roots: p.roots.map(r => ({ id: r.id, path: tildify(r.path) })),
    sessions: p.sessions.map(sess).filter((s): s is Session => !!s && !s.host && !removingSince(s.id)).map(s => ({
      id: s.id, root: s.root, kind: s.kind, name: s.name,
      cwd: inside(s.cwd, p.roots.find(r => r.id === s.root)?.path ?? '\0') ?? tildify(s.cwd),
      created: s.created, command: s.command, conversation: s.claudeId, model: s.model, effort: s.effort, theme: s.theme,
      named: s.named, pinned: s.pinned, muted: s.muted, terminal: s.asTerminal, talk: talks.get(s.id),
    })),
    canvas: ws.canvases[p.canvas] && packCanvas(ws.canvases[p.canvas]),
  }))
  // A canvas over several projects goes along when all it shows does.
  const canvases = Object.values(ws.canvases).filter(c => {
    const views = groups(c.tree).flatMap(g => g.tabs).filter(kept)
    return !c.project && views.length && views.every(v => chosen.some(p => v.t === 's' ? p.id === sess(v.sid)?.project : p.roots.some(r => r.id === v.root)))
  }).map(packCanvas)
  const settings = Object.fromEntries(Object.entries(ws.settings).filter(([k]) => !PRIVATE.includes(k)))
  return JSON.stringify({ still: 'projects', v: 1, exported: Date.now(), app: boot.version, projects, canvases, settings })
}

// ------------------------------------------------------------ reading a file

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : [])
const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '')
const line = (v: unknown): string => str(v).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').trim()
/** Ids join the file's parts as keys of plain objects, so nothing like `__proto__` gets in. */
const ident = (v: unknown): string => (/^[A-Za-z0-9]{1,40}$/.test(str(v)) ? str(v) : '')
const time = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
const int = (v: unknown, max: number): number => Math.max(1, Math.min(max, Math.round(Number(v)) || 1))
/** Windows takes "\" for "/", and opening a path that names another computer (`//host/share`) signs in to it: a
 *  file from someone else may do neither. */
const path = (v: unknown): string => {
  const p = windows ? str(v, 2000).replaceAll('\\', '/') : str(v, 2000)
  return p.includes('\0') || (windows && p.startsWith('//')) || p.split('/').includes('..') ? '' : p
}
/** A path that says where it starts, on either kind of system: the file may come from the other. */
const absolute = (p: string): boolean => /^([/~]|[A-Za-z]:\/)/.test(p)
/** These become arguments of a command, so they hold nothing but a plain name. */
const word = (v: unknown): string | undefined => (/^[A-Za-z0-9][\w.:/[\]-]{0,80}$/.test(str(v)) ? str(v) : undefined)
const theme = (v: unknown): string | undefined => (themeById(str(v)) || ['light', 'dark'].includes(str(v)) ? str(v) : undefined)

/** Reads a file into known fields only. Throws with a message for the user. */
export function readPack(text: string): Pack {
  let f: unknown
  try { f = JSON.parse(text) } catch { throw new Error(tr('This file is damaged, or isn’t an export from Still.')) }
  if (!isRec(f) || f.still !== 'projects' || typeof f.v !== 'number') throw new Error(tr('This file isn’t an export from Still.'))
  if (f.v > 1) throw new Error(tr('This file was made by a newer version of Still.'))
  let skipped = 0
  const projects: PackedProject[] = []
  for (const p of recs(f.projects)) {
    const roots = recs(p.roots).map(r => ({ id: ident(r.id), path: path(r.path) })).filter(r => r.id && absolute(r.path))
    if (!roots.length) { skipped += recs(p.sessions).length; continue }
    const sessions: PackedSession[] = []
    for (const s of recs(p.sessions)) {
      const kind = str(s.kind) as Kind, id = ident(s.id), command = typeof s.command === 'string' ? s.command : undefined
      if (!KINDS.includes(kind) || !id || (command?.length ?? 0) > 20000) { skipped++; continue }
      sessions.push({
        id, kind, root: roots.find(r => r.id === s.root)?.id ?? roots[0].id, name: line(s.name).replace(/^[-\s]+/, '') || kind, cwd: path(s.cwd) || '.',
        created: time(s.created) ?? Date.now(), command: kind === 'process' ? command : undefined,
        conversation: isAgent(kind) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(str(s.conversation)) ? str(s.conversation) : undefined,
        model: word(s.model), effort: word(s.effort), theme: theme(s.theme),
        named: s.named === true || undefined, pinned: s.pinned === true || undefined, muted: s.muted === true || undefined,
        terminal: typeof s.terminal === 'boolean' ? s.terminal : undefined, talk: kind === 'claude' ? sift(s.talk) : undefined,
      })
    }
    projects.push({ id: ident(p.id), name: line(p.name) || basename(roots[0].path), roots, sessions, canvas: isRec(p.canvas) ? p.canvas : undefined, open: p.open !== false, historyOpen: p.historyOpen === true || undefined })
  }
  if (!projects.length) throw new Error(tr('There are no workspaces in this file.'))
  return { projects, canvases: recs(f.canvases), settings: isRec(f.settings) ? f.settings : undefined, skipped }
}

/** Settings from a file: those Still knows, of the kind it expects. */
function readSettings(f: Rec): Partial<Settings> {
  const out: Rec = {}
  const bools = ['optionMeta', 'claudeHooks', 'notifications', 'limitNotes', 'showHidden', 'showIgnored', 'claudeTheme', 'awake', 'awakeDisplay', 'awakeLid', 'clickFocus', 'glued']
  const nums: Record<string, [number, number]> = { fontSize: [9, 24], lineHeight: [1, 2], minContrast: [1, 7] }
  for (const k of bools) if (typeof f[k] === 'boolean') out[k] = f[k]
  for (const k in nums) if (typeof f[k] === 'number') out[k] = Math.max(nums[k][0], Math.min(nums[k][1], f[k] as number))
  for (const k of ['claudeModel', 'codexModel', 'agyModel', 'claudeEffort', 'codexEffort', 'agyEffort']) if (word(f[k])) out[k] = word(f[k])
  if (typeof f.fontFamily === 'string') out.fontFamily = line(f.fontFamily)
  if (theme(f.theme) || f.theme === 'system') out.theme = f.theme
  if (LANGS.some(([id]) => id === f.language)) out.language = f.language
  if (f.agentView === 'terminal') out.agentView = 'terminal'
  if (f.shellView === 'text') out.shellView = 'text'
  if (f.snap === 'fine' || f.snap === 'coarse') out.snap = f.snap
  if (f.closeSide === 'left') out.closeSide = 'left'
  if (f.crew === false) out.crew = false
  if (f.crewDone === 'close' || f.crewDone === 'keep') out.crewDone = f.crewDone
  if (f.projects === 'cards') out.projects = 'cards'
  if (f.updates === false) out.updates = false
  if (f.counted === false) out.counted = false
  if (f.ask === false) out.ask = false
  if (f.askWhen === 'tab') out.askWhen = 'tab'
  if (f.askAgent === 'claude' || f.askAgent === 'codex') out.askAgent = f.askAgent
  for (const k of ['askModel', 'askEffort']) if (word(f[k])) out[k] = word(f[k])
  if (f.usageView === 'compact') out.usageView = 'compact'
  if (f.awakeWhen === 'always') out.awakeWhen = 'always'
  if (Array.isArray(f.hide)) out.hide = f.hide.filter(k => /^(btn|usage|git|session)\.[a-z.]{1,40}$/.test(str(k)))
  if (isRec(f.keys)) out.keys = Object.fromEntries(Object.entries(f.keys).filter(([k, v]) => commands.some(c => c.id === k) && typeof v === 'string' && v.length < 60))
  return out as Partial<Settings>
}

// ------------------------------------------------------------ planning an import

export interface Item {
  src: PackedProject; on: boolean
  /** Where each of its roots is on this Mac. The first is the project's folder: null when it isn't there. */
  at: Record<string, string | null>
  into?: Project
  /** Folders of its sessions, and the conversations this Mac has. */
  cwd: Record<string, string>; found: Set<string>
}

/** The session Still already has for one in a file: the same conversation, or the same session exported before. */
const already = (s: PackedSession): Session | undefined => Object.values(ws.sessions).find(x =>
  (!!s.conversation && (x.claudeId === s.conversation || !!x.claudeIds?.includes(s.conversation))) || (x.kind === s.kind && x.created === s.created))
export const missing = (it: Item): PackedSession[] => it.src.sessions.filter(s => !already(s))

const full = (p: string): string => (p === '~' ? boot.home : p.startsWith('~/') ? boot.home + p.slice(1) : p)
async function folder(p: string): Promise<string | null> {
  const st = await rpc<{ exists: boolean; dir?: boolean }>('fs.stat', { path: p }).catch(() => null)
  return st?.exists && st.dir ? rpc<string>('fs.real', { path: p }) : null
}

/** Finds a project's folders and conversations on this Mac. `chosen` is a folder picked for it by hand. */
export async function locateItem(src: PackedProject, chosen?: string): Promise<Item> {
  const it: Item = { src, on: false, at: {}, cwd: {}, found: new Set() }
  for (const [i, r] of src.roots.entries()) it.at[r.id] = await folder(i === 0 && chosen ? chosen : full(r.path))
  const main = it.at[src.roots[0].id]
  it.into = main ? ws.projects.find(p => (!p.shared || p.own) && p.roots.some(r => r.path === main)) : undefined
  it.on = !!main && !it.into
  await Promise.all(src.sessions.map(async s => {
    const root = it.at[s.root] ?? main
    if (root) it.cwd[s.id] = (s.cwd === '.' ? root : await folder(absolute(s.cwd) ? full(s.cwd) : `${root}/${s.cwd}`)) ?? root
    if (s.conversation && await rpc(conversationCall(s.kind), { id: s.conversation }).catch(() => null)) it.found.add(s.conversation)
  }))
  return it
}

// ------------------------------------------------------------ adding

/** A canvas from a file, on this workspace's ids. Views of what isn't here are left out. */
function readCanvas(f: Rec, project: string | null, sids: Map<string, string>, roots: Map<string, string>): Canvas {
  const view = (v: unknown): FileView | null => {
    if (!isRec(v)) return null
    if (v.t === 's') { const sid = sids.get(str(v.sid)); return sid ? { t: 's', sid } : null }
    const root = roots.get(str(v.root)), p = path(v.path)
    return v.t === 'f' && root && p && !p.startsWith('/') ? { t: 'f', root, path: p } : null
  }
  const seen = new Set<string>(), gids = new Map<string, string>()
  const node = (n: unknown, depth = 0): Node | null => {
    if (!isRec(n) || depth > 12) return null
    if (n.t !== 'split') {
      const tabs = recs(n.tabs).map(view), g: Group = newGroup()
      const front = tabs[Number(n.active)]
      for (const v of tabs) if (v && !seen.has(vkey(v))) { seen.add(vkey(v)); g.tabs.push(v) }
      g.active = Math.max(0, front ? g.tabs.indexOf(front) : 0)
      gids.set(str(n.id), g.id)
      return g.tabs.length ? g : null
    }
    const sizes = Array.isArray(n.sizes) ? n.sizes : []
    const kids = recs(n.kids).map((k, i) => ({ n: node(k, depth + 1), size: Math.max(0.05, Math.min(1, Number(sizes[i]) || 0.5)) })).filter((k): k is { n: Node; size: number } => !!k.n)
    if (kids.length < 2) return kids[0]?.n ?? null
    const sum = kids.reduce((a, k) => a + k.size, 0)
    return { t: 'split', dir: n.dir === 'col' ? 'col' : 'row', kids: kids.map(k => k.n), sizes: kids.map(k => k.size / sum) }
  }
  const tree = node(f.tree) ?? newGroup()
  const c: Canvas = { id: uid(), name: line(f.name) || tr('Canvas'), project, tree, focus: gids.get(str(f.focus)) ?? '' }
  normalize(c)
  if (!project) return c

  // The tiles view names a session by its id and a file by its view key, which holds its root's id.
  const views = recs(f.gridViews).map(view).filter((v): v is Extract<FileView, { t: 'f' }> => v?.t === 'f')
  const key = (k: unknown): string | undefined => {
    const [, r, p] = /^f:([^:]+):([^]*)$/.exec(str(k, 2400)) ?? []
    if (!r) return sids.get(str(k))
    const to = `f:${roots.get(r)}:${p}`
    return views.some(v => vkey(v) === to) ? to : undefined
  }
  const keys = (v: unknown): string[] => (Array.isArray(v) ? v.map(key).filter((k): k is string => !!k) : [])
  c.grid = f.grid === true || undefined
  c.gridFocus = key(f.gridFocus)
  if (views.length) c.gridViews = views
  if (f.gridSize === 's' || f.gridSize === 'l') c.gridSize = f.gridSize
  if (Array.isArray(f.gridOrder)) c.gridOrder = keys(f.gridOrder)
  const g = f.gridCustom
  if (isRec(g) && Array.isArray(g.def) && isRec(g.by)) {
    const n = [36, 48, 60].includes(Number(g.n)) ? Number(g.n) : 48
    const place = (v: unknown[]) => [int(v[0], n), int(v[1], 400), ...(v.length >= 4 ? [int(v[2], n), int(v[3], 400)] : [])]
    c.gridCustom = { def: place(g.def).slice(0, 2), by: {}, n, z: keys(g.z) }
    for (const [k, v] of Object.entries(g.by)) { const to = key(k); if (to && Array.isArray(v)) c.gridCustom.by[to] = place(v) }
  }
  return c
}

/** The conversations a file has for sessions that are new here, and aren't here themselves. */
const talksOf = (items: Item[]) => items.filter(it => it.on).flatMap(it => missing(it).filter(s => s.talk && s.conversation && !it.found.has(s.conversation)).map(s => ({ it, s })))

/** Adds what is ticked, all at once. Returns what came of it and a way back. */
export function addPacked(f: Pack, items: Item[], settings = false): { projects: number; sessions: number; undo: () => boolean } {
  const sids = new Map<string, string>(), roots = new Map<string, string>()
  const added: string[] = [], made: Project[] = [], canvases: string[] = []
  const active = ws.active
  for (const it of items) {
    const main = it.at[it.src.roots[0].id]
    if (!it.on || !main) continue
    const into = ws.projects.find(p => (!p.shared || p.own) && p.roots.some(r => r.path === main))
    const p: Project = into ?? { id: uid(), name: it.src.name, canvas: '', sessions: [], open: it.src.open !== false, historyOpen: it.src.historyOpen, roots: [] }
    for (const r of it.src.roots) {
      const at = it.at[r.id]
      if (!at) continue
      let have = p.roots.find(x => x.path === at)
      if (!have && !into) p.roots.push(have = { id: uid(), path: at, name: basename(at), git: null })
      if (have) roots.set(r.id, have.id)
    }
    const base = roots.get(it.src.roots[0].id)!
    for (const s of it.src.sessions) {
      const old = already(s)
      if (old) { sids.set(s.id, old.id); continue }
      const id = uid()
      const { conversation, terminal, talk: _t, id: _, ...rest } = s
      ws.sessions[id] = {
        ...rest, id, project: p.id, root: roots.get(s.root) ?? base, cwd: it.cwd[s.id] ?? main, runs: [], asTerminal: terminal,
        claudeId: conversation && it.found.has(conversation) ? conversation : undefined,
      }
      p.sessions.push(id)
      sids.set(s.id, id)
      added.push(id)
    }
    if (into) continue
    // Only its own sessions: one that Still has in another project stays where it is.
    const own = new Map([...sids].filter(([, id]) => p.sessions.includes(id)))
    const c = readCanvas(it.src.canvas ?? {}, p.id, own, roots)
    c.name = p.name
    p.canvas = c.id
    ws.canvases[c.id] = c
    canvases.push(c.id)
    ws.projects.push(p)
    made.push(p)
  }
  if (made.length || added.length) for (const f0 of f.canvases) {
    const c = readCanvas(f0, null, sids, roots)
    if (!groups(c.tree).some(g => g.tabs.length) || Object.values(ws.canvases).some(x => !x.project && x.name === c.name)) continue
    ws.canvases[c.id] = c
    canvases.push(c.id)
  }
  if (!ws.active) ws.active = made[0]?.canvas ?? null
  const before = settings && f.settings ? { ...ws.settings } : null
  if (before) applySettings(readSettings(f.settings!))
  void save(true)
  redraw()

  const undo = (): boolean => {
    if (added.some(id => sess(id)?.runs.length)) return false
    for (const id of added) {
      const p = proj(sess(id)?.project)
      if (p) p.sessions = p.sessions.filter(x => x !== id)
      forgetViews(id)
      delete ws.sessions[id]
      terms.get(id)?.dispose()
      terms.delete(id)
    }
    // A project that has gained sessions since is no longer only the import's.
    const gone = made.filter(p => !p.sessions.length)
    ws.projects = ws.projects.filter(p => !gone.includes(p))
    for (const id of canvases) if (!ws.projects.some(p => p.canvas === id)) delete ws.canvases[id]
    if (!ws.active || !ws.canvases[ws.active]) ws.active = active && ws.canvases[active] ? active : ws.projects[0]?.canvas ?? null
    if (before) {
      for (const k of Object.keys(ws.settings)) if (!(k in before)) delete (ws.settings as unknown as Rec)[k]
      applySettings(before)
    }
    void save(true)
    redraw()
    return true
  }
  return { projects: made.length, sessions: added.length, undo }
}

function forgetViews(sid: string): void {
  for (const c of Object.values(ws.canvases)) {
    removeKey(c, 's:' + sid)
    if (c.gridFocus === sid) c.gridFocus = undefined
    c.gridOrder = c.gridOrder?.filter(id => id !== sid)
    if (c.gridCustom) delete c.gridCustom.by[sid]
  }
}

function applySettings(s: Partial<Settings>): void {
  Object.assign(ws.settings, s)
  resetTable()
  applyTheme()
  applyLanguage()
  for (const t of terms.values()) t.applySettings()
  syncBadge()
}

// ------------------------------------------------------------ the sheets

const redraw = () => invalidate('sidebar', 'canvas', 'headers', 'toolbar', 'explorer', 'changes', 'usage')
/** A command as it is, with what can't be seen made visible. */
const visible = (s: string) => s.replace(/[^\S \n]|[\p{Cc}\p{Cf}\u2028\u2029]/gu, c => (c === '\n' ? '⏎\n' : `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`))

function check(label: string, hint: string | null, on: boolean, set: (on: boolean) => void, extra?: HTMLElement | null, disabled = false): HTMLElement {
  const id = 'c' + uid(6)
  const box = h('input', { type: 'checkbox', id, disabled }) as HTMLInputElement
  box.checked = on
  box.addEventListener('change', () => set(box.checked))
  return h('div', { class: 'set' }, box, h('label', { for: id }, label, hint ? h('small', null, hint) : null), extra)
}
const card = (title: string | null, ...rows: (HTMLElement | null)[]) => h('section', null, title ? h('h4', null, title) : null, h('div', { class: 'set-card' }, ...rows))

function sheet(title: string, ok: string, run: () => void): { body: HTMLElement; go: HTMLButtonElement; close: () => void } {
  const overlay = document.getElementById('overlay')!
  const close = () => overlay.replaceChildren()
  const back = () => openSettings('general', title)
  const body = h('div', { class: 'set-body' })
  const go = h('button', { class: 'btn primary', onclick: run }, ok)
  const el = h('div', { class: 'sheet transfer', role: 'dialog', 'aria-label': title, tabindex: '-1' },
    h('header', null, title, h('span', { class: 'grow' }), ibtn('close', tr('Close'), close)), body,
    h('footer', null, h('button', { class: 'btn', onclick: back }, tr('Cancel')), go))
  el.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); back() }
    else if (e.key === 'Enter' && !(e.target as HTMLElement).matches('button') && !go.disabled) { e.preventDefault(); run() }
  })
  overlay.replaceChildren(h('div', { class: 'scrim', onclick: close }), el)
  el.focus()
  return { body, go, close }
}

/** Everything at once, with nothing to pick (the user's choice): only where the file goes is asked. */
export async function exportProjects(): Promise<void> {
  const n = mine().length
  if (!n) { toast(tr('There are no workspaces to export.')); return }
  const d = new Date(), day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-')
  const r = await rpc<{ path?: string; error?: string } | null>('dialog.save', { name: `Still ${day}.stillprojects`, text: await pack() }).catch((e: Error) => ({ error: e.message, path: undefined }))
  if (!r) return
  if (r.error || !r.path) { toast(sentences(tr('Still couldn’t save the file.'), r.error), true); return }
  const at = r.path
  toast(tr('Exported {n} {n#workspace|workspaces}.', { n }), false, { label: tr('Show in {fileManager}'), run: () => void rpc('reveal', { path: at }) })
}

export async function importProjects(): Promise<void> {
  const r = await rpc<{ text?: string; error?: string } | null>('dialog.open', { message: tr('Choose a file exported from Still') }).catch((e: Error) => ({ error: e.message, text: undefined }))
  if (!r) return
  try {
    if (r.error || r.text == null) throw new Error(r.error || tr('Still couldn’t read this file.'))
    await showImport(readPack(r.text))
  } catch (e) { toast((e as Error).message, true) }
}

export async function showImport(f: Pack): Promise<void> {
  const items = await Promise.all(f.projects.map(p => locateItem(p)))
  let settings = !!f.settings, talks = true
  const s = sheet(tr('Import workspaces'), tr('Import'), async () => {
    s.go.disabled = true
    if (talks) for (const { it, s } of talksOf(items)) {
      const at = it.cwd[s.id] ?? it.at[it.src.roots[0].id]
      if (at && await putDown(s.conversation!, at, s.talk!)) it.found.add(s.conversation!)
    }
    const r = addPacked(f, items, settings)
    s.close()
    const n = r.projects, m = r.sessions
    const what = n && m ? tr('Added {n} {n#workspace|workspaces} and {m} {m#session|sessions}.', { n, m }) : n ? tr('Added {n} {n#workspace|workspaces}.', { n }) : m ? tr('Added {n} {n#session|sessions}.', { n: m }) : ''
    toast(what || tr('Settings imported.'), false, { label: tr('Undo'), run: () => { if (!r.undo()) toast(tr('An imported session has started, so nothing was removed.'), true) } })
  })
  const choose = async (i: number) => {
    const it = items[i], old = full(it.src.roots[0].path)
    const p = await rpc<string | null>('dialog.folder', { message: tr('Choose the workspace for “{name}”', { name: it.src.name }), dir: dirname(old), ok: tr('Choose') })
    if (!p) return
    if (items.some((x, j) => j !== i && x.at[x.src.roots[0].id] === p)) { toast(tr('Another workspace in this file already uses that folder.'), true); return }
    items[i] = await locateItem(it.src, p)
    items[i].on = !items[i].into || !!missing(items[i]).length
    paint()
  }
  const paint = () => {
    const on = items.filter(it => it.on)
    const news = on.flatMap(missing), fresh = on.reduce((n, it) => n + missing(it).filter(x => x.conversation && !it.found.has(x.conversation) && !(talks && x.talk)).length, 0)
    const runs = items.flatMap(missing).filter(x => x.command)
    const goOn = talksOf(items).length
    s.go.disabled = !on.length && !settings
    const top = s.body.scrollTop
    s.body.replaceChildren(
      card(null, ...items.map((it, i) => {
        const at = it.at[it.src.roots[0].id], n = missing(it).length
        const hint = !at ? tr('Workspace not found: {path}', { path: it.src.roots[0].path })
          : it.into ? (n ? tr('Already open. Adds the {n} {n#session|sessions} it doesn’t have.', { n }) : tr('Already open, with all of these sessions.'))
          : `${tildify(at)} · ${n < it.src.sessions.length ? tr('{n} {n#session|sessions}, {m} already in Still', { n, m: it.src.sessions.length - n }) : tr('{n} {n#session|sessions}', { n })}`
        return check(it.src.name, hint, it.on, v => { it.on = v; paint() },
          at ? null : h('button', { class: 'btn', onclick: () => void choose(i) }, tr('Choose…')), !at || (!!it.into && !n))
      })),
      ...(runs.length ? [card(tr('Commands in this file'), ...runs.map(x => h('div', { class: 'set col transfer-cmd' }, h('label', null, icon(kindIcon(x.kind)), x.name), h('pre', null, visible(x.command!)))))] : []),
      ...(f.settings || goOn ? [card(tr('Include'),
        goOn ? check(tr('Conversations'), tr('{n} {n#session goes|sessions go} on where {n#it|they} left off. An agent acts on what a conversation says, so include them only from someone you trust.', { n: goOn }), talks, v => { talks = v; paint() }) : null,
        f.settings ? check(tr('Settings and shortcuts'), tr('Replaces yours with the file’s.'), settings, v => { settings = v; paint() }) : null)] : []),
      h('p', { class: 'foot' }, sentences(settings ? tr('Nothing is started.') : tr('Nothing is started, and what you have stays as it is.'),
        fresh ? tr('{n} {n#session|sessions} will start fresh, since {n#its conversation isn’t|their conversations aren’t} on this {computer}.', { n: fresh }) : '',
        f.skipped ? tr('{n} {n#session|sessions} couldn’t be read and {n#is|are} left out.', { n: f.skipped }) : '')))
    s.go.textContent = news.length ? tr('Import {n} {n#Session|Sessions}', { n: news.length }) : tr('Import')
    s.body.scrollTop = top
  }
  paint()
}
