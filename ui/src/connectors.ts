// Connectors: ways into a service (a mailbox, a messenger) that an agent builds together with its person, in a
// conversation in the connector's own folder. Still keeps what is secret and runs the program (native/Connectors.swift,
// desktop/connectors.go), so the agent that asks for either never has the secret. Each connector is a project that the
// lists of workspaces leave out (`Project.connector`), and its conversation is a session as any other.

import { agentName, basename, invalidate, isAgent, isLive, cv, lastRun, proj, rt, runningTasks, save, sess, uid, visibleProjects, workspaceAt, ws, type Agent, type Project, type Session } from './store'
import { activate, cutsOff, dropProject, envInfo, lacking, newSession, onAsked, openView, raise, resume, setConnectorRules, setWithConnectors, start, stop, wake } from './actions'
import { boot, mobile, pc, rpc, send, windows } from './bridge'
import { type About, FOLLOW, REVIEW, USING, apart, caller, sessionNote, fits, folderFor, free, linked, note, readAbout, readAsked, readBelongs, whichPlace, spoken, wordFor } from './connector'
import { rooted } from './auto'
import { tell, tellAgain } from './does'
import { hear } from './lang'
import { CAN, READS, STILL, asItself } from './itself'
import { currentView, newGroup } from './layout'
import { alert, h, ibtn, icon, kindIcon, menuAt, type MenuItem, toast } from './ui'
import { type Linked, nameRow } from './ownpage'
import { setCanUse } from './reader'
import { writer } from './write'
import { type Constant, tr } from './words'

interface There { id: string; path: string; about: string | null; readme?: string | null; instructions?: string | null; has: Record<string, string[]>; runs: boolean }
export interface Connector { id: string; project: Project; about?: About; has: Record<string, string[]>; /** Its program is there. */ runs: boolean; icon: string }

let there: There[] = [], asked = 0
export const ME = 'me'
const projects = (): Project[] => ws.projects.filter(p => p.connector)
export const connectors = (): Connector[] => projects().map(project => {
  const id = project.connector!.id, x = there.find(t => t.id === id), about = readAbout(x?.about)
  return { id, project, about, has: x?.has ?? {}, runs: !!x?.runs, icon: project.connector!.icon ?? about?.icon ?? '' }
})
/** One by its folder's name, or by one it had before: what was written down with that goes on working. */
export const connectorBy = (word: string): Connector | undefined => { const all = connectors(); return all.find(c => c.id === word) ?? all.find(c => c.project.connector!.was?.includes(word)) }
/** What its page and its row are known by, whatever its folder is called later. */
export const keyOf = (c: Connector): string => 'connector:' + (c.project.connector!.was?.[0] ?? c.id)

/** Reads the connectors' folders again, and takes over what they are called. */
export async function readConnectors(): Promise<void> {
  if (boot.web || !projects().length && !chats()) return
  asked = Date.now()
  if (moving) return
  const turn = wrote, now = await rpc<There[]>('connector.list').catch(() => null)
  if (moving) return
  if (now && turn === wrote) heed(now)
  if (now) void follow()
  if (!now || JSON.stringify(now) === JSON.stringify(there)) { if (now) void keepNote(); return }
  there = now
  for (const c of connectors()) if (c.about && !c.project.connector!.name) called(c, c.about.name)
  void keepNote()
  invalidate('sidebar', 'toolbar')
}
/** Its instructions are a file in its folder, which the agents that work on it keep up. What one of them wrote over can be
 *  had back for a while. */
function heed(now: There[]): void {
  for (const c of connectors()) {
    const own = c.project.connector!, x = now.find(x => x.id === c.id), text = x?.instructions?.trim(), was = own.instructions?.trim()
    if (!x || text === was) continue
    if (text) {
      if (was && !(own.replaced && Date.now() - own.replaced.at < 36e5)) own.replaced = { text: was, at: 0 }
      if (own.replaced) own.replaced.at = Date.now()
      own.instructions = text
      changed()
    } else if (was && x.instructions === null) void instruct(c, was).catch(() => {}) // the file is gone
  }
}
/** Counts what is written here, so that a reading from before it isn't taken for news. */
let wrote = 0
async function instruct(c: Connector, text: string): Promise<void> {
  wrote++
  try { await writeNote(c.id, c.project.connector!.name ?? '', text + '\n') } finally { wrote++ }
}
/** How long what an agent wrote over is offered back. */
const KEPT = 7 * 864e5
export const replaced = (c: Connector): { text: string; at: number } | undefined => { const b = c.project.connector!.replaced; return b && Date.now() - b.at < KEPT ? b : undefined }
export async function takeBack(c: Connector): Promise<void> {
  const own = c.project.connector!, b = replaced(c)
  if (!b) return
  await instruct(c, b.text)
  own.instructions = b.text
  delete own.replaced
  changed()
  void keepNote()
}
function called(c: Connector, name: string): void {
  if (c.project.name === name) return
  for (const sid of c.project.sessions) { const s = sess(sid); if (s?.name === c.project.name) s.name = name }
  c.project.name = name
  const canvas = ws.canvases[c.project.canvas]
  if (canvas) canvas.name = name
  save()
}
/** Its person's name and icon for it. They are kept here and not in its folder, whose files automations agreed to. */
export function callConnector(c: Connector, name: string): void {
  name = name.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 60)
  if (!name) return
  c.project.connector!.name = name
  called(c, name)
  changed()
  void follow()
}

// Its folder goes by the name its person gives it, and so does its program, once nothing is cut off by that.
const running = new Map<string, number>(), stuck = new Set<string>()
let moving: Promise<void> | undefined
/** Set by autos.ts: moves a connector, and keeps the yes of the automations that use it. */
let around: (id: string, move: () => Promise<void>) => Promise<void> = (_, move) => move()
export const setAround = (f: typeof around): void => { around = f }
const taken = (): string[] => [...there.map(x => x.id), ...projects().flatMap(p => [p.connector!.id, ...p.connector!.was ?? []]), STILL, 'auth', 'accounts']

