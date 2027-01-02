// Automations: work that an agent does by itself, when it is time or when it is asked to. Here is what sets them off, what
// waits, and when a run is over; auto.ts decides what can be decided from texts and times, autopage.ts draws them, and
// the native side keeps their folders (native/Automations.swift, desktop/automations.go). Each is a project that the
// lists of workspaces leave out (`Project.auto`), its runs and the conversation it was set up in are its sessions.
//
// Those of one's other computers are here too, with a `host`. They are kept, run and changed by the Still there: it says
// what it has each time that changes (`publish`), and what is done to one here is asked of it (`tell`, `askedFor`).

import { afterRender, alone, uuid, type AutoRun, type AutoState, type Agent, type Project, type Seen, type Session, invalidate, isIdle, isLive, isAdmin, isWorking, kept, lastRun, online, rt, save, sess, uid, visibleProjects, ws } from './store'
import { activate, dropProject, forget, lacking, newSession, openView, raise, runAlone, setGoesOn, setLeave, start } from './actions'
import { type Auto, type Change, type Dir, type Linked, type Quiet, type Watch, FOLLOW, chatProfile, claudeRules, codexProfile, dueAt, MISSED, mayUse, nextAt, quiet, readAuto, readResult, runPrompt, setupNote, timed, tooWide as wide, watches, writeAuto } from './auto'
import { boot, rpc, windows } from './bridge'
import { autoLink } from './connect'
import { caller, wordFor } from './connector'
import { closed as closedTo, connectors, gone, readConnectors, setAround, setUses, standsAs as connectorStands, unmoved } from './connectors'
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
export const waysOf = (host?: string): Way[] => (host ? far.get(host)?.ways ?? [] : [{ id: STILL, name: 'Still', can: CAN, ok: true }, ...connectors().map(c => ({ id: c.id, name: c.project.name, icon: c.icon, can: c.about?.can, ok: connectorStands(c) === 'ready' }))])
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
      autos: all.map(a => ({ id: a.id, name: a.project.name, path: a.path, about: a.text, instructions: a.instructions, next: soon(nextOf(a)), spare: spare(agentOf(a)), agent: agentOf(a), state: { ...a.state, agreed: a.state.agreed && 'yes', runs: a.state.runs.slice(-RUNS).map(({ as: _, worker: __, files: ___, ...run }) => run) } })),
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
    const w = q.wish ?? {}, about = readAuto(JSON.stringify({ v: 1, name: typeof w.name === 'string' && w.name.trim() ? w.name : 'x', icon: w.icon, workspaces: w.workspaces ?? [], may: { run: [], use: w.use ?? [], web: [] } }))
    if (typeof w.words !== 'string' || !w.words.trim() || !about) throw new Error('The request wasn’t understood.')
    const a = await make({ words: w.words, name: about.name === 'x' ? '' : about.name, icon: about.icon, when: typeof w.when === 'string' ? w.when.slice(0, 1000) : '', workspaces: about.workspaces, use: about.may.use, agent: w.agent === 'codex' || w.agent === 'claude' ? w.agent : undefined }, true)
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
    case 'follow': await follow(a, true); return { sid: a.state.editor }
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
      if ('meet' in b) by.meet = b.meet === 'wait' || b.meet === 'together' ? b.meet : undefined
      if ('missed' in b) by.missed = b.missed === 'once' ? 'once' : undefined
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

