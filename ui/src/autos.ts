// Automations: work that an agent does by itself, when it is time or when it is asked to. Here is what sets them off, what
// waits, and when a run is over; auto.ts decides what can be decided from texts and times, autopage.ts draws them, and
// the native side keeps their folders (native/Automations.swift, desktop/automations.go). Each is a project that the
// lists of workspaces leave out (`Project.auto`), its runs and the conversation it was set up in are its sessions.
//
// Those of one's other computers are here too, with a `host`. They are kept, run and changed by the Still there: it says
// what it has each time that changes (`publish`), and what is done to one here is asked of it (`tell`, `askedFor`).

import { afterRender, uuid, type AutoRun, type AutoState, type Agent, type Project, type Session, invalidate, isIdle, isLive, isAdmin, isWorking, lastRun, online, rt, save, sess, uid, visibleProjects, ws } from './store'
import { activate, dropProject, forget, lacking, newSession, openView, raise, runAlone, setLeave, start } from './actions'
import { type Auto, type Dir, type When, type Linked, FOLLOW, REVIEW, chatProfile, claudeRules, codexProfile, isDue, mayUse, nextAt, readAuto, readResult, runPrompt, setupNote, writeAuto } from './auto'
import { boot, rpc, windows } from './bridge'
import { autoLink } from './connect'
import { caller, wordFor } from './connector'
import { closed as closedTo, connectors, gone, readConnectors, setAround, setUses } from './connectors'
import { tellAgain } from './does'
import { CAN, README, STILL } from './itself'
import { groups, newGroup, removeKey, vkey } from './layout'
import { readMenu } from './menu'
import { terms } from './term'
import { toast } from './ui'
import { hear } from './lang'
import { tr } from './words'

interface There { id: string; path: string; about: string | null; instructions: string | null }
export interface Automation {
  /** The name of its folder, after its computer's and a slash where that is another one. */
  id: string
  path: string; project: Project; state: AutoState; about?: Auto; instructions: string
  /** Its automation.json as it stands. */
  text: string
  /** The other computer it is on, which says when it is next due, whether limits are spared and which agent it has. */
  host?: string; next?: number; spare?: boolean; agent?: 'claude' | 'codex'
}

const WEEK = 7 * 864e5, MOST = 3, LIMIT = 30 * 60e3, CHECK = 60e3, WORK = 10 * 60e3
let there: There[] = [], read = 0
const projects = (): Project[] => ws.projects.filter(p => p.auto)
const made = (project: Project, x = there.find(t => t.id === project.auto!.id)): Automation =>
  ({ id: project.auto!.id, path: x?.path ?? project.roots[0].path, project, state: project.auto!, about: readAuto(x?.about), text: x?.about ?? '', instructions: x?.instructions ?? '' })
export const automations = (): Automation[] => projects().map(p => made(p))
export const automation = (id: string): Automation | undefined => (id.includes('/') ? farAutos(id.slice(0, id.lastIndexOf('/'))) : automations()).find(a => a.id === id)
/** All there are: this computer's, and those of one's others. */
export const everyAuto = (): Automation[] => [...automations(), ...[...far.keys()].flatMap(farAutos)]
const ofRun = (s: Session | undefined): { a: Automation; run?: AutoRun } | undefined => {
  const p = s && ws.projects.find(p => p.id === s.project && p.auto)
  return p && { a: made(p), run: p.auto!.runs.find(r => r.id === s.run) }
}
const changed = (): void => { save(); publish(); invalidate('sidebar', 'canvas', 'headers') }
const said = (e: unknown): string => String((e as { said?: string })?.said ?? (e as Error)?.message ?? e)

/** Reads the folders again, and takes over what they are called. */
async function readAutos(): Promise<void> {
  if (boot.web || !projects().length) return
  read = Date.now()
  const now = await rpc<There[]>('auto.list').catch(() => null)
  if (!now || JSON.stringify(now) === JSON.stringify(there)) return
  there = now
  publish()
  for (const a of automations()) if (a.about && a.project.name !== a.about.name) {
    a.project.name = a.about.name
    const c = ws.canvases[a.project.canvas]
    if (c) c.name = a.about.name
  }
  changed()
}
export const lookAgain = (): void => { if (Date.now() - read > 3000) void readAutos() }

// ------------------------------------------------------------ on one's other computers

/** A connector, as far as an automation goes: `can` is missing while there is nothing in its folder yet. */
export interface Way { id: string; name: string; icon?: string; can?: Record<string, string>; ok: boolean }
export const waysOf = (host?: string): Way[] => (host ? far.get(host)?.ways ?? [] : [{ id: STILL, name: 'Still', can: CAN, ok: true }, ...connectors().map(c => ({ id: c.id, name: c.project.name, icon: c.icon, can: c.about?.can, ok: !!c.project.connector!.ok }))])
/** The workspaces an automation can work with. Another computer names those that are shared, and those it uses already. */
export const placesOf = (host?: string): { id: string; name: string; shared?: string }[] => (host ? far.get(host)?.places ?? [] : visibleProjects().filter(p => p.roots[0] && !p.roots[0].host).map(p => ({ id: p.id, name: p.name, shared: p.shared?.id })))