async function follow(): Promise<void> {
  for (const c of connectors()) {
    const word = folderFor(c.project.connector!.name ?? '')
    if (moving || !word || fits(c.id, word) || stuck.has(c.id + ' ' + word) || !there.some(x => x.id === c.id)) continue
    moving = move(c, word).catch(e => { stuck.add(c.id + ' ' + word); toast(String((e as Error)?.message ?? e), true) })
    await moving
    moving = undefined
  }
}
async function move(c: Connector, word: string): Promise<void> {
  const own = c.project.connector!, all = c.project.sessions.map(sess).filter((s): s is Session => !!s), live = all.filter(s => isLive(s.id))
  const busy = () => !!running.get(c.id) || [...wanted.values()].some(w => w.connector === c.id)
  if (busy()) return
  for (const s of live) if (runningTasks(s).length || (rt(s.id).attn && !rt(s.id).attn!.acked) || await cutsOff(s)) return
  const to = own.was?.includes(word) ? word : free(word, taken()) // one it had before is its own
  if (to === c.id) return
  await gone(live.map(s => s.id))
  try {
    if (!busy()) await around(c.id, async () => {
      const r = c.project.roots[0], old = r.path, { path } = await rpc<{ path: string }>('connector.rename', { id: c.id, to })
      const x = there.find(x => x.id === c.id)
      if (x) Object.assign(x, { id: to, path })
      own.was = [...new Set([...own.was ?? [], c.id])]
      own.id = to
      Object.assign(r, { path, name: basename(path) })
      for (const s of all) if (s.cwd === old || s.cwd.startsWith(old + '/')) s.cwd = path + s.cwd.slice(old.length)
      save(true)
      await renote({ ...c, id: to })
    })
  } finally {
    for (const s of live) if (sess(s.id)) void (s.kind === 'shell' ? start(s.id) : resume(s.id, true))
    changed()
  }
}
export function giveIcon(c: Connector, icon: string): void { c.project.connector!.icon = icon || undefined; changed() }
const changed = (): void => { save(); invalidate('sidebar', 'toolbar', 'headers') }
/** The list is drawn whenever its agents get on with something, so that is when their folders are looked at. */
export const lookAgain = (): void => { if (Date.now() - asked > 3000) void readConnectors() }

/** How one stands: being built, waiting for a secret, or it has worked. */
const lacksOf = (c: Connector) => (c.about?.needs ?? []).filter(n => !c.has[ME]?.includes(n.secret))
export function standsAs(c: Connector): 'building' | 'locked' | 'ready' {
  if (lacksOf(c).length) return 'locked'
  return c.about && c.runs && c.project.connector!.ok ? 'ready' : 'building'
}

// ------------------------------------------------------------ a new one

const isPath = (key: string): boolean => /^(?:\/|[A-Za-z]:\/)/.test(key)
function found(key: string, note = ''): Linked[] {
  const p = isPath(key) ? workspaceAt(key) : proj(key)
  if (isPath(key)) return [{ key, name: p?.name ?? (basename(key) || key), path: key, at: [key], note, space: p?.id }]
  return p?.roots[0] ? [{ key, name: p.name, path: p.roots[0].path, at: p.roots.map(r => r.path), note, space: p.id }] : []
}
/** The workspaces and folders it belongs to, as far as they are still there. */
export const workspacesOf = (c: Connector): Linked[] => (c.project.connector!.workspaces ?? []).flatMap(k => found(k, c.project.connector!.notes?.[k]))
export function setWorkspaces(c: Connector, keys: string[]): void {
  const own = c.project.connector!
  own.workspaces = keys.length ? keys : undefined
  for (const k of Object.keys(own.notes ?? {})) if (!keys.includes(k)) delete own.notes![k]
  changed()
  void keepNote()
}
export function describeWorkspace(c: Connector, key: string, text: string): void {
  const own = c.project.connector!, notes = own.notes ??= {}
  text = text.replace(/\s+/g, ' ').trim().slice(0, 500)
  if (text) notes[key] = text
  else delete notes[key]
  changed()
  void keepNote()
}
/** The same for its agent, which is asked for it in words. */
async function belongs(c: Connector, args: string[]): Promise<string> {
  const a = readBelongs(args), all = workspacesOf(c), keys = all.map(x => x.key)
  const others = visibleProjects().filter(p => p.roots[0] && !p.roots[0].host && !keys.includes(p.id)).flatMap(p => found(p.id))
  if (a.what === 'nothing') throw new Error(a.why)
  if (a.what !== 'list') {
    const where = a.where.replace(/^~(?=\/|$)/, boot.home).replace(/(?<=.)\/$/, '')
    let one = whichPlace(where, all)
    if (a.what === 'remove') {
      if (!one) throw new Error(`It doesn’t belong to ${JSON.stringify(a.where)}.`)
      setWorkspaces(c, keys.filter(k => k !== one!.key))
    } else {
      one ??= whichPlace(where, others)
      if (!one && isPath(where)) {
        if (!(await rpc<{ dir?: boolean } | null>('fs.stat', { path: where }).catch(() => null))?.dir) throw new Error(`There is no folder ${where}`)
        ;[one] = found(where)
      }
      if (!one) throw new Error(`There is no workspace ${JSON.stringify(a.where)}. There are: ${others.map(x => JSON.stringify(x.name)).join(', ') || 'no others'}. A folder is named by its whole path.`)
      if (!keys.includes(one.key)) setWorkspaces(c, [...keys, one.key])
      if (a.note !== undefined) describeWorkspace(c, one.key, a.note)
    }
    return belongs(c, ['workspaces'])
  }
  return JSON.stringify({ belongsTo: all.map(x => ({ name: x.name, folder: x.path, ...(x.note && { what: x.note }) })), others: others.map(x => ({ name: x.name, folder: x.path })) }, null, 1)
}
/** By which two are told apart: a folder within a workspace is that workspace's. */
const worldsOf = (c: Connector): string[] => workspacesOf(c).map(x => (isPath(x.key) ? visibleProjects().find(p => p.roots.some(r => !r.host && (x.path === r.path || x.path.startsWith(r.path + '/'))))?.id : undefined) ?? x.key)
/** What there is to add to those. */
export function workspaceMenu(keys: string[], set: (keys: string[]) => void): MenuItem[] {
  const rest = visibleProjects().filter(p => p.roots[0] && !p.roots[0].host && !keys.includes(p.id)), add = (k: string) => set([...new Set([...keys, k])])
  return [...rest.map(p => ({ label: p.name, run: () => add(p.id) })), ...(rest.length ? [{ sep: true } as MenuItem] : []),
    { label: tr('Choose Folder…'), icon: 'folder', run: () => void rpc<string | null>('dialog.folder', { message: tr('Choose a folder'), ok: tr('Add') }).then(path => { if (path) add(path) }, () => {}) }]
}
/** Those as chips, and one to add to them. */
function workspaceChips(keys: string[], set: (keys: string[]) => void): HTMLElement[] {
  const has = keys.flatMap(k => found(k))
  const plus: HTMLButtonElement = h('button', { type: 'button', class: 'au-chip add', onclick: () => void menuAt(plus, workspaceMenu(has.map(x => x.key), set)) }, icon('plus'), h('span', null, tr('Workspace or Folder')))
  return [...has.map(x => h('button', { type: 'button', class: 'au-chip', title: tr('Take out {name}', { name: x.name }), onclick: () => set(has.map(y => y.key).filter(k => k !== x.key)) }, icon('folder'), h('span', null, x.name), icon('close'))), plus]
}