/** Its runs that go on just now: one, unless they may run together. */
export const going = (a: Automation): AutoRun[] => a.state.runs.filter(r => r.stage === 'check' || r.stage === 'running')
export const active = (a: Automation): AutoRun | undefined => going(a)[0]
/** `setup`: it isn't ready, or was never agreed to. */
export const standsAs = (a: Automation): 'setup' | 'paused' | 'on' | 'off' => (!a.about?.ready || !a.state.agreed ? 'setup' : a.state.paused ? 'paused' : a.state.on ? 'on' : 'off')
export const nextOf = (a: Automation): number | undefined => (a.host ? a.next : standsAs(a) === 'on' && timed(a.about!.when) ? Math.max(Date.now(), nextAt(timed(a.about!.when)!, a.state.from ?? Date.now())) : undefined)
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
/** What a run gets: those, and the folder it watches, to look at, where that isn't in one of them. */
function given(about: Auto): { dirs: Dir[]; gone?: string; watched?: string } {
  const w = watches(about.when), all = dirsOf(about.workspaces)
  if (!w) return all
  const [d] = dirsOf([{ folder: w.folder, change: false, note: 'The folder whose files set this automation off.' }]).dirs
  return { ...all, dirs: all.dirs.some(x => d.path === x.path || d.path.startsWith(x.path + '/')) ? all.dirs : [...all.dirs, d], watched: d.path }
}
/** As far as its spelling tells: where it really is, a run looks itself. */
export const tooWide = (path: string): boolean => wide(path, boot.home, ownFolder())
const ownFolder = (): string => boot.runs.replace(/\/runs\/?$/, '')

// ------------------------------------------------------------ what its sessions may do

setLeave(s => {
  const c = closedTo(s)
  if (c) return { dirs: [], bare: true, profile: s.kind === 'codex' ? socket => chatProfile(c.never, c.fixed, socket) : undefined }
  const x = ofRun(s), about = x?.run?.as?.about ?? x?.a.about
  if (!x || !about) return
  const ok = x.run?.as?.dirs ?? given(about).dirs.filter(d => !tooWide(d.path)).map(d => x.run?.by === 'test' ? { ...d, change: false } : d)
  if (!s.run) return { dirs: ok.map(d => d.path) }
  const never = [`${ownFolder()}/connectors`] // where the passwords are
  return {
    dirs: [], rules: claudeRules(about, ok, caller(boot.worker), never),
    profile: s.kind === 'codex' ? socket => codexProfile(about, ok, never, socket) : undefined,
  }
})
/** Runs of which it is being saved just now that they do something: whatever else they ask for waits for it. */
const noting = new Map<string, Promise<boolean>>()
/** Whose check it is, by its id at the worker. */
const ofCheck = (worker: string): { a: Automation; run?: AutoRun } | undefined => {
  for (const p of projects()) { const run = p.auto!.runs.find(r => r.worker === worker); if (run) return { a: made(p), run } }
}
setUses((sid, worker) => {
  const x = sid ? ofRun(sess(sid)) : ofCheck(worker)
  if (!x) return
  const { a, run } = x, on = run?.stage === (sid ? 'running' : 'check'), as = on ? run!.as : undefined, use = (as?.about ?? a.about)?.may.use ?? [], test = run?.by === 'test'
  return {
    key: on ? run!.id : '',
    may: (id, account, word) => (on || !!sid) && mayUse(use, id, account, word) && (!test || (sid ? 'test' : 'check')),
    // Looked at before each thing that is done: an agent may be changing it, or a connector's program, just now.
    before: async changes => {
      if (!on) { // its person goes on with one that is over, or talks to its Editor
        if (sid && !sess(sid)?.run) return
        return sid && (test || a.state.agreed && await print(a).catch(() => '') === a.state.agreed) ? undefined : 'Its files have changed. Ask the person to look at the automation’s page in Still and turn it on again.'
      }
      if (!as || await print(a, as.about).catch(() => '') !== as.print) return 'Its files have changed since this run began, so Still does nothing more for it.'
      // On the disk before it is done: whether it was is not always known afterwards.
      if (changes && !run!.acted) {
        if (!noting.has(run!.id)) noting.set(run!.id, (async () => { run!.acted = Date.now(); const ok = await kept(); if (!ok) run!.acted = undefined; return ok })().finally(() => noting.delete(run!.id)))
      }
      if (changes && noting.has(run!.id) && !await noting.get(run!.id)) return 'Still couldn’t save that this is about to be done, so it wasn’t.'
      if ((run!.stage as string) === 'over') return 'This run was stopped.'
    },
  }
})

// ------------------------------------------------------------ a new one