/** What a computer says of its automations. */
interface Shown { autos: (There & { name: string; state: AutoState; next?: number; spare?: boolean; agent: 'claude' | 'codex' })[]; ways: Way[]; places: { id: string; name: string; /** Its id at the server. */ shared?: string }[] }
const far = new Map<string, Shown>()
const RUNS = 60 // of each, the newest: the history of a week can be long
export function farAutos(host: string): Automation[] {
  const p = ws.projects.find(p => p.autos && p.shared?.host === host)
  return p ? (far.get(host)?.autos ?? []).map(x => ({ id: `${host}/${x.id}`, host, path: x.path, project: { ...p, name: x.name }, state: x.state, about: readAuto(x.about), text: x.about ?? '', instructions: x.instructions ?? '', next: x.next, spare: x.spare, agent: x.agent })) : []
}
/** A workspace as its own computer knows it: there an automation can work with it. Nothing where that isn't told. */
export function placeOf(p: Project): { host?: string; id: string } | undefined {
  if (!p.shared || p.own) return boot.web ? undefined : { id: p.id }
  const { host, id } = p.shared, x = online.has(host) && placesOf(host).find(x => x.shared === id)
  return x ? { host, id: x.id } : undefined
}
/** The computers that tell of theirs: one's own, that answer or did a moment ago. */
export const tells = (host: string): boolean => far.has(host)

/** Takes over what a computer said, as far as it has the shape it should have. Nothing means that its Still isn't open: what
 *  it said before stays, as its sessions do. */
function heardFrom(host: string, x: any): void {
  if (!x || !isAdmin(host) || !Array.isArray(x.autos)) return
  const text = (v: unknown): string => (typeof v === 'string' ? v : ''), list = (v: unknown): any[] => (Array.isArray(v) ? v.filter(y => y && typeof y === 'object') : [])
  far.set(host, {
    autos: list(x.autos).filter(a => /^[\w-]+$/.test(a.id) && a.state && typeof a.state === 'object').map(a => ({ id: a.id, name: text(a.name) || a.id, path: text(a.path), about: text(a.about), instructions: text(a.instructions),
      next: Number(a.next) || undefined, spare: a.spare === true, agent: a.agent === 'codex' ? 'codex' as const : 'claude' as const, state: { ...a.state, runs: list(a.state.runs) } })),
    ways: list(x.ways).map(w => ({ id: text(w.id), name: text(w.name), icon: text(w.icon) || undefined, can: w.can && typeof w.can === 'object' ? Object.fromEntries(Object.entries(w.can).map(([k, v]) => [k, text(v)])) : undefined, ok: w.ok === true })),
    places: list(x.places).map(p => ({ id: text(p.id), name: text(p.name), shared: text(p.shared) || undefined })),
  })
  // Its open pages: one that was given another name takes it, and one that was removed closes.
  const p = ws.projects.find(p => p.autos && p.shared?.host === host), c = p && ws.canvases[p.canvas]
  for (const g of c ? groups(c.tree) : []) for (const v of [...g.tabs]) {
    if (v.t !== 'f' || !v.auto) continue
    const a = automation(v.auto)
    if (a) v.name = a.project.name
    else removeKey(c!, vkey(v))
  }
  invalidate('sidebar', 'canvas', 'headers')
}

let ready = false, told = '', telling = 0
const ownServer = (): string | undefined => Object.values(ws.hosts ?? {}).find(h => h.self && h.autos && online.has(h.id))?.id
/** To the minute: when one is due already, that moves along with the clock. */
const soon = (t?: number): number | undefined => t && Math.round(t / 60e3) * 60e3
/** Says to this computer's server what there is, once it has changed, for its person's other devices. */
export function publish(): void {
  if (!ready || telling || !ownServer()) return
  telling = window.setTimeout(async () => {
    telling = 0
    const host = ownServer(), all = automations(), uses = new Set(all.flatMap(a => a.about?.workspaces.map(w => w.workspace) ?? []))
    if (!host) return
    const shown: Shown = {
      autos: all.map(a => ({ id: a.id, name: a.project.name, path: a.path, about: a.text, instructions: a.instructions, next: soon(nextOf(a)), spare: spare(agentOf(a)), agent: agentOf(a), state: { ...a.state, agreed: a.state.agreed && 'yes', runs: a.state.runs.slice(-RUNS) } })),
      ways: waysOf(), places: visibleProjects().filter(p => !p.roots[0]?.host && (p.shared || uses.has(p.id) || uses.has(p.name))).map(p => ({ id: p.id, name: p.name, shared: p.shared?.id })),
    }
    const now = JSON.stringify(shown)
    if (now === told) return
    told = now
    await rpc('app.autos', { host, shown }).catch(() => { told = '' })
  }, 200)
}