/** Kinds of things to connect, each with an icon and words to begin with. Nothing is built in: an agent makes each. */
const KINDS: [string, Constant, Constant][] = [
  ['✉️', 'Mailbox', 'Read my new mail, and move messages between folders'],
  ['💬', 'Messenger', 'Send me messages, and read what I write back'],
  ['📅', 'Calendar', 'See what is in my calendar, and add to it'],
  ['🧾', 'Accounting', 'Look up my invoices, and which of them are paid'],
  ['📊', 'Data', 'Look things up in it, without changing anything'],
]

export function newConnector(words = ''): void {
  if (boot.web) return
  const head = nameRow('plug', 'Gmail'), text = h('textarea', { class: 'own-words', rows: 7, spellcheck: 'true', placeholder: tr('Read my new mail, and move messages between folders'), 'aria-label': tr('What should it do?') })
  text.value = words
  const agents: Agent[] = ['claude', 'codex', 'agy']
  let agent: Agent = ws.settings.connectorAgent ?? 'claude', kind = ''
  const ai = writer(text, 'connector', () => [head.name.value, kind && tr(kind as Constant)].filter(Boolean).join(', '))
  const kinds = h('div', { class: 'au-chips own-kinds' }), begun = () => !text.value.trim() || KINDS.some(k => tr(k[2]) === text.value)
  let of: string[] = []
  const where = h('div', { class: 'au-chips' })
  const by = h('button', { type: 'button', class: 'conn-by', title: tr('The agent that builds it'), onclick: () => void menuAt(by, agents.map(a => ({
    label: agentName(a), mark: kindIcon(a), checked: a === agent, note: lacking(a) ? tr('Not installed') : undefined, run: () => { ws.settings.connectorAgent = agent = a; save(); draw() } }))) })
  const go = h('button', { class: 'btn primary', type: 'submit' }, tr('Set Up'))
  const draw = () => {
    by.replaceChildren(icon(kindIcon(agent)), agentName(agent), icon('updown', 'dim'))
    kinds.replaceChildren(...KINDS.map(([face, name, says]) => h('button', { type: 'button', class: 'au-chip' + (kind === name ? ' on' : ''), 'aria-pressed': String(kind === name), onclick: () => {
      const mine = !begun()
      kind = kind === name ? '' : name
      head.suggest(kind ? face : '')
      if (!mine) text.value = kind ? tr(says) : ''
      draw()
      ;(head.name.value.trim() ? text : head.name).focus()
    } }, h('span', { class: 'conn-icon' }, face), h('span', null, tr(name)))))
    where.replaceChildren(...workspaceChips(of, l => { of = l; draw() }))
    ai.redraw()
    go.disabled = !head.name.value.trim() && begun() // a kind alone doesn't say which service
  }
  const step = (glyph: string, title: string, more: string) => h('li', null, icon(glyph), h('span', null, h('b', null, title), more))
  const { sheet, close } = dialog(tr('New Connector'), [head.el, h('p', { class: 'conn-ask' }, tr('What should it do?')), kinds, text, ai,
    h('div', { class: 'own-line' }, h('span', null, tr('Workspaces')), where), h('p', { class: 'foot' }, tr('Keeps customers and projects apart. Leave it empty if it’s for anything.')),
    h('ol', { class: 'own-steps' },
      step('chat', tr('An agent finds the way in'), tr('and leads you through it, one step at a time.')),
      step('key', tr('You paste a password or token'), tr('into Still’s own window, not into the conversation.')),
      step('check', tr('You try it together'), tr('and then any automation can use it.')))],
  [by, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => close() }, tr('Cancel')), go])
  sheet.classList.add('own-new')
  sheet.addEventListener('submit', e => {
    e.preventDefault()
    if (go.disabled) return
    close()
    void begin({ words: text.value.trim(), name: head.name.value.trim(), icon: head.icon(), workspaces: of }, agent).catch(e => toast(String((e as Error)?.message ?? e), true))
  })
  text.addEventListener('input', draw)
  head.name.addEventListener('input', draw)
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sheet.requestSubmit() } })
  void envInfo().then(() => { // the first that is there, unless one was chosen
    if (!ws.settings.connectorAgent && lacking(agent)) agent = agents.find(a => !lacking(a)) ?? agent
    draw()
  }, () => {})
  draw()
  ;(words ? text : head.name).focus()
}