/** `host` is another computer that is to have it. `when` is in the person's words: its agent makes a time of it. */
export interface Wish { host?: string; words: string; name?: string; icon?: string; when?: string; workspaces?: Linked[]; use?: string[]; agent?: 'claude' | 'codex' }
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
  const id = wordFor(w.name?.trim() || w.words, [...has.map(x => x.id), ...projects().map(p => p.auto!.id)], 'automation')
  const about: Auto = { name: w.name?.trim() || titled(w.words), icon: w.icon ?? '', check: false, agent: true, may: { run: [], use: w.use ?? [], web: [] }, workspaces: w.workspaces ?? [], ready: false }
  const { path } = await rpc<{ path: string }>('auto.make', { id, note: noteFor(id) })
  await rpc('auto.write', { id, name: 'automation.json', text: writeAuto(about) })
  await rpc('auto.write', { id, name: 'instructions.md', text: w.words.trim() + '\n' })
  const g = newGroup(), p: Project = { id: uid(), name: about.name, canvas: uid(), sessions: [], open: true, auto: { id, runs: [], agent: w.agent }, roots: [{ id: uid(), path, name: id, git: null }] }
  ws.projects.push(p)
  ws.canvases[p.canvas] = { id: p.canvas, name: about.name, project: p.id, tree: g, focus: g.id }
  save()
  await readAutos()
  const a = automation(id)!
  await setUp(a, `set up this automation together with me. ${w.name?.trim() || w.icon ? 'Its name and icon in automation.json, as far as I chose them, stay as they are. ' : ''}What I want: ${w.words}\n\n${w.when?.trim() ? `When it is to run: ${w.when.trim()}` : 'I left open when it is to run: on demand, unless what I want says otherwise.'}`, behind)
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
/** Has that agent bring its scripts in line with the instructions, which its person has changed. */
export async function follow(a: Automation, behind = false): Promise<void> {
  if (a.host) {
    try { await goTo((await tell<{ sid: string }>(a, { do: 'follow' })).sid) } catch (e) { complain(e) }
    return
  }
  const sid = a.state.editor
  if (!sid || !sess(sid)) return setUp(a, FOLLOW, behind)
  if (!behind) shows.talk(sid)
  await rpc('auto.make', { id: a.id, note: noteFor(a.id) })
  await tellAgain(sid, READ + FOLLOW).catch(e => { if (behind) throw e; complain(e) })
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

/** The fingerprint of its files and of the connectors it uses. `rest` leaves out what its page writes. */
const print = (a: Automation, about = a.about, rest = false): Promise<string> => rpc<string>('auto.print', { id: a.id, use: [...new Set((about?.may.use ?? []).map(u => u.split('.')[0]))], rest })
/** One as its files are now, with the fingerprint of just that. */
async function exactly(id: string): Promise<{ a: Automation; now: string }> {
  await readAutos()
  const a = automation(id), now = a && await print(a)
  await readAutos()
  const b = automation(id)
  if (!a || !b || a.text !== b.text || a.instructions !== b.instructions) throw new Error('Its files have changed.')
  return { a: b, now: now! }
}
const complain = (e: unknown): void => toast(hear(said(e)), true)

// A connector that is called something else is the same one: who agreed to it as it was has agreed to it.
const usesIt = (a: Automation, id: string): boolean => !!a.about?.may.use.some(u => u.split('.')[0] === id)
setAround(id => automations().some(a => usesIt(a, id) && (active(a) || a.state.editor && isWorking(a.state.editor))), async (id, move) => {
  const same: Automation[] = []
  for (const a of automations()) if (a.state.agreed && usesIt(a, id) && await print(a).catch(() => '') === a.state.agreed) same.push(a)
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
  const { a: b, now } = await exactly(a.id)
  if (b.text !== a.text || b.instructions !== a.instructions) throw new Error('It has changed in the meantime. Look at it again.')
  a.state.agreed = now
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
  a.state.runs = a.state.runs.filter(r => !(r.stage === 'waiting' && byItself(r)))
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
    // A yes stays only if nothing but this changed: its agent may be at its scripts just now.
    const same = !!a.state.agreed && await print(a) === a.state.agreed, rest = await print(a, a.about, true), on = going(a).filter(r => r.as && r.as.print === a.state.agreed)
    if (about) await rpc('auto.write', { id: a.id, name: 'automation.json', text: writeAuto(about) })
    if (instructions !== undefined) await rpc('auto.write', { id: a.id, name: 'instructions.md', text: instructions.trim() + '\n' })
    await readAutos()
    const now = automation(a.id)
    if (now && (about || same)) {
      const all = await print(now), each = await Promise.all(on.map(r => print(now, r.as?.about)))
      if (same && now.text === (about ? writeAuto(about) : a.text) && now.instructions.trim() === (instructions ?? a.instructions).trim() && await print(now, a.about, true) === rest) {
        now.state.agreed = all
        on.forEach((r, i) => { if (r.as) r.as.print = each[i] })
      }
    }
    if (about && now && JSON.stringify(about.when) !== JSON.stringify(a.about?.when)) Object.assign(now.state, { from: Date.now(), owed: undefined, lost: undefined })
  } finally { changed() }
}
/** What it runs on, and what becomes of a run while another one is going. A key that is there without a value is unset. */
export type By = Pick<AutoState, 'agent' | 'model' | 'effort' | 'meet' | 'missed'>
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
  for (const run of going(a)) await stopRun(a, run)
  for (let i = 0; i < 120 && settling.has(a.id); i++) await new Promise(done => setTimeout(done, 100))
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
  const { sid, worker } = run
  over(a, run, 'stopped', '')
  await Promise.all([worker && rpc('run.signal', { id: worker, sig: 9 }).catch(() => {}), rpc('connector.stop', { key: run.id }).catch(() => {}), sid && gone([sid].filter(isLive))])
}