/** Has the Still on another computer do something with one of its automations. */
const tell = <T>(a: Automation, q: Record<string, unknown>): Promise<T> => rpc<T>('auto.ask', { host: a.host, auto: { id: a.id.slice(a.host!.length + 1), ...q } })
/** Has its folder read again: an agent, or a person in an editor, may have changed something. */
export const look = (a?: Automation): void => void (a?.host ? tell(a, { do: 'look' }).catch(() => {}) : readAutos())
const ask = (a: Automation, q: Record<string, unknown>): void => void tell(a, q).catch(complain)
/** Shows a conversation there, which may have begun a moment ago. */
async function goTo(sid: string): Promise<void> {
  for (let i = 0; i < 100 && !sess(sid); i++) await new Promise(done => setTimeout(done, 100))
  if (sess(sid)) shows.talk(sid)
}

/** Does here what another device of its person asks for. Nobody may be here to see it, so the window stays as it is. */
async function askedFor(q: any): Promise<unknown> {
  if (q?.do === 'make') {
    const w = q.wish ?? {}, about = readAuto(JSON.stringify({ v: 1, name: typeof w.name === 'string' && w.name.trim() ? w.name : 'x', icon: w.icon, route: w.route, when: w.when, workspaces: w.workspaces ?? [], may: { run: [], use: w.use ?? [], web: [] } }))
    if (typeof w.words !== 'string' || !w.words.trim() || !about) throw new Error('The request wasn’t understood.')
    const a = await make({ words: w.words, name: about.name === 'x' ? '' : about.name, icon: about.icon, when: about.when, workspaces: about.workspaces, use: about.may.use, route: about.route, agent: w.agent === 'codex' || w.agent === 'claude' ? w.agent : undefined, asIs: w.asIs === true }, true)
    return { id: a.id, sid: a.state.editor }
  }
  await readAutos()
  const a = automations().find(a => a.id === q?.id)
  if (!a) throw new Error('This automation is gone.')
  // What was agreed to or changed there is what was seen there.
  if ((q.do === 'agree' || q.do === 'change') && (q.was !== a.text || (q.said !== undefined && q.said !== a.instructions))) { publish(); throw new Error('It has changed in the meantime. Look at it again.') }
  switch (q.do) {
    case 'look': return
    case 'setup': await setUp(a, undefined, true); return { sid: a.state.editor }
    case 'review': await review(a, q.follow === true, true); return { sid: a.state.editor }
    case 'agree':
      if (!a.about?.ready || missing(a).length) throw new Error('It isn’t ready yet.')
      return agree(a)
    case 'on': return switchOn(a)
    case 'off': return turnOff(a)
    case 'change': {
      const about = q.about ? readAuto(JSON.stringify({ v: 1, ...q.about })) : null
      if (about === undefined) throw new Error('The request wasn’t understood.')
      return alter(a, about, typeof q.instructions === 'string' && q.instructions.trim() ? q.instructions : undefined)
    }
    case 'by': {
      const by: By = {}, b = q.by ?? {}, word = (v: unknown) => (typeof v === 'string' && /^[\w.:[\]-]+$/.test(v) ? v : undefined)
      if ('agent' in b) by.agent = b.agent === 'codex' ? 'codex' : 'claude'
      if ('model' in b) by.model = word(b.model)
      if ('effort' in b) by.effort = word(b.effort)
      if ('meet' in b) by.meet = b.meet === 'skip' ? 'skip' : undefined
      return setBy(a, by)
    }
    case 'run':
      if (standsAs(a) === 'setup' && !(q.test === true && a.about?.ready && !missing(a).length)) throw new Error('It isn’t ready yet.')
      return runNow(a, typeof q.words === 'string' ? q.words : '', q.test === true)
    case 'stop': { const run = a.state.runs.find(r => r.id === q.run); return run && stopRun(a, run) }
    case 'remove': return takeAway(a)
  }
  throw new Error('The request wasn’t understood.')
}
Object.assign(autoLink, {
  there: (host: string) => void rpc<{ shown?: unknown }>('auto.list', { host }).then(r => heardFrom(host, r?.shown), () => {}),
  here: () => { told = ''; publish() },
  heard: heardFrom,
  asked: askedFor,
} satisfies typeof autoLink)

// ------------------------------------------------------------ how one stands

export const active = (a: Automation): AutoRun | undefined => a.state.runs.find(r => r.stage === 'check' || r.stage === 'running')
/** `setup`: it isn't ready, or was never agreed to. */
export const standsAs = (a: Automation): 'setup' | 'paused' | 'on' | 'off' => (!a.about?.ready || !a.state.agreed ? 'setup' : a.state.paused ? 'paused' : a.state.on ? 'on' : 'off')
export const nextOf = (a: Automation): number | undefined => (a.host ? a.next : standsAs(a) === 'on' && a.about!.when ? Math.max(Date.now(), nextAt(a.about!.when, a.state.from ?? Date.now())) : undefined)
/** The connectors it wants that aren't there, or can't do it yet, by name. */
export function missing(a: Automation): string[] {
  const all = waysOf(a.host)
  return [...new Set((a.about?.may.use ?? []).filter(u => { const p = u.split('.'), c = all.find(x => x.id === p[0]); return !c?.can || !(p.at(-1)! in c.can) || !c.ok }).map(u => u.split('.')[0]))]
}

/** The folders it works with, or the name of one that is gone. A workspace is known by its id, and by its name where an
 *  agent wrote that. */