const writeNote = (id: string, name: string, instructions?: string): Promise<{ path: string }> => rpc<{ path: string }>('connector.make', { id, note: note(id, windows, caller(boot.worker), name), instructions })
/** The note as this Still has it. */
const renote = (c: Connector): Promise<{ path: string }> => writeNote(c.id, c.project.connector!.name ?? '')

/** Makes the folder and starts the conversation in it. */
export async function begin(w: { words: string; name?: string; icon?: string; workspaces?: string[] }, agent: Agent): Promise<string | undefined> {
  there = await rpc<There[]>('connector.list')
  const id = free(folderFor(w.name ?? '') || wordFor(w.words, []), taken())
  const { path } = await writeNote(id, w.name ?? '', w.words ? w.words + '\n' : undefined)
  const g = newGroup(), name = w.name || id.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
  const p: Project = { id: uid(), name, canvas: uid(), sessions: [], open: true, connector: { id, name: w.name || undefined, icon: w.icon || undefined, instructions: w.words || undefined, workspaces: w.workspaces?.length ? w.workspaces : undefined }, roots: [{ id: uid(), path, name: basename(path), git: null }] }
  ws.projects.push(p)
  ws.canvases[p.canvas] = { id: p.canvas, name, project: p.id, tree: g, focus: g.id }
  void readConnectors()
  openPage(connectors().find(c => c.project === p)!) // its tab stands beside the conversation
  return newSession(agent, { rootId: p.roots[0].id, name: tr('Editor'), first: `${READ}build this connector together with me. What I want to connect: ${[w.name, w.words].filter(Boolean).join(': ')}` })
}

/** Its page, in the canvas of its own. */
function openPage(c: Connector): void {
  activate(c.project.canvas)
  openView({ t: 'f', root: c.project.roots[0].id, path: 'connector.json', name: c.project.name, auto: keyOf(c) })
}

// ------------------------------------------------------------ the sessions that use them

/** Where the sessions are that use connectors. They belong to none: one may read from this and send with that. */
export const chats = (): Project | undefined => ws.projects.find(p => p.chats)
let noted = ''
/** Tells those sessions what there is, in the note in their folder. The connectors' own folders are closed to them. */
async function keepNote(first = false): Promise<string | undefined> {
  if (!first && !chats()) return
  const all = connectors(), readmes = Object.fromEntries(all.flatMap(c => { const t = there.find(x => x.id === c.id)?.readme; return t?.trim() ? [[c.id, t]] : [] }))
  const text = sessionNote(all.map(c => ({ id: c.id, name: c.project.name, about: c.about, readme: readmes[c.id], accounts: Object.keys(c.has).filter(a => a !== ME), ready: standsAs(c) === 'ready', instructions: c.project.connector!.instructions, workspaces: workspacesOf(c) })), caller(boot.worker))
  const all3 = JSON.stringify([text, readmes])
  if (!first && all3 === noted) return
  noted = all3
  try { return (await rpc<{ path: string }>('connector.chats', { note: text, readmes })).path } catch (e) { noted = ''; if (first) throw e }
}
/** Starts an agent that knows every connector and may use each, with words to begin with or without. */
export async function startWith(kind: Agent = ws.settings.connectorAgent ?? 'claude', words = '', name = words): Promise<string | undefined> {
  there = await rpc<There[]>('connector.list')
  const path = (await keepNote(true))!
  let p = chats()
  if (!p) {
    const g = newGroup()
    p = { id: uid(), name: tr('Connectors'), canvas: uid(), sessions: [], open: true, chats: true, roots: [{ id: uid(), path, name: basename(path), git: null }] }
    ws.projects.push(p)
    ws.canvases[p.canvas] = { id: p.canvas, name: p.name, project: p.id, tree: g, focus: g.id }
  }
  ws.sidebar.folded = ws.sidebar.folded?.filter(x => x !== '#connectors') // its name is asked for in the list
  return newSession(kind, { rootId: p.roots[0].id, name: name.replace(/\s+/g, ' ').slice(0, 48).trim() || undefined, first: words || undefined })
}
setWithConnectors(kind => startWith(kind))
setCanUse(s => s.project === chats()?.id ? connectors().filter(c => standsAs(c) === 'ready').map(c => c.project.name) : [])
/** One that begins with this connector. It knows the others too. */
export const askConnector = (c: Connector, words: string): Promise<string | undefined> => startWith(undefined, USING(c.id, words), words)

/** The folders and files that those sessions are kept out of, or may only read. */
export const closed = (s: Session): { never: string; fixed: string[] } | undefined => {
  const p = chats(), at = p?.roots[0]?.path
  return p && at && s.project === p.id && !s.host ? { never: at.replace(/[^/\\]+$/, 'connectors'), fixed: ['CLAUDE.md', 'AGENTS.md', 'guides'] } : undefined
}
setConnectorRules((s, tool, socket) => {
  const c = closed(s)
  if (!c) return { permissions: { allow: [`Bash(${tool} secret:*)`, ...(s.project && proj(s.project)?.connector ? [`Bash(${tool} use still workspaces)`, 'Edit(./instructions.md)'] : [])], deny: ['Read(./secrets.env)', 'Read(./accounts/**)'] } } // the first only opens a window, the second only looks
  // Still itself asks before a connector changes anything, whatever mode the agent is in (`useAny`).
  const permissions = { allow: [`Bash(${tool} use:*)`, 'Read(./guides/**)'], deny: [`Read(${rooted(c.never)}/**)`, `Edit(${rooted(c.never)}/**)`, 'Edit(./CLAUDE.md)', 'Edit(./AGENTS.md)', 'Edit(./guides/**)'] }
  // Rules hold for its own tools, and a script gets past them: on a Mac the system itself keeps its commands out, and
  // lets them reach no worker but their own.
  const kept = [c.never, ...c.fixed.map(f => `${s.cwd}/${f}`)].map(p => '/' + p)
  return { permissions, ...(!pc && !mobile ? { sandbox: { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false,
    filesystem: { denyRead: [kept[0]], denyWrite: kept }, network: { allowUnixSockets: [socket] } } } : {}) }
})
/** Its agent: one conversation builds it, looks it over and changes it. */
const agentIn = (c: Connector): string | undefined => c.project.sessions.filter(sid => sess(sid)).at(-1)
/** While it is being built what matters is the conversation, and later its page. */
export function openConnector(c: Connector): void { if (standsAs(c) === 'building' && agentIn(c)) void talkTo(c); else openPage(c) }