/** Set off by its time or by files, with nobody asking for it. */
const byItself = (r: AutoRun): boolean => r.by === 'time' || r.by === 'files'

// ------------------------------------------------------------ the folder one watches

interface Look { away?: 'gone' | 'denied'; changes?: [string, Change['how'], string][]; newest?: string[]; ms?: number }
/** What is known of each between two looks: when the next one is due, what has to come to rest, and how many runs in a row
 *  were set off by what came while the one before was going. */
const looks = new Map<string, { next: number; wait?: Quiet; busy?: Promise<Look>; after?: boolean; chain: number }>()
const looksOf = (id: string) => looks.get(id) ?? looks.set(id, { next: 0, chain: 0 }).get(id)!
/** One look at a time, as each writes down what it saw. Turned on anew, or for another folder, what is there is known. */
function lookIn(a: Automation, w: Watch, take: Record<string, string | null> = {}): Promise<Look> {
  const s = looksOf(a.id), args = { id: a.id, ...w, folder: dirsOf([{ folder: w.folder, change: false }]).dirs[0].path, key: `${a.state.from ?? 0} ${JSON.stringify(w)}`, take }
  return s.busy = (s.busy ?? Promise.resolve()).catch(() => {}).then(() => rpc<Look>('auto.files', args))
}
const merged = (a: Seen[] = [], b: Seen[] = []): Seen[] => [...new Map([...a, ...b].map(f => [f.path, { path: f.path, how: f.how }])).values()]
const asNow = (files: Seen[]): Record<string, null> => Object.fromEntries(files.map(f => [f.path, null]))

/** Looks into the folder of one that is on, and has it run for what is new there. Not while a run goes: what that does to
 *  the files it was given is its own doing, and whatever else comes meanwhile is found afterwards. */