export function dirsOf(list: Linked[], host?: string): { dirs: Dir[]; gone?: string } {
  const dirs: Dir[] = []
  for (const w of list) {
    if (host) {
      const p = placesOf(host).find(p => p.id === w.workspace || p.name === w.workspace)
      if (w.workspace && !p) return { dirs, gone: w.workspace }
      dirs.push({ path: w.folder ?? '', change: w.change, note: w.note, name: p?.name ?? w.folder!.split('/').pop()! })
    } else if (w.workspace) {
      const p = visibleProjects().find(p => !p.roots[0]?.host && (p.id === w.workspace || p.name === w.workspace))
      if (!p) return { dirs, gone: w.workspace }
      dirs.push(...p.roots.map(r => ({ path: r.path, change: w.change, note: w.note, name: p.name })))
    } else {
      const path = w.folder!.replace(/^~(?=\/|$)/, boot.home).replace(/(.)\/+$/, '$1')
      dirs.push({ path, change: w.change, note: w.note, name: path.split('/').pop() || path })
    }
  }
  return { dirs }
}
/** Folders that hold everything, or Still's own: none that an automation is given. */
export const tooWide = (path: string): boolean => {
  const p = path.replace(/\/+$/, ''), own = ownFolder()
  return !p || /^[A-Za-z]:$/.test(p) || boot.home === p || boot.home.startsWith(p + '/') || p === own || p.startsWith(own + '/') || own.startsWith(p + '/')
}
const ownFolder = (): string => boot.runs.replace(/\/runs\/?$/, '')

// ------------------------------------------------------------ what its sessions may do

setLeave(s => {
  const c = closedTo(s)
  if (c) return { dirs: [], profile: s.kind === 'codex' ? socket => chatProfile(c.never, c.fixed, socket) : undefined }
  const x = ofRun(s)
  if (!x?.a.about) return
  const { dirs } = dirsOf(x.a.about.workspaces), ok = dirs.filter(d => !tooWide(d.path)).map(d => x.run?.by === 'test' ? { ...d, change: false } : d)
  if (!s.run) return { dirs: ok.map(d => d.path) }
  const about = x.a.about, never = [`${ownFolder()}/automations/connectors`] // where the passwords are
  return {
    dirs: [], rules: claudeRules(about, ok, caller(boot.worker), never),
    profile: s.kind === 'codex' ? socket => codexProfile(about, ok, never, socket) : undefined,
  }
})
const checks = new Map<string, string>() // a check's program, by its run at the worker: whose it is
setUses((sid, run) => {
  const x = sid ? ofRun(sess(sid)) : undefined, a = sid ? x?.a : checks.has(run) ? automation(checks.get(run)!) : undefined
  const test = (sid ? x?.run : a && active(a))?.by === 'test'
  return a && ((id, account, word) => mayUse(a.about?.may.use ?? [], id, account, word) && (!test || (sid ? 'test' : 'check')))
})

// ------------------------------------------------------------ a new one

/** `host` is another computer that is to have it. */
export interface Wish { host?: string; words: string; name?: string; icon?: string; when?: When; workspaces?: Linked[]; use?: string[]; agent?: 'claude' | 'codex'; asIs?: boolean; /** Automatic routing, and how. */ route?: string }
/** What it is called until its agent names it: the first words of what was said. */
const titled = (words: string): string => {
  const first = words.trim().split(/\n|[.!?;:](?=\s|$)/)[0].trim(), s = first.length <= 40 ? first : first.slice(0, 41).replace(/\s+\S*$/, '').replace(/[\s,–-]+$/, '') + '…'
  return s ? s[0].toUpperCase() + s.slice(1) : tr('Automation')
}

export async function make(w: Wish, behind = false): Promise<Automation> {
  if (w.host) {
    const { host, ...wish } = w, r = await rpc<{ id: string; sid?: string }>('auto.ask', { host, auto: { do: 'make', wish } }), id = `${host}/${r.id}`
    for (let i = 0; i < 50 && !automation(id); i++) await new Promise(done => setTimeout(done, 100))
    const a = automation(id)
    if (!a) throw new Error(tr('That computer didn’t say what became of it.'))
    open(a)
    if (r.sid) await goTo(r.sid)
    return a
  }
  const has = await rpc<There[]>('auto.list')
  const id = wordFor(w.words, [...has.map(x => x.id), ...projects().map(p => p.auto!.id), 'connectors', 'sessions', 'connector'])
  const about: Auto = { name: w.name?.trim() || titled(w.words), icon: w.icon ?? '', when: w.when, check: false, agent: true, route: w.route, may: { run: [], use: w.use ?? [], web: [] }, workspaces: w.workspaces ?? [], ready: !!w.asIs }
  const { path } = await rpc<{ path: string }>('auto.make', { id, note: noteFor(id) })
  await rpc('auto.write', { id, name: 'automation.json', text: writeAuto(about) })
  await rpc('auto.write', { id, name: 'instructions.md', text: w.words.trim() + '\n' })
  const g = newGroup(), p: Project = { id: uid(), name: about.name, canvas: uid(), sessions: [], open: true, auto: { id, runs: [], agent: w.agent }, roots: [{ id: uid(), path, name: id, git: null }] }
  ws.projects.push(p)
  ws.canvases[p.canvas] = { id: p.canvas, name: about.name, project: p.id, tree: g, focus: g.id }
  save()
  await readAutos()
  const a = automation(id)!
  if (!w.asIs) await setUp(a, `set up this automation together with me. ${w.name?.trim() || w.icon ? 'Its name and icon in automation.json, as far as I chose them, stay as they are. ' : ''}What I want: ${w.words}${w.route === undefined ? '' : `\n\nWith automatic routing, which automation.json has already: SETUP.md says what that is.${w.route ? ` How I want it routed: ${w.route}` : ''}`}`, behind)
  else if (!behind) open(a)
  return a
}
const noteFor = (id: string): string => setupNote(id, windows, caller(boot.worker), README, connectors().filter(c => c.about).map(c => {
  const more = Object.keys(c.has).filter(x => x !== 'me')
  return `- ${c.id}: ${c.project.name}${more.length ? ` (accounts: ${more.join(', ')})` : ''}. ${Object.entries(c.about!.can).map(([k, v]) => `\`${k}\`: ${v}`).join('; ')}`
}).join('\n'), visibleProjects().filter(p => p.roots[0] && !p.roots[0].host).map(p => `  - \`${p.id}\`: ${p.name} (${p.roots[0].path})`).join('\n'))