/** That conversation, or a new one where it was removed. */
export async function talkTo(c: Connector): Promise<void> {
  const sid = agentIn(c)
  if (sid) { activate(c.project.canvas); openView({ t: 's', sid }); wake(sid) } else await begins(c, 'look at what this connector does, which is there already, and ask me what to change.')
}
const READ = 'Read CONNECTOR.md in this folder, then '
async function begins(c: Connector, say: string): Promise<void> {
  await renote(c)
  await newSession(ws.settings.connectorAgent ?? 'claude', { rootId: c.project.roots[0].id, name: tr('Editor'), first: READ + say })
}
/** Has its agent bring the instructions up to date, and look whether it still gets in and follows them. `follow`: what it
 *  is wanted for was changed, and it is to do that. */
export async function reviewConnector(c: Connector, follow = false): Promise<void> {
  const sid = agentIn(c), say = follow ? FOLLOW : REVIEW
  if (!sid) return begins(c, say)
  activate(c.project.canvas)
  openView({ t: 's', sid })
  await renote(c)
  await tellAgain(sid, READ + say).catch(e => toast(String((e as Error)?.message ?? e), true))
}
/** What its person writes on its page. */
export async function setInstructions(c: Connector, text: string): Promise<void> {
  if (text === c.project.connector!.instructions) return
  try { await instruct(c, text) } catch (e) { toast(String((e as Error)?.message ?? e), true); return }
  c.project.connector!.instructions = text
  delete c.project.connector!.replaced
  changed()
  void keepNote()
  if (c.about && await alert(tr('Change the connector as well?'), tr('What you wrote changes nothing by itself. An agent can bring its program in line with it. Automations that use it pause until you agree to it again.'), [tr('Change Connector'), tr('Not Now')]) === 0) await reviewConnector(c, true)
}

export function connectorMenu(c: Connector): MenuItem[] {
  return [
    { label: tr('Open'), run: () => openPage(c) },
    { label: c.about ? tr('Editor Session') : tr('Go On'), icon: 'gear', run: () => void talkTo(c) },
    ...(c.about ? [{ label: tr('Review'), icon: 'check', run: () => void reviewConnector(c) }] : []),
    { sep: true },
    { label: tr('Reveal in {fileManager}'), icon: 'folder', run: () => void rpc('reveal', { path: c.project.roots[0].path }) },
    { sep: true },
    { label: tr('Remove…'), icon: 'trash', run: () => void remove(c) },
  ]
}

/** Stops sessions, and waits until they are. */
export async function gone(live: string[]): Promise<void> {
  await Promise.all(live.map(sid => stop(sid)))
  for (let i = 0; i < 40 && live.some(isLive); i++) await new Promise(done => setTimeout(done, 100))
  await Promise.all(live.filter(isLive).map(sid => stop(sid, true)))
}

async function remove(c: Connector): Promise<void> {
  if (await alert(tr('Remove the connector “{name}”?', { name: c.project.name }), tr('Its program, its passwords and its conversation are deleted from this {computer}. What you made at the service itself, such as a token, stays there.'), [tr('Remove'), tr('Cancel')], 0) !== 0) return
  await removeConnector(c)
}
export async function removeConnector(c: Connector): Promise<void> {
  const ids = [...c.project.sessions]
  await gone(ids.filter(isLive))
  try { await rpc('connector.remove', { id: c.id }) } catch (e) { toast(String((e as Error)?.message ?? e), true); return }
  const runs = ids.flatMap(sid => sess(sid)?.runs.map(r => r.id) ?? [])
  dropProject(c.project)
  await rpc('run.delete', { ids: runs }).catch(() => {})
  void readConnectors()
}

// ------------------------------------------------------------ what an agent asks

/** A secret that a session waits for: its window shows while that session is in front, and only then. */
interface Wanted { sid: string; run: string; ask: string; names: string[]; why: string; account: string; connector: string; /** The command gave up waiting. */ late?: boolean; el?: HTMLElement }
const wanted = new Map<string, Wanted>()
const handled = new Set<string>() // a worker says again what is open to whoever attaches
let watch = 0, lastKey = 0
document.addEventListener('keydown', () => { lastKey = Date.now() }, true)

function answer(run: string, ask: string, code: number, out = '', err = ''): void { send('answer', { id: run, ask, code, out, err }) }

/** Set by autos.ts: what the automation that a run belongs to may use of the connectors, if it is one's. */
let usesOf: (sid: string, run: string) => May | undefined = () => undefined
/** Whether it may, or `test` and `check` for a test's agent and its check, which may only read. */
type May = (id: string, account: string, word: string) => boolean | 'test' | 'check'
export const setUses = (f: typeof usesOf): void => { usesOf = f }