async function watchFolder(id: string): Promise<void> {
  const s = looksOf(id), may = (): { a: Automation; w: Watch } | undefined => {
    const a = automation(id), w = a && standsAs(a) === 'on' && watches(a.about!.when)
    return a && w && !going(a).length && !settling.has(id) ? { a, w } : undefined
  }
  const x = may(), from = x?.a.state.from
  if (!x || Date.now() < s.next) return
  s.next = Infinity
  let ms = 0
  try {
    if (tooWide(dirsOf([{ folder: x.w.folder, change: false }]).dirs[0].path)) { pause(x.a, 'It can’t be given a folder that holds everything.'); return }
    const r = await lookIn(x.a, x.w), now = may()
    ms = r.ms ?? 0
    if (!now || now.a.state.from !== from) return
    const { a, w } = now
    if (a.state.lost !== r.away) { a.state.lost = r.away; changed() }
    if (r.away) { s.wait = undefined; return }
    const { wait, due } = quiet(s.wait, r.changes!.map(([path, how, mark]) => ({ path, how, mark })), Date.now())
    if (s.after) { s.after = false; s.chain = r.changes!.length ? s.chain + 1 : 0 }
    s.wait = wait
    if (!due.length) return
    if (s.chain >= 10) { s.chain = 0; pause(a, 'Ten runs in a row were set off by files that came while the one before was running, so it may be setting itself off.'); return }
    const waits = a.state.runs.find(r => r.stage === 'waiting' && r.by === 'files')
    if (waits) waits.files = merged(waits.files, due)
    else a.state.runs.push({ id: uid().toLowerCase(), at: Date.now(), by: 'files', stage: 'waiting', files: merged(a.state.owed, due) })
    a.state.owed = undefined
    changed()
    // Saved first: cut off in between, they are found twice rather than never.
    if (await kept()) await lookIn(a, w, Object.fromEntries(due.map(c => [c.path, c.mark])))
  } catch (e) {
    const a = automation(id)
    if (a && standsAs(a) === 'on' && a.state.from === from) pause(a, said(e))
  } finally { s.next = Date.now() + Math.min(60e3, Math.max(4e3, ms * 100)) } // a hundredth of the time at most
  void tick()
}
/** The files of a run that somebody asked for: what has come and was not looked after, or for a test, if there is none, the
 *  newest ones. */