const READ = 'Read SETUP.md in this folder, then '
/** Opens the conversation with its agent, the one that sets it up, looks it over and changes it, with something to say
 *  where that is new. */
export async function setUp(a: Automation, say = 'look at how this automation is set up, and ask me what to change', behind = false): Promise<void> {
  const sid = a.state.editor
  if (a.host) {
    try { await goTo(sid && sess(sid) ? sid : (await tell<{ sid: string }>(a, { do: 'setup' })).sid) } catch (e) { complain(e) }
    return
  }
  if (sid && sess(sid)) { if (!behind) shows.talk(sid); return }
  await rpc('auto.make', { id: a.id, note: noteFor(a.id) }) // as this Still has it
  a.state.editor = await newSession(agentOf(a), { rootId: a.project.roots[0].id, name: tr('Editor'), quiet: behind, behind, first: READ + say })
  changed()
}
/** Has that agent hold what it does against its instructions. `follow`: those were changed, and its scripts are to follow. */
export async function review(a: Automation, follow = false, behind = false): Promise<void> {
  if (a.host) {
    try { await goTo((await tell<{ sid: string }>(a, { do: 'review', follow })).sid) } catch (e) { complain(e) }
    return
  }
  const sid = a.state.editor, say = follow ? FOLLOW : REVIEW
  if (!sid || !sess(sid)) return setUp(a, say, behind)
  if (!behind) shows.talk(sid)
  await rpc('auto.make', { id: a.id, note: noteFor(a.id) })
  await tellAgain(sid, READ + say).catch(e => { if (behind) throw e; complain(e) })
}
export const agentOf = (a: Automation): 'claude' | 'codex' => a.agent ?? a.state.agent ?? (lacking('claude') && !lacking('codex') ? 'codex' : 'claude')

/** Its page, in the canvas of its own. */
export const open = (a: Automation): void => shows.page(a)
/** How a page and a conversation come to the front. A phone has screens of its own for them. */
export const shows = {
  page: (a: Automation): void => {
    activate(a.project.canvas)
    openView({ t: 'f', root: a.project.roots[0].id, path: a.host ? `${a.id.slice(a.host.length + 1)}/automation.json` : 'automation.json', name: a.project.name, auto: a.id })
  },
  talk: (sid: string): void => openView({ t: 's', sid }),
  workspace: (p: Project): void => {
    ws.sidebar.folded = ws.sidebar.folded?.filter(x => x !== (p.roots[0]?.host ?? '')) // its computer
    activate(p.canvas)
    afterRender(() => document.querySelector(`.sess-list [data-p="${CSS.escape(p.id)}"]`)?.scrollIntoView({ block: 'nearest' }))
  },
}

// ------------------------------------------------------------ on, off, and changes

const print = (a: Automation): Promise<string> => rpc<string>('auto.print', { id: a.id, use: [...new Set((a.about?.may.use ?? []).map(u => u.split('.')[0]))] })
const complain = (e: unknown): void => toast(hear(said(e)), true)

// A connector that is called something else is the same one: who agreed to it as it was has agreed to it.
setAround(async (id, move) => {
  const same: Automation[] = []
  for (const a of automations()) if (a.state.agreed && a.about?.may.use.some(u => u.split('.')[0] === id) && await print(a).catch(() => '') === a.state.agreed) same.push(a)
  const paused = same.map(a => a.state.paused)
  await move()
  await readAutos()
  for (const [i, was] of same.entries()) { const a = automation(was.id); if (a) { a.state.agreed = await print(a); a.state.paused = paused[i] } }
  save(true)
})