onAsked((sid, run, ev) => {
  const ask = String(ev.ask ?? '')
  if (!ask) return
  if (ev.event === 'AskGone') {
    const w = wanted.get(sid)
    if (w?.ask === ask) w.late = true // the window stays: whoever is looking for the token goes on looking
    const y = wishes.find(y => y.ask === ask)
    if (y) y.late = true
    return
  }
  if (handled.has(ask)) return
  handled.add(ask)
  const c = connectors().find(x => x.project.id === sess(sid)?.project), a = readAsked(ev.words)
  if (a.what === 'nothing') return answer(run, ask, 2, '', a.why + '\n')
  const may = c ? undefined : usesOf(sid, run)
  if (may && a.what === 'use') { void useIn(may, run, ask, a.id, a.args); return }
  if (may) return answer(run, ask, 1, '', 'Passwords belong to connectors. Name what you need under may.use in automation.json: Still offers the person to connect it.\n')
  if (!c && chats()?.id === sess(sid)?.project) {
    if (a.what === 'use') void useAny(sid, run, ask, a.id, a.args)
    else answer(run, ask, 1, '', 'Passwords are typed in on a connector’s page in Still. Tell the person which one lacks what.\n')
    return
  }
  if (!c) return answer(run, ask, 1, '', 'This session has no connectors to use.\n')
  if (a.what === 'use') void use(c, run, ask, a.id, a.args)
  else {
    const was = wanted.get(sid)
    was?.el?.remove()
    if (was && !was.late) answer(was.run, was.ask, 1, '', 'Asked again since.\n')
    wanted.set(sid, { sid, run, ask, names: a.names, why: a.why, account: a.account ?? ME, connector: c.id })
    look()
  }
})

const notAgreed = (what: string): string => `Not agreed to for this automation: ${what}\n`
const onlyTest = (id: string, word: string): string => `This is a test, so Still did not do it: ${id} ${word}. Go on as if it had worked, and don’t try another way. Say in your summary that it was a test and what this would have done.\n`
const onlyReads = (id: string, word: string): string => `A test does only what a connector marks as reading, and ${id} doesn’t mark ${word}.\n`
/** A connector that an automation uses: only the abilities and the accounts that were agreed to for it. */
async function useIn(may: May, run: string, ask: string, id: string, args: string[]): Promise<void> {
  if (id === STILL) {
    const word = args[0] ?? '', ok = may(id, ME, word)
    if (!Object.hasOwn(CAN, word)) return answer(run, ask, 1, '', `Still can’t do ${word || 'nothing'}. It can: ${Object.keys(CAN).join(', ')}\n`)
    if (!ok) return answer(run, ask, 1, '', notAgreed(`${id} ${word}`))
    if (ok !== true && !READS.includes(word)) return ok === 'test' ? answer(run, ask, 0, onlyTest(id, word)) : answer(run, ask, 1, '', onlyReads(id, word))
    try { answer(run, ask, 0, await asItself(word, args.slice(1)) + '\n') } catch (e) { answer(run, ask, 1, '', String((e as { said?: string }).said ?? (e as Error)?.message ?? e) + '\n') }
    return
  }
  await moving
  await readConnectors()
  const c = connectorBy(id)
  if (!c) return answer(run, ask, 1, '', `There is no connector ${id} yet.\n`)
  id = c.id
  const account = args.length > 1 && args[0] in c.has ? args.shift()! : ME, word = args[0] ?? ''
  const ok = may(id, account, word)
  if (!ok) return answer(run, ask, 1, '', notAgreed(`${id}${account === ME ? '' : ' ' + account} ${word}`))
  if (!c.about || !(word in c.about.can)) return answer(run, ask, 1, '', `${id} can’t do ${word}. It can: ${Object.entries(c.about?.can ?? {}).map(([k, v]) => `${k} (${v})`).join(', ') || 'nothing yet'}\n`)
  // Not left to the agent: told not to send in a test, one sent all the same.
  if (ok !== true && !c.about.reads.includes(word)) return ok === 'test' ? answer(run, ask, 0, onlyTest(id, word)) : answer(run, ask, 1, '', onlyReads(id, word))
  try {
    const r = await call(id, account, args)
    answer(run, ask, r.code, r.out, r.err)
  } catch (e) { answer(run, ask, 126, '', String((e as { said?: string }).said ?? e) + '\n') }
}

type Said = { code: number; out: string; err: string }
/** Runs its program. Its folder stays where it is meanwhile. */
async function call(id: string, account: string, args: string[]): Promise<Said> {
  running.set(id, (running.get(id) ?? 0) + 1)
  try { return await rpc<Said>('connector.use', { id, account, args }) } finally { running.set(id, running.get(id)! - 1) }
}
async function use(c: Connector, run: string, ask: string, id: string, args: string[]): Promise<void> {
  await moving
  if (id === STILL) {
    try { answer(run, ask, 0, await belongs(c, args) + '\n') } catch (e) { answer(run, ask, 1, '', String((e as { said?: string }).said ?? (e as Error)?.message ?? e) + '\n') }
    return
  }
  if (connectorBy(id)?.project !== c.project) return answer(run, ask, 1, '', `This conversation is for the connector ${c.id} alone.\n`)
  id = c.project.connector!.id
  const account = args.length > 1 && args[0] !== ME && args[0] in c.has ? args.shift()! : ME
  try {
    const r = await call(id, account, args)
    answer(run, ask, r.code, r.out, r.err)
    await readConnectors()
    const now = connectors().find(x => x.id === id)
    if (r.code === 0 && now?.about && args[0] in now.about.can) { now.project.connector!.ok = Date.now(); save(); invalidate('sidebar') }
  } catch (e) { answer(run, ask, 126, '', String((e as { said?: string }).said ?? e) + '\n') }
}

/** Something a session wants done by a connector that doesn't only look: Still shows what it is and waits for a yes. */
interface Wish { sid: string; run: string; ask: string; key: string; account: string; args: string[]; late?: boolean; el?: HTMLElement }
let wishes: Wish[] = []
const granted = new Set<string>() // for as long as Still is open
/** The connectors whose contents this session has seen and that belong to other workspaces than the one it writes to. */
function carries(y: Wish): Connector[] {
  const all = connectors(), to = all.find(c => keyOf(c) === y.key), of = worldsOf
  return to ? all.filter(c => sess(y.sid)?.read?.includes(keyOf(c)) && apart(of(c), of(to))) : []
}
const grant = (y: Wish): string => [y.sid, y.key, y.account, y.args[0]].join(' ')