async function filesFor(a: Automation, run: AutoRun, w: Watch): Promise<Seen[]> {
  const r = await lookIn(a, w), test = run.by === 'test', now = merged(a.state.owed, r.changes?.map(([path, how]) => ({ path, how })))
  if (test) return now.length ? now : (r.newest ?? []).map(path => ({ path, how: 'new' }))
  a.state.owed = undefined
  looksOf(a.id).wait = undefined
  if (r.changes?.length) await lookIn(a, w, Object.fromEntries(r.changes.map(([path, , mark]) => [path, mark])))
  return now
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
      const when = standsAs(a) === 'on' ? a.about!.when : undefined, due = timed(when) ? dueAt(timed(when)!, a.state.from ?? now, now) : undefined
      if (due) {
        a.state.from = now
        const has = a.state.runs.filter(r => r.stage !== 'over'), missed = a.state.missed !== 'once' && now - due > MISSED
        if (!missed && !has.some(r => r.stage === 'waiting' && r.by === 'time') && !(has.length && a.state.meet !== 'wait' && a.state.meet !== 'together')) a.state.runs.push({ id: uid().toLowerCase(), at: now, by: 'time', stage: 'waiting' })
        save()
      }
      if (watches(when)) void watchFolder(a.id)
      tidy(a, now)
    }
    for (const a of automations()) for (const run of a.state.runs.filter(r => r.stage === 'waiting')) {
      const others = going(a)
      if (settling.has(a.id) || automations().flatMap(going).length >= MOST) continue
      // Together, if their person wants that. A test is always alone, and so is a check before an agent: two would find the same.
      if (others.length && (a.state.meet !== 'together' || !!watches(a.about?.when) || run.by === 'test' || others.some(r => r.by === 'test' || (r.stage === 'check' && a.about?.agent)))) continue
      if (byItself(run) && (standsAs(a) !== 'on' || (a.about!.agent && spare(agentOf(a))))) continue
      const mine = dirsOf(a.about?.workspaces ?? []).dirs.filter(d => d.change).map(d => d.path)
      if (automations().some(b => b.id !== a.id && active(b) && dirsOf(b.about?.workspaces ?? []).dirs.some(d => d.change && mine.some(p => p === d.path || p.startsWith(d.path + '/') || d.path.startsWith(p + '/'))))) continue
      run.stage = 'check'
      run.began = now
      if (others.length) for (const r of [run, ...others]) r.beside = true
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
  await unmoved()
  const first = automation(id), run = first?.state.runs.find(r => r.id === runId), on = () => run?.stage === 'check' // it may be stopped at any moment
  if (!first || !run || !on()) return
  const { a, now } = await exactly(id)
  if (!a.about) throw new Error('Its automation.json can’t be read.')
  if (run.by !== 'test' && now !== a.state.agreed) {
    pause(a, 'Its files have changed.')
    throw new Error('Its files have changed.')
  }
  const { dirs: named, gone: lost, watched } = given(a.about), w = watches(a.about.when), at = await rpc<(string | null)[]>('auto.real', { paths: [boot.home, ownFolder(), ...named.map(d => d.path), ...(watched ? [watched] : [])] })
  const dirs = named.map((d, i): Dir => ({ ...d, path: at[i + 2] ?? '', change: d.change && run.by !== 'test' }))
  const base = watched && at.at(-1)
  if (watched && !base) throw new Error('The folder it watches isn’t there.')
  const why = lost || dirs.some(d => !d.path) ? 'A workspace it works with is gone.' : dirs.some(d => wide(d.path, at[0] ?? boot.home, at[1] ?? ownFolder())) ? 'It can’t be given a folder that holds everything.' : ''
  if (why) {
    pause(a, why)
    throw new Error(why)
  }
  if (!on()) return
  if (w && !run.files) run.files = await filesFor(a, run, w)
  if (!on()) return
  const files = run.files?.map(f => `${f.how}\t${base}/${f.path}`)
  run.as = { about: a.about, dirs, print: now }
  if (!run.beside) await rpc('auto.state', { id, run: runId })
  await rpc('auto.begin', { id, run: runId, input: '', files: w && (files ?? []).map(f => f + '\n').join('') })
  if (!on()) return
  let found = '', did = ''
  if (a.about.check) {
    const file = `${a.path}/runs/${runId}/found.txt`
    const argv = windows
      ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference="Stop"; $LASTEXITCODE=0; try { & ./check.ps1 | Out-File -Encoding utf8 $env:STILL_FOUND } catch { "$_" | Out-File -Encoding utf8 "$env:STILL_FOUND.err"; exit 1 }; exit $LASTEXITCODE']
      : ['/bin/sh', '-c', 'exec ./check > "$STILL_FOUND" 2> "$STILL_FOUND.err"']
    run.worker = uid()
    if (!await kept()) throw new Error('Still couldn’t save that it starts, so it didn’t.')
    if (!on()) return
    const code = await runAlone(run.worker, argv, a.path, { STILL_FOUND: file, STILL_DID: `${a.path}/runs/${runId}/did.txt`, STILL_WORDS: run.words ?? '', ...(w && { STILL_FILES: `${a.path}/runs/${runId}/files.txt` }), STILL_TEST: run.by === 'test' ? '1' : '', ...Object.fromEntries(dirs.map((d, i) => [`STILL_WORKSPACE_${i + 1}`, d.path])) }, a.about.agent ? CHECK : WORK, on)
    const text = async (p: string) => (await rpc<{ text?: string }>('fs.read', { path: p, max: 200_000 }).catch(() => null))?.text?.replace(/^\uFEFF/, '').trim() ?? ''
    found = await text(file)
    did = (await text(`${a.path}/runs/${runId}/did.txt`)).replace(/\s+/g, ' ').slice(0, 400)
    if (!on()) return
    if (code) throw new Error(code === 124 ? (a.about.agent ? 'Its check took longer than a minute.' : 'Its script took longer than 10 minutes.') : (await text(file + '.err')).split('\n').pop() || (a.about.agent ? 'Its check failed.' : 'Its script failed.'))
    if (!found && did && a.about.agent) { over(a, run, 'done', did); return } // the script did it all this time
    if (!found && byItself(run)) { // nothing to do: no run, and no row in the history
      a.state.runs = a.state.runs.filter(r => r !== run)
      a.state.failed = undefined
      changed()
      if (run.files) { run.stage = 'over'; await settle(a, run) }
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
  const agent = agentOf(a), prompt = runPrompt(a.about, a.instructions, { by: run.by, words: run.words, found, files: a.about.check ? undefined : files }, runId, dirs, caller(boot.worker), ways)
  await rpc('auto.begin', { id, run: runId, input: prompt })
  if (!on()) return
  const s: Session = { id: uid(), project: a.project.id, root: a.project.roots[0].id, kind: agent, name: a.about.name, cwd: a.path, created: Date.now(), runs: [], named: true, run: runId, model: a.state.model, effort: a.state.effort,
    claudeId: agent === 'claude' ? uuid() : undefined }
  ws.sessions[s.id] = s
  a.project.sessions.push(s.id)
  run.sid = s.id
  run.stage = 'running'
  rt(s.id).first = prompt
  changed()
  if (!await kept()) throw new Error('Still couldn’t save that it starts, so it didn’t.')
  if ((run.stage as string) === 'over') return
  const began = await start(s.id, 'new')
  if ((run.stage as string) === 'over') { await gone([s.id].filter(isLive)); return } // stopped as it started
  if (!began) throw new Error(lastRun(s)?.error || 'It didn’t start.')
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
      if (!r.attn && (run.spent = (run.spent ?? 0) + since) > LIMIT) { over(a, run, 'failed', 'It took longer than 30 minutes.'); await gone([sid]); return } // it asks nothing, and never says that it is done
      if (!r.attn && t && Date.now() - (run.began ?? 0) > 5000 && readMenu(t.term, s.kind)) { raise(sid, 'question', tr('Needs input')); changed() }
      return
    }
    const at = still.get(run.id) ?? Date.now()
    still.set(run.id, at)
    if (Date.now() - at < 4000) return
  }
  const text = (await rpc<{ text?: string }>('fs.read', { path: `${a.path}/runs/${run.id}/result.json`, max: 100_000 }).catch(() => null))?.text
  if ((run.stage as string) === 'over') return
  const said = readResult(text), ended = lastRun(s)
  if (!said && isLive(sid) && !worked.has(run.id) && Date.now() - still.get(run.id)! < 60_000) return
  if (said) over(a, run, said.outcome, said.summary)
  else if (isLive(sid) && worked.has(run.id)) over(a, run, 'done', '')
  else over(a, run, 'failed', changedAway.has(run.id) ? 'Its files changed while Still was closed.' : ended?.error || 'Its agent ended before it was done.')
  if (isLive(sid)) await gone([sid])
}