/** Agrees to it as it stands, and switches it on. */
export async function turnOn(a: Automation): Promise<void> {
  try { await (a.host ? tell(a, { do: 'agree', was: a.text, said: a.instructions }) : agree(a)) } catch (e) { complain(e) }
}
async function agree(a: Automation): Promise<void> {
  a.state.agreed = await print(a)
  Object.assign(a.state, { on: true, from: Date.now(), paused: undefined, failed: undefined })
  changed()
}
/** Switches it on as it was agreed to before. Where its files have changed since, its next run says so and pauses it. */
export function switchOn(a: Automation): void {
  if (a.host) { ask(a, { do: 'on' }); return }
  if (standsAs(a) !== 'off') return
  Object.assign(a.state, { on: true, from: Date.now() })
  changed()
}
export function turnOff(a: Automation): void {
  if (a.host) { ask(a, { do: 'off' }); return }
  a.state.on = false
  a.state.runs = a.state.runs.filter(r => !(r.stage === 'waiting' && r.by === 'time'))
  changed()
}
function pause(a: Automation, why: string): void {
  if (a.state.paused === why) return
  a.state.paused = why
  if (ws.settings.notifications) void rpc('notify', { title: a.project.name, body: tr('Paused: {why}', { why: hear(why) }), sid: '' }).catch(() => {})
  changed()
}

/** Changes it by its page: what a person changes there needs no second yes, if all else is as it was agreed to. */
export async function change(a: Automation, about: Auto | null, instructions?: string): Promise<void> {
  try { await (a.host ? tell(a, { do: 'change', was: a.text, about, instructions }) : alter(a, about, instructions)) } catch (e) { complain(e) }
}
async function alter(a: Automation, about: Auto | null, instructions?: string): Promise<void> {
  try {
    const same = !!a.state.agreed && await print(a) === a.state.agreed
    if (about) await rpc('auto.write', { id: a.id, name: 'automation.json', text: writeAuto(about) })
    if (instructions !== undefined) await rpc('auto.write', { id: a.id, name: 'instructions.md', text: instructions.trim() + '\n' })
    await readAutos()
    const now = automation(a.id)
    if (same && now) now.state.agreed = await print(now)
    if (about && now) now.state.from = Date.now()
  } finally { changed() }
}
/** What it runs on, and what becomes of a run while another one is going. A key that is there without a value is unset. */
export type By = Pick<AutoState, 'agent' | 'model' | 'effort' | 'meet'>
export function setBy(a: Automation, by: By): void {
  if (a.host) { ask(a, { do: 'by', by: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v ?? null])) }); return }
  Object.assign(a.state, by)
  changed()
}

export async function removeAuto(a: Automation): Promise<void> {
  try { await (a.host ? tell(a, { do: 'remove' }) : takeAway(a)) } catch (e) { complain(e) }
}
async function takeAway(a: Automation): Promise<void> {
  a.state.on = false
  a.state.runs = a.state.runs.filter(r => r.stage !== 'waiting')
  const live = a.project.sessions.filter(isLive), runs = a.project.sessions.flatMap(sid => sess(sid)?.runs.map(r => r.id) ?? [])
  await gone(live)
  await rpc('auto.remove', { id: a.id })
  dropProject(a.project)
  await rpc('run.delete', { ids: runs }).catch(() => {})
  void readAutos()
  publish()
}
// ------------------------------------------------------------ runs

/** Runs it by hand, or as a test, with a few words more if there are any. */
/** Whether words said for one run reach it: an agent reads any, a script only those it asks for. */
export const takesWords = (a: Automation): boolean => !a.about || a.about.agent || !!a.about.words
export function runNow(a: Automation, words = '', test = false): void {
  if (a.host) { ask(a, { do: 'run', words, test }); return }
  const run: AutoRun = { id: uid().toLowerCase(), at: Date.now(), by: test ? 'test' : 'hand', words: words.trim() || undefined, stage: 'waiting' }
  a.state.runs.push(run)
  changed()
  void tick()
}
export async function stopRun(a: Automation, run: AutoRun): Promise<void> {
  if (run.stage === 'over') return
  if (a.host) { ask(a, { do: 'stop', run: run.id }); return }
  const sid = run.sid
  over(a, run, 'stopped', '')
  if (sid) await gone([sid].filter(isLive))
}

const worked = new Set<string>(), still = new Map<string, number>() // runs whose agent was seen at work, and since when one rests
let ticking = false, last = 0
/** Looks what is due, starts what can start, and ends what is done. Every few seconds; out of sight, once a minute. */
export async function tick(): Promise<void> {
  if (ticking || boot.web) return
  ticking = true
  const now = Date.now(), since = last ? Math.min(now - last, 60e3) : 0
  last = now
  try {
    if (automations().some(a => a.state.editor && isLive(a.state.editor))) await readAutos() // what its agent has written shows, here and elsewhere
    for (const a of automations()) {
      for (const run of a.state.runs) if (run.stage === 'running') await watch(a, run, since)
      if (standsAs(a) === 'on' && a.about!.when && isDue(a.about!.when, a.state.from ?? now, now)) {
        a.state.from = now
        const going = a.state.runs.filter(r => r.stage !== 'over')
        if (!going.some(r => r.stage === 'waiting' && r.by === 'time') && !(going.length && a.state.meet === 'skip')) a.state.runs.push({ id: uid().toLowerCase(), at: now, by: 'time', stage: 'waiting' })
        save()
      }
      tidy(a, now)
    }
    for (const a of automations()) {
      const run = a.state.runs.find(r => r.stage === 'waiting')
      if (!run || active(a) || settling.has(a.id) || automations().filter(active).length >= MOST) continue
      if (run.by === 'time' && (standsAs(a) !== 'on' || (a.about!.agent && spare(agentOf(a))))) continue
      const mine = dirsOf(a.about?.workspaces ?? []).dirs.filter(d => d.change).map(d => d.path)
      if (automations().some(b => active(b) && dirsOf(b.about?.workspaces ?? []).dirs.some(d => d.change && mine.some(p => p === d.path || p.startsWith(d.path + '/') || d.path.startsWith(p + '/'))))) continue
      run.stage = 'check'
      run.began = now
      changed()
      void begin(a.id, run.id).catch(e => { const x = automation(a.id), r = x?.state.runs.find(r => r.id === run.id); if (x && r) over(x, r, 'failed', said(e)) })
    }
  } finally { ticking = false; publish() }
}