/** A session that uses connectors: any of them, for whatever it can do. What only looks is done at once. */
async function useAny(sid: string, run: string, ask: string, id: string, args: string[]): Promise<void> {
  await moving
  await readConnectors()
  const c = connectorBy(id), no = (why: string) => answer(run, ask, 1, '', why + '\n')
  if (!c) return no(`There is no connector ${id}. There ${connectors().length ? 'are: ' + connectors().map(c => c.id).join(', ') : 'are none'}. CLAUDE.md and AGENTS.md in your folder say what each can do.`)
  if (standsAs(c) !== 'ready') return no(`${c.id} isn’t ready: it isn’t finished, or lacks a password. The person goes on with it on its page in Still.`)
  const account = args.length > 1 && args[0] in c.has ? args.shift()! : ME, word = args[0] ?? ''
  if (!Object.hasOwn(c.about!.can, word)) return no(`${c.id} can’t do ${word || 'nothing'}. It can: ${Object.entries(c.about!.can).map(([k, v]) => `${k} (${v})`).join(', ')}`)
  const y: Wish = { sid, run, ask, key: keyOf(c), account, args }
  if (c.about!.reads.includes(word) || granted.has(grant(y)) && !carries(y).length) return fulfil(y)
  // Asked again because nobody had answered yet: it is one question.
  for (const x of wishes) if (x.late && x.sid === sid && JSON.stringify([x.key, x.account, x.args]) === JSON.stringify([y.key, account, args])) drop(x)
  wishes.push(y)
  look()
}
async function fulfil(y: Wish): Promise<void> {
  const say = (code: number, out: string, err: string) => {
    if (!y.late) return answer(y.run, y.ask, code, out, err)
    const text = (out + err).trim().slice(0, 2000)
    void tell(y.sid, `I allowed it, and Still ${code ? 'tried it, but it failed' : 'has done it'}: ${y.args[0]}.${text ? ` It said: ${text}` : ''}`, () => !isLive(y.sid)).catch(e => toast(String((e as Error)?.message ?? e), true))
  }
  await moving
  const c = connectors().find(c => keyOf(c) === y.key)
  if (!c) return say(1, '', 'That connector is gone.\n')
  const s = sess(y.sid)
  if (s && !s.read?.includes(y.key)) { s.read = [...s.read ?? [], y.key]; save() } // before it answers
  try { const r = await call(c.id, y.account, y.args); say(r.code, r.out, r.err) } catch (e) { say(126, '', String((e as { said?: string }).said ?? e) + '\n') }
}
function drop(y: Wish): void { y.el?.remove(); wishes = wishes.filter(x => x !== y) }

/** The question itself, over the conversation. It never takes the keyboard: a Return meant for the agent is no yes. */
function wishWindow(y: Wish): HTMLElement {
  const c = connectors().find(c => keyOf(c) === y.key), name = c?.project.name ?? tr('Connector'), kind = sess(y.sid)!.kind, what = hear(c?.about?.can[y.args[0]] ?? y.args[0])
  const title = tr('Let {agent} use {name}?', { agent: isAgent(kind) ? agentName(kind) : tr('Session'), name })
  const from = carries(y), of = (l: Connector[]) => [...new Set(l.flatMap(workspacesOf).map(p => p.name))].join(', ')
  const end = (yes: boolean, always = false) => {
    drop(y)
    if (always) { granted.add(grant(y)); for (const x of wishes.filter(x => grant(x) === grant(y) && !carries(x).length)) { drop(x); void fulfil(x) } }
    if (yes) void fulfil(y)
    else if (!y.late) answer(y.run, y.ask, 1, '', 'The person said no. Don’t try another way: ask what they would like instead.\n')
    look()
  }
  return h('div', { class: 'sheet secret wish', role: 'dialog', 'aria-label': title },
    h('header', null, h('span', { class: 'conn-icon' }, c?.icon || icon('plug')), h('span', null, title)),
    h('div', { class: 'secret-body' }, h('p', { class: 'secret-why' }, what + (y.account === ME ? '' : ` (${y.account})`)),
      h('div', { class: 'wish-args' }, ...y.args.slice(1).map(a => h('p', null, a))),
      from.length ? h('p', { class: 'foot warn' }, tr('This session has also used {from}, which belongs to {there}. {name} belongs to {here}.', { from: from.map(x => x.project.name).join(', '), there: of(from), name, here: of(c ? [c] : []) })) : null),
    h('footer', null, h('button', { class: 'btn', onclick: () => end(false) }, tr('Don’t Allow')), h('span', { class: 'grow' }),
      from.length ? null : h('button', { class: 'btn', title: tr('Doesn’t ask again for this in this session: {what}', { what }), onclick: () => end(true, true) }, tr('Allow in This Session')),
      h('button', { class: 'btn primary', onclick: () => end(true) }, tr('Allow'))))
}

/** Whether a session is what its person looks at, with nothing over it. */
function inFront(sid: string): boolean {
  const c = cv(), v = c && currentView(c)
  return v?.t === 's' && v.sid === sid && !document.getElementById('overlay')!.childElementCount
}

const callsFor = new Map<string, string>()
/** Has a session call for its person while they don't see its window. Once they do, that is where it asks, and not in its
 *  terminal, as its conversation would say. */