function over(a: Automation, run: AutoRun, outcome: NonNullable<AutoRun['outcome']>, summary: string): void {
  if (run.stage === 'over') return
  const early = run.stage === 'waiting'
  // What a run came to nothing with is forgotten, so the next one finds the same again, and a test leaves nothing behind.
  // Once something may have been done it is kept: done again would be worse.
  const lost = (outcome === 'failed' || outcome === 'stopped') && !run.acted
  if (outcome === 'failed' && lost && run.by !== 'test' && run.files?.length) a.state.owed = merged(a.state.owed, run.files)
  if (early || run.by === 'test') run.files = undefined
  const undo = run.by === 'test' || (lost && !run.beside)
  Object.assign(run, { stage: 'over', ended: Date.now(), outcome, summary: summary || undefined, undo: undo && !early || undefined, as: undefined })
  worked.delete(run.id)
  still.delete(run.id)
  if (!early) void settle(a, run)
  if (outcome === 'failed' && run.by !== 'test') {
    const f = a.state.failed = [...a.state.failed ?? [], Date.now()]
    if (ws.settings.notifications) void rpc('notify', { title: a.project.name, body: tr('Failed: {why}', { why: hear(summary) }), sid: run.sid ?? '' }).catch(() => {})
    // Three in a row, over an hour at least: a train in a tunnel doesn't count as three.
    if (f.length >= 3 && f.at(-1)! - f[0] > 3600e3) pause(a, 'It failed three times in a row.')
  } else if (outcome !== 'stopped') a.state.failed = undefined
  changed()
}