/** Whether what is left of an agent's limits is kept for its person: a run by time waits then. */
export function spare(agent: Agent): boolean {
  const u = agent === 'claude' ? ws.usage : agent === 'codex' ? ws.codexUsage : undefined
  return [u?.session, u?.week].some(w => !!w && w.resets > Date.now() && w.pct >= 80)
}

async function begin(id: string, runId: string): Promise<void> {
  await readAutos()
  const a = automation(id), run = a?.state.runs.find(r => r.id === runId)
  if (!a || !run || run.stage !== 'check') return
  if (!a.about) throw new Error('Its automation.json can’t be read.')
  if (run.by !== 'test' && await print(a) !== a.state.agreed) {
    pause(a, 'Its files have changed.')
    throw new Error('Its files have changed.')
  }
  const { dirs, gone: lost } = dirsOf(a.about.workspaces), wide = dirs.find(d => tooWide(d.path))
  if (lost || wide) {
    const why = lost ? 'A workspace it works with is gone.' : 'It can’t be given a folder that holds everything.'
    pause(a, why)
    throw new Error(why)
  }
  await rpc('auto.state', { id })
  await rpc('auto.begin', { id, run: runId, input: '' })
  let found = '', did = ''
  if (a.about.check) {
    const file = `${a.path}/runs/${runId}/found.txt`
    const argv = windows
      ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference="Stop"; $LASTEXITCODE=0; & ./check.ps1 | Out-File -Encoding utf8 $env:STILL_FOUND; exit $LASTEXITCODE']
      : ['/bin/sh', '-c', 'exec ./check > "$STILL_FOUND" 2> "$STILL_FOUND.err"']
    const code = await runAlone(argv, a.path, { STILL_FOUND: file, STILL_DID: `${a.path}/runs/${runId}/did.txt`, STILL_WORDS: run.words ?? '', STILL_TEST: run.by === 'test' ? '1' : '', ...Object.fromEntries(dirs.map((d, i) => [`STILL_WORKSPACE_${i + 1}`, d.path])) }, a.about.agent ? CHECK : WORK, at => { checks.set(at, id) })
    const text = async (p: string) => (await rpc<{ text?: string }>('fs.read', { path: p, max: 200_000 }).catch(() => null))?.text?.replace(/^\uFEFF/, '').trim() ?? ''
    found = await text(file)
    did = (await text(`${a.path}/runs/${runId}/did.txt`)).replace(/\s+/g, ' ').slice(0, 400)
    a.state.checked = Date.now()
    if ((run.stage as string) === 'over') return // stopped meanwhile
    if (code) throw new Error(code === 124 ? (a.about.agent ? 'Its check took longer than a minute.' : 'Its script took longer than 10 minutes.') : (await text(file + '.err')).split('\n').pop() || (a.about.agent ? 'Its check failed.' : 'Its script failed.'))
    if (!found && did && a.about.agent) { over(a, run, 'done', did); return } // the script did it all this time
    if (!found && run.by === 'time') { // nothing to do: no run, and no row in the history
      a.state.runs = a.state.runs.filter(r => r !== run)
      a.state.failed = undefined
      changed()
      return
    }
    if (!a.about.agent) { over(a, run, found ? 'done' : 'nothing', found.replace(/\s+/g, ' ').slice(0, 400) || tr('There was nothing to do.')); return } // a script is all of it
    if (!found && run.by === 'hand' && !run.words) { over(a, run, 'nothing', tr('There was nothing to do.')); return }
  }
  const ways = await Promise.all(a.about.may.use.map(async use => {
    if (use.startsWith(STILL + '.')) return { use, what: CAN[use.split('.').at(-1)!], readme: README }
    const c = connectors().find(c => c.id === use.split('.')[0])
    return { use, what: c?.about?.can[use.split('.').at(-1)!], readme: c && (await rpc<{ text?: string }>('fs.read', { path: `${c.project.roots[0].path}/README.md`, max: 6000 }).catch(() => null))?.text }
  }))
  const agent = agentOf(a), prompt = runPrompt(a.about, a.instructions, { by: run.by, words: run.words, found }, runId, run.by === 'test' ? dirs.map(d => ({ ...d, change: false })) : dirs, caller(boot.worker), ways)
  await rpc('auto.begin', { id, run: runId, input: prompt })
  const s: Session = { id: uid(), project: a.project.id, root: a.project.roots[0].id, kind: agent, name: a.about.name, cwd: a.path, created: Date.now(), runs: [], named: true, run: runId, model: a.state.model, effort: a.state.effort,
    claudeId: agent === 'claude' ? uuid() : undefined }
  ws.sessions[s.id] = s
  a.project.sessions.push(s.id)
  run.sid = s.id
  run.stage = 'running'
  rt(s.id).first = prompt
  changed()
  if (!await start(s.id, 'new')) throw new Error(lastRun(s)?.error || 'It didn’t start.')
}