function calls(sid: string, front: boolean, why: string): void {
  const r = rt(sid), sees = front && document.hasFocus()
  if (!sees && !r.attn) { raise(sid, 'question', why); callsFor.set(sid, why) }
  else if (sees && r.attn && r.attn.msg === callsFor.get(sid)) { r.attn = undefined; callsFor.delete(sid) }
  else return
  invalidate('sidebar', 'headers', 'toolbar')
}
/** Shows the window of the session in front, and has the others call for their person. */
function look(): void {
  for (const w of [...wanted.values()]) {
    const s = sess(w.sid)
    if (!s || !isLive(w.sid) || lastRun(s)?.id !== w.run) { w.el?.remove(); wanted.delete(w.sid); continue }
    const front = inFront(w.sid)
    calls(w.sid, front, tr('Needs a password or token'))
    if (front && !w.el) w.el = windowFor(w)
    if (w.el) w.el.hidden = !front
  }
  const seen = new Set<string>()
  for (const y of [...wishes]) {
    const s = sess(y.sid)
    if (!s || !isLive(y.sid) || lastRun(s)?.id !== y.run) { drop(y); continue }
    const front = inFront(y.sid), next = !seen.has(y.sid) // one at a time
    seen.add(y.sid)
    if (next) calls(y.sid, front, tr('Wants to use {name}', { name: connectors().find(c => keyOf(c) === y.key)?.project.name ?? tr('Connector') }))
    if (next && front && !y.el) document.getElementById('main')!.append(y.el = wishWindow(y))
    if (y.el) y.el.hidden = !front || !next
  }
  if ((wanted.size || wishes.length) && !watch) watch = window.setInterval(look, 300)
  else if (!wanted.size && !wishes.length && watch) { clearInterval(watch); watch = 0 }
}

function windowFor(w: Wanted): HTMLElement {
  const c = connectors().find(x => x.id === w.connector), agent = sess(w.sid)!.kind
  const done = (saved: boolean) => {
    w.el?.remove()
    if (wanted.get(w.sid) === w) wanted.delete(w.sid)
    look()
    if (!w.late) answer(w.run, w.ask, saved ? 0 : 1, saved ? 'saved\n' : '', saved ? '' : 'cancelled: the person closed the window. Ask what they would like instead.\n')
    else if (saved) void tell(w.sid, `Saved: ${w.names.join(', ')}. Go on.`, () => !isLive(w.sid)).catch(e => toast(String((e as Error)?.message ?? e), true))
    if (saved) void readConnectors()
  }
  return secretWindow(c, w.names, w.why, tr('{agent} only hears that it’s saved.', { agent: isAgent(agent) ? agentName(agent) : tr('Session') }),
    set => rpc('connector.keep', { id: w.connector, account: w.account, set }), done)
}

/** Asks for the passwords it lacks. One that is there is replaced through its agent, which opens the same window. */
export function unlock(c: Connector): void {
  document.querySelector('.secret.by-hand')?.remove()
  const lacks = lacksOf(c)
  const el = secretWindow(c, lacks.map(n => n.secret), lacks.map(n => n.why).filter(Boolean).join('\n'), '', set => rpc('connector.keep', { id: c.id, account: ME, set }), saved => { el.remove(); if (saved) { toast(tr('Saved')); void readConnectors() } })
  el.classList.add('by-hand')
}

/** The window a secret is typed into. It lies over the conversation and holds nothing else up: the way to the token may
 *  lead through the rest of Still. */
function secretWindow(c: Connector | undefined, names: string[], why: string, foot: string, keep: (set: Record<string, string>) => Promise<unknown>, done: (saved: boolean) => void): HTMLElement {
  const fields = names.map(name => ({ name, el: h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': spoken(name) }) }))
  const go = h('button', { class: 'btn primary', type: 'submit', disabled: true }, tr('Save')), error = h('p', { class: 'foot warn', role: 'alert' })
  const title = tr('{name} asks for a password or token', { name: c?.project.name ?? tr('Connector') })
  const el = h('form', { class: 'sheet secret', role: 'dialog', 'aria-label': title },
    h('header', null, h('span', { class: 'conn-icon' }, c?.icon || icon('plug')), h('span', null, title)),
    h('div', { class: 'secret-body' },
      why ? h('p', { class: 'secret-why' }, linked(why).map(x => (x.url ? h('a', { href: '#', title: x.url, onclick: (e: Event) => { e.preventDefault(); void rpc('open.url', { url: x.url }) } }, x.text) : x.text))) : null,
      fields.map(f => h('label', null, spoken(f.name), f.el)),
      error, h('p', { class: 'foot' }, tr('Still keeps it on this {computer}, in a file for your account alone.'), foot ? ' ' + foot : '')),
    h('footer', null, h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, tr('Cancel')), go))
  const value = (f: typeof fields[number]) => f.el.value.trim()
  el.addEventListener('input', () => { go.disabled = !fields.every(value) })
  el.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); done(false) }
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation() // typed here, it is no shortcut
  })
  el.addEventListener('submit', async e => {
    e.preventDefault()
    if (go.disabled) return
    go.disabled = true
    try { await keep(Object.fromEntries(fields.map(f => [f.name, value(f)]))); done(true) } catch (e) { error.textContent = String((e as Error)?.message ?? e); go.disabled = false }
  })
  document.getElementById('main')!.append(el) // over the conversation, and beside what redraws there
  if (Date.now() - lastKey > 1500) fields[0].el.focus() // never under somebody's fingers
  return el
}

/** A dialog in the middle, over everything. */
export function dialog(title: string, body: (Node | string)[], foot: (Node | string)[]): { sheet: HTMLFormElement; close: () => void } {
  const overlay = document.getElementById('overlay')!, before = document.activeElement as HTMLElement | null
  const close = () => { sheet.remove(); scrim.remove(); before?.focus() }
  const sheet = h('form', { class: 'sheet conn-new', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', null, title, h('span', { class: 'grow' }), ibtn('close', tr('Close'), close)), h('div', { class: 'conn-body' }, body), h('footer', null, foot))
  const scrim = h('div', { class: 'scrim', onclick: close })
  sheet.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close() } })
  overlay.replaceChildren(scrim, sheet)
  return { sheet, close }
}