/** Waits until a run that is over is off, and puts back what was remembered before it where that is due. No other begins
 *  meanwhile. */
const settling = new Set<string>()
async function settle(a: Automation, run: AutoRun): Promise<void> {
  settling.add(a.id)
  const going = () => isLive(run.sid ?? '') || !!run.worker && alone.has(run.worker)
  try {
    for (let i = 0; i < 100 && going(); i++) await new Promise(done => setTimeout(done, 100))
    if (run.undo && !going()) { await rpc('auto.state', { id: a.id, run: run.id, back: true }); run.undo = undefined }
    run.worker = undefined
    // The files it was given are known as it left them.
    const w = watches(a.about?.when)
    if (w && run.files?.length) await lookIn(a, w, asNow(run.files))
    run.files = undefined
    if (w) Object.assign(looksOf(a.id), { next: 0, wait: undefined, after: true })
    save()
  } catch (e) { console.error(e) } finally { settling.delete(a.id) }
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

/** Before what Still closed on is brought back: a run goes on only with what it was started with, and only if its files are as
 *  they were. */
const goOn = new Set<string>(), changedAway = new Set<string>()
setGoesOn(s => goOn.has(s.id))
export async function beforeBack(): Promise<void> {
  if (boot.web) return
  await Promise.all([readAutos(), readConnectors()]).catch(() => {})
  for (const a of automations()) for (const r of a.state.runs) if (r.stage === 'running' && r.sid) {
    const was = r.as?.print ?? (r.by === 'test' ? '' : a.state.agreed)
    if (was && await print(a, r.as?.about).catch(() => '') === was) goOn.add(r.sid)
    else changedAway.add(r.id)
  }
}

/** Once Still is up and what it closed on is back: a check that was cut off waits its turn again. A script that is all of an
 *  automation doesn't, nor one that may have changed something: it is said, and its person decides. */
export async function startAutos(): Promise<void> {
  if (boot.web) return
  for (const a of automations()) for (const r of a.state.runs.slice()) {
    if (r.stage === 'waiting' && r.by === 'time' && a.state.missed !== 'once' && Date.now() - r.at > MISSED) a.state.runs = a.state.runs.filter(x => x !== r)
    else if (r.stage === 'check') {
      if (r.worker) await ended(r.worker)
      if (r.acted || r.worker && (r.as?.about ?? a.about)?.agent === false) over(a, r, 'failed', r.acted ? 'Still was closed after it had begun to do something. Look at what it did: it isn’t done again by itself.' : 'Still was closed while it ran.')
      else {
        if (!r.beside) await rpc('auto.state', { id: a.id, run: r.id, back: true }).catch(() => {})
        Object.assign(r, { stage: 'waiting', as: undefined, worker: undefined, beside: undefined })
      }
    } else if (r.stage === 'over' && (r.undo || r.files)) void settle(a, r)
  }
  save()
  ready = true
  void (async () => {
    for (;;) {
      await tick().catch(e => console.error(e))
      const slow = new Promise(done => setTimeout(done, 5000)), on = automations().some(a => standsAs(a) === 'on' && watches(a.about!.when))
      await (on ? Promise.race([rpc('auto.beat').catch(() => slow), new Promise(done => setTimeout(done, 15e3))]) : slow)
    }
  })()
}
/** Ends a check that Still left behind, as after a crash. */
async function ended(id: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const st = (await rpc<Record<string, { s?: string }>>('run.status', { ids: [id] }).catch(() => null))?.[id]
    if (st?.s !== 'live') return
    await rpc('run.signal', { id, sig: 9 }).catch(() => {})
    await new Promise(done => setTimeout(done, 100))
  }
}