/** Looks after a run whose agent is on, or was. */
async function watch(a: Automation, run: AutoRun, since: number): Promise<void> {
  const sid = run.sid ?? '', s = sess(sid)
  if (!s) { over(a, run, 'stopped', ''); return }
  const r = rt(sid)
  if (r.state === 'starting' || r.state === 'none') return
  if (isLive(sid)) {
    if (isWorking(sid)) {
      worked.add(run.id)
      still.delete(run.id)
      run.spent = (run.spent ?? 0) + since
      if (run.spent > LIMIT) { over(a, run, 'failed', 'It took longer than 30 minutes.'); await gone([sid]) }
      return
    }
    if (!isIdle(sid)) { // it asks, or hasn't said where it is
      still.delete(run.id)
      // A question that comes before its agent says anything, as whether to trust a folder.
      const t = terms.get(sid)
      if (!r.attn && t && Date.now() - (run.began ?? 0) > 5000 && readMenu(t.term, s.kind)) { raise(sid, 'question', tr('Needs input')); changed() }
      return
    }
    const at = still.get(run.id) ?? Date.now()
    still.set(run.id, at)
    if (Date.now() - at < (worked.has(run.id) ? 4000 : 60_000)) return
  }
  const text = (await rpc<{ text?: string }>('fs.read', { path: `${a.path}/runs/${run.id}/result.json`, max: 100_000 }).catch(() => null))?.text
  if ((run.stage as string) === 'over') return
  const said = readResult(text), ended = lastRun(s)
  if (said) over(a, run, said.outcome, said.summary)
  else if (isLive(sid) && worked.has(run.id)) over(a, run, 'done', '')
  else over(a, run, 'failed', ended?.error || 'Its agent ended before it was done.')
  if (isLive(sid)) await gone([sid])
}

function over(a: Automation, run: AutoRun, outcome: NonNullable<AutoRun['outcome']>, summary: string): void {
  if (run.stage === 'over') return
  const early = run.stage === 'waiting'
  Object.assign(run, { stage: 'over', ended: Date.now(), outcome, summary: summary || undefined })
  worked.delete(run.id)
  still.delete(run.id)
  if ((outcome === 'failed' || outcome === 'stopped') && !early) void putBack(a, run.sid)
  if (outcome === 'failed' && run.by !== 'test') {
    const f = a.state.failed = [...a.state.failed ?? [], Date.now()]
    if (ws.settings.notifications) void rpc('notify', { title: a.project.name, body: tr('Failed: {why}', { why: hear(summary) }), sid: run.sid ?? '' }).catch(() => {})
    // Three in a row, over an hour at least: a train in a tunnel doesn't count as three.
    if (f.length >= 3 && f.at(-1)! - f[0] > 3600e3) pause(a, 'It failed three times in a row.')
  } else if (outcome !== 'stopped') a.state.failed = undefined
  changed()
}

/** What a run came to nothing with is forgotten, once its agent is gone, so the next one finds the same again. */
const settling = new Set<string>()
async function putBack(a: Automation, sid = ''): Promise<void> {
  settling.add(a.id)
  try {
    for (let i = 0; i < 100 && isLive(sid); i++) await new Promise(done => setTimeout(done, 100))
    await rpc('auto.state', { id: a.id, back: true }).catch(() => {})
  } finally { settling.delete(a.id) }
}

/** History is kept for a week. */
function tidy(a: Automation, now: number): void {
  const old = a.state.runs.filter(r => r.stage === 'over' && now - (r.ended ?? r.at) > WEEK && !(r.sid && isLive(r.sid)))
  if (!old.length) return
  const ids = old.flatMap(r => (r.sid && sess(r.sid)?.runs.map(x => x.id)) || [])
  for (const r of old) if (r.sid) forget(r.sid)
  a.state.runs = a.state.runs.filter(r => !old.includes(r))
  void rpc('run.delete', { ids }).catch(() => {})
  void rpc('auto.clear', { id: a.id, keep: a.state.runs.map(r => r.id) }).catch(() => {})
  changed()
}

/** Once Still is up and what it closed on is back: what was cut off before its agent began waits its turn again. */
export async function startAutos(): Promise<void> {
  if (boot.web) return
  await Promise.all([readAutos(), readConnectors()])
  ready = true
  for (const a of automations()) for (const r of a.state.runs) if (r.stage === 'check') { r.stage = 'waiting'; await rpc('auto.state', { id: a.id, back: true }).catch(() => {}) }
  setInterval(() => void tick(), 5000)
  void tick()
}
