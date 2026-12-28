// Still Connect: projects that live on a server a team shares, and the people in them.
//
// The server keeps what is the same for everyone (projects, people, sessions and their runs) and numbers every
// change. This module keeps this Mac's copy current, passes on what changes here, and says who is around and
// who types. The layout, the themes and what is open stay each person's own.

import { native, rpc, boot, computer, mobile, windows } from './bridge'
import { currentView, newGroup } from './layout'
import {
  type Host, type Kind, type Project, type Session,
  afterRender, basename, fallbackCanvas, hidden, invalidate, mine, online, onSave, person, proj, rt, save, sess, syncBadge, uid, ws,
} from './store'
import { activate, dropProject, forget, settle, sharedMore } from './actions'
import { face, popFaces } from './faces'
import { terms } from './term'
import { alert, toast } from './ui'
import { forgetTalk, loadTalk, talkEvent } from './talk'

interface SPerson { id: string; name: string; email?: string; avatar?: string; admin?: boolean }
interface SProject { id: string; name: string; path: string }
interface SSession {
  id: string; project: string; owner: string; kind: Kind; name: string; cwd: string
  runs?: { id: string; by: string; started: number }[]; created: number; rev: number
  /** One of the app's own on the server's computer: the server only shows it. */
  local?: boolean
  more?: Record<string, any>
}
interface StateMsg {
  rev: number
  full?: { people: SPerson[]; projects: SProject[]; sessions: SSession[]; app?: string }
  changes?: { kind: 'person' | 'project' | 'session'; id: string; value: any }[]
}
/** Where someone is: one entry for each of their open Stills. */
export interface There { conn: number; person: string; project?: string; session?: string; file?: string; diff?: boolean; active?: number; on?: string; other?: boolean }

const hosts = (): Record<string, Host> => ws.hosts ?? {}

// ------------------------------------------------------------ what doesn't outlive the connection

const synced = new Set<string>()
const here = new Map<string, There[]>()
const typing = new Map<string, { person: string; until: number }>()
let told = ''

/** Whether a server answers right now. */
export const isOnline = (host: string | undefined): boolean => !!host && online.has(host)

/** The people who have a project open, other than you, and the ones looking at one of its sessions. */
export function present(p: Project, sid?: string): string[] {
  const sh = p.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const out = new Set<string>()
  for (const t of here.get(sh.host) ?? []) if ((t.person !== me || t.other) && t.project === sh.id && (!sid || t.session === sid)) out.add(t.person)
  return [...out]
}

/** What another device of yours is, as it says itself. */
export function deviceOf(host: string, me: string): 'phone' | 'computer' | undefined {
  const t = here.get(host)?.find(t => t.other && t.person === me)
  return t ? (t.on === 'phone' ? 'phone' : 'computer') : undefined
}

/** The server a session is shared through: the one it lives on, or the one that shows it from this computer. */
const sharedOn = (s: Session | undefined): string | undefined => s?.host ?? proj(s?.project)?.shared?.host

/** Who types in a session now, if it is someone else. */
export function typist(sid: string): string | undefined {
  const t = typing.get(sid), on = sharedOn(sess(sid))
  if (!t || !on || t.until <= Date.now() || t.person === hosts()[on]?.person) return
  return t.person
}

/** Who else is in a project, and what each of them is doing. */
export function whereabouts(p: Project): { id: string; name: string; what: string; sid?: string }[] {
  const sh = p.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const out = new Map<string, { id: string; name: string; what: string; sid?: string; rank: number }>()
  for (const t of here.get(sh.host) ?? []) {
    if ((t.person === me && !t.other) || t.project !== sh.id) continue
    const s = t.session ? sess(t.session) : undefined
    const what = s ? `${typist(s.id) === t.person ? 'typing in' : 'in'} ${s.name}`
      : t.file ? `${t.diff ? 'looking at changes to' : 'reading'} ${basename(t.file)}` : 'in the project'
    // Of several devices, the one with something in front speaks for them.
    const rank = s ? 2 : t.file ? 1 : 0
    if (rank >= (out.get(t.person)?.rank ?? 0)) out.set(t.person, { id: t.person, name: t.other ? (t.on === 'phone' ? 'Your phone' : 'Your computer') : person(sh.host, t.person), what, sid: s?.id, rank })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ------------------------------------------------------------ joining

const LINK = /still:\/\/join\/\S+/

/** A link that was opened from a message or a browser, for the Settings page to take up. */
let offered = ''
export const offer = (link: string): void => { offered = link }
export const takeOffer = (): string => { const l = offered; offered = ''; return l }

/** The name and email this Mac goes by on a server it has joined, to offer them for the next. */
export function known(): { name: string; email: string } {
  for (const h of Object.values(hosts())) { const me = h.people?.[h.person]; if (me) return { name: me.name, email: me.email ?? '' } }
  return { name: '', email: '' }
}

/** Whoever shows the servers (the Settings page) is told when something of them changes. */
let watcher: (() => void) | undefined
export const watch = (f: () => void): void => { watcher = f }
function changed(): void {
  invalidate('sidebar', 'canvas', 'headers', 'toolbar', 'presence')
  afterRender(popFaces)
  watcher?.()
}

/** Who has a file of a project in front, or its changes: whoever else it is, by id. With a path ending in a
 *  slash, whoever has anything under it. */
export function readers(p: Project | undefined, path: string, diff = false): string[] {
  const sh = p?.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const under = path.endsWith('/')
  const out = new Set<string>()
  for (const t of here.get(sh.host) ?? []) {
    if ((t.person === me && !t.other) || t.project !== sh.id || !t.file) continue
    if (under ? t.file.startsWith(path) : t.file === path && !!t.diff === diff) out.add(t.person)
  }
  return [...out]
}

/** Joins with a link and the name to go by. */
export async function join(link: string, name: string, email = ''): Promise<boolean> {
  const found = link.match(LINK)?.[0]
  name = name.trim()
  if (!found) { toast('That isn’t an invite link. It starts with still://join/', true); return false }
  if (!name) { toast('Enter your name, so your team knows who joined.', true); return false }
  let res: Joined
  try { res = await rpc('connect.join', { link: found, name, email: email.trim() }) } catch (e) { toast(String((e as Error).message), true); return false }
  await adopt(res)
  return true
}

/** Signs in to a server with a login, from an app that has no invite (Windows and Linux). The server's key is
 *  shown first: it is taken on trust only once you have said so. */
export async function signIn(addr: string, login: string, password: string): Promise<boolean> {
  addr = addr.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '')
  login = login.trim()
  if (!addr || !login || !password) { toast('Enter the server’s address, your login and your password.', true); return false }
  try {
    const found = await rpc<{ pin: string; name: string; fingerprint: string }>('connect.probe', { addr })
    if (await alert(`Sign in to ${found.name || addr}?`, `Its fingerprint is ${found.fingerprint}. It should match the one the server shows when it starts, and the one under Account in its web page.`, ['Sign In', 'Cancel']) !== 0) return false
    await adopt(await rpc<Joined>('connect.signin', { addr, pin: found.pin, login, password }))
  } catch (e) { toast(String((e as Error).message), true); return false }
  return true
}

type Joined = { host: Host; project?: string }

/** Takes up a server this computer has just been let into. */
async function adopt(res: Joined): Promise<void> {
  const h = res.host, old = hosts()[h.id]
  ;(ws.hosts ??= {})[h.id] = { ...old, id: h.id, name: h.name, addrs: h.addrs, device: h.device, person: h.person, os: h.os, version: h.version, rev: old?.rev, off: undefined }
  online.add(h.id)
  save()
  await sync(h.id)
  void loadTalk(h.id) // the server said it was up before this computer knew of it
  const p = ws.projects.find(x => x.shared?.host === h.id && (!res.project || x.shared.id === res.project))
  if (p) activate(p.canvas)
  else toast(`You’re in. ${h.name} has no projects for you yet.`)
  changed()
}

/** Connects to every server this Mac has joined. Each says `up` when it answers. */
export function connectAll(): void {
  for (const h of Object.values(hosts())) if (!h.off) void rpc('connect.open', { host: h.id, addrs: h.addrs, device: h.device }).catch(() => {})
}

/** Switches a server on or off. Off, Still holds no connection to it and shows nothing of its projects; on
 *  again, they are back as they were. What runs there is untouched either way. */
export function setServer(host: string, on: boolean): void {
  const h = hosts()[host]
  if (!h || !h.off === on) return
  h.off = on ? undefined : true
  if (on) {
    void rpc('connect.open', { host, addrs: h.addrs, device: h.device }).catch(() => {})
    // With nothing in front, its first project comes there.
    const next = fallbackCanvas()
    if (next && !(ws.active && ws.canvases[ws.active])) activate(next)
  } else {
    void rpc('connect.forget', { host }).catch(() => {})
    gone(host)
    for (const s of Object.values(ws.sessions)) if (s.host === host) { const r = rt(s.id); r.attn = undefined; r.unseen = false }
    // A project of this computer stays, so what others started in it has to go until the server is on again.
    for (const s of Object.values(ws.sessions)) if (s.host === host && proj(s.project)?.own) { forget(s.id); synced.delete(host) }
    const c = ws.active ? ws.canvases[ws.active] : undefined
    if (c?.project && hidden(proj(c.project))) ws.active = fallbackCanvas()
  }
  save()
  invalidate('explorer', 'changes')
  changed()
  syncBadge()
}

/** Takes a server and its projects out of this Still. Nothing changes on the server. */
export async function forgetServer(host: string, ask = true): Promise<void> {
  const h = hosts()[host]
  if (!h) return
  if (ask && await alert(`Forget ${h.name || 'this server'}?`, 'It and its projects go from this Still. They stay on the server for everyone else, and what you run there runs on. To come back you need a new invite.', ['Forget', 'Cancel'], 0) !== 0) return
  for (const p of ws.projects.filter(x => x.shared?.host === host)) drop(p)
  delete ws.hosts?.[host]
  forgetTalk(host)
  gone(host)
  synced.delete(host)
  void rpc('connect.forget', { host }).catch(() => {})
  save()
  changed()
}

/** A server no longer answers, or is no longer asked. */
function gone(host: string): void {
  online.delete(host)
  here.delete(host)
  told = ''
}

/** A link that makes an account for one new person on a server, with the whole of it. Its super admins give them. */
export async function invite(host: string): Promise<void> {
  try {
    const r = await rpc<{ link: string }>('invite.create', { host })
    await rpc('clip.write', { text: r.link })
    toast('Invite link copied. Send it to one person: it lets them in once, within a week.')
  } catch (e) { toast(String((e as Error).message), true) }
}

// ------------------------------------------------------------ this Mac's copy of a server's state

async function sync(host: string): Promise<void> {
  const h = hosts()[host]
  if (!h) return
  // The first time since Still opened it is read whole: what the server holds stands over what was saved here.
  try { apply(host, await rpc<StateMsg>('state.sync', { host, rev: synced.has(host) ? h.rev ?? 0 : 0 })); synced.add(host) } catch { /* it comes again when the server is back */ }
}

const personOf = (x: SPerson) => ({ name: x.name, email: x.email, avatar: x.avatar, admin: x.admin })

function apply(host: string, msg: StateMsg): void {
  const h = hosts()[host]
  if (!h || !msg) return
  const fresh: Session[] = []
  if (msg.full) {
    h.people = {}
    for (const x of msg.full.people) h.people[x.id] = personOf(x)
    h.self = !!msg.full.app && samePath(msg.full.app + '/runs', boot.runs) || undefined
    const projects = new Set(msg.full.projects.map(x => x.id)), sessions = new Set(msg.full.sessions.map(x => x.id))
    for (const p of [...ws.projects]) if (p.shared?.host === host && !projects.has(p.shared.id)) drop(p)
    for (const s of Object.values(ws.sessions)) if (s.host === host && !sessions.has(s.id)) forget(s.id)
    for (const x of msg.full.projects) putProject(h, x)
    for (const x of msg.full.sessions) putSession(h, x, fresh)
  }
  for (const c of msg.changes ?? []) {
    if (c.kind === 'person') { if (c.value) (h.people ??= {})[c.id] = personOf(c.value); else delete h.people?.[c.id] }
    else if (c.kind === 'project') { if (c.value) putProject(h, c.value); else { const p = local(host, c.id); if (p) drop(p) } }
    else if (c.value) putSession(h, c.value, fresh)
    else if (sess(c.id)?.host === host) forget(c.id)
  }
  h.rev = msg.rev
  save()
  changed()
  if (fresh.length) void settle(fresh, host)
}

const local = (host: string, id: string): Project | undefined => ws.projects.find(p => p.shared?.host === host && p.shared.id === id)

/** Folders compare by their letters: Windows takes either slash, and any case. */
const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => { const n = p.replace(/\\/g, '/').replace(/\/+$/, ''); return windows ? n.toLowerCase() : n }
  return !!a && norm(a) === norm(b)
}

/** A project goes from this app. One that is this computer's own only stops being shared. */
function drop(p: Project): void {
  if (!p.own) { dropProject(p); return }
  for (const sid of [...p.sessions]) if (sess(sid)?.host) forget(sid)
  delete p.shared
  delete p.own
}

function putProject(h: Host, x: SProject): void {
  let p = local(h.id, x.id)
  // A server on this computer shares a folder that a project here already has: they are one project.
  if (!p && h.self) {
    p = ws.projects.find(q => !q.shared && q.roots.some(r => !r.host && samePath(r.path, x.path)))
    if (p) { p.own = true; p.shared = { host: h.id, id: x.id } }
  }
  if (p?.own) return // its name and folders are this computer's
  if (!p) {
    const cid = uid(), g = newGroup()
    p = { id: uid(), name: x.name, canvas: cid, sessions: [], open: true, shared: { host: h.id, id: x.id }, roots: [{ id: uid(), path: x.path, name: basename(x.path), host: h.id }] }
    ws.projects.push(p)
    ws.canvases[cid] = { id: cid, name: p.name, project: p.id, tree: g, focus: g.id }
    ws.active ??= cid
  }
  p.name = x.name
  if (ws.canvases[p.canvas]) ws.canvases[p.canvas].name = x.name
  const root = p.roots[0]
  if (root.path !== x.path) { root.path = x.path; root.name = basename(x.path) }
  if (root.git === undefined) {
    root.git = null
    void rpc<any>('git.info', { path: x.path, host: h.id }).then(i => { root.git = i?.git ? { top: i.top, branch: i.branch, worktree: i.worktree } : null; save(); invalidate('sidebar', 'toolbar', 'changes') }).catch(() => { root.git = undefined })
  }
}

/** What of a session was last agreed with its server, to tell what changed here since. */
const agreed = new Map<string, string>()
const shape = (s: Session): string => JSON.stringify({ name: s.name, more: sharedMore(s) })

function putSession(h: Host, x: SSession, fresh: Session[]): void {
  const p = local(h.id, x.project)
  let s = sess(x.id)
  // This app's own, which the server shows to others: it is here already, or was removed a moment ago.
  if ((s && !s.host) || (x.local && h.self)) return
  if (!p) { if (s?.host === h.id) forget(x.id); return }
  if (!s) {
    s = { id: x.id, project: p.id, root: p.roots[0].id, kind: x.kind, name: x.name, cwd: x.cwd, created: x.created, runs: [], host: h.id }
    ws.sessions[x.id] = s
    p.sessions.push(x.id)
  }
  // What changed here and hasn't reached the server yet stands: it is on its way there.
  const unsent = agreed.has(s.id) && agreed.get(s.id) !== shape(s)
  s.owner = x.owner
  s.appsOwn = x.local || undefined
  s.rev = x.rev
  s.cwd = x.cwd
  if (!unsent) {
    const m = x.more ?? {}
    s.name = x.name || s.name
    s.command = m.command ?? undefined
    s.claudeId = m.claudeId ?? undefined
    s.claudeIds = m.claudeIds ?? undefined
    s.model = m.model ?? undefined
    s.effort = m.effort ?? undefined
    s.named = m.named ?? undefined
    agreed.set(s.id, shape(s))
  }
  const before = s.runs.length
  for (const r of x.runs ?? []) if (!s.runs.some(y => y.id === r.id)) s.runs.push({ id: r.id, started: r.started, mode: s.runs.length ? 'resume' : 'new', titled: s.kind === 'codex' || s.kind === 'agy' || undefined })
  if (s.runs.length !== before || !agreed.has('seen:' + s.id)) { agreed.set('seen:' + s.id, '1'); fresh.push(s) }
}

/** A teammate's sessions that you started, or changed on purpose, from here. */
const spokenFor = new Set<string>()
/** From now on this app tells the server what changes of a session, whoever's it is. Without it only its person's
 *  app does: an agent's own title renames a session in every window that shows it, and one of them is to say so. */
export const speakFor = (sid: string): void => { spokenFor.add(sid) }

/** After every save: what you changed of sessions on a server goes to it. */
let pushTimer = 0
function pushSoon(): void {
  clearTimeout(pushTimer)
  pushTimer = window.setTimeout(() => {
    for (const s of Object.values(ws.sessions)) {
      if (!s.host || !isOnline(s.host) || !agreed.has(s.id) || s.appsOwn) continue
      const now = shape(s)
      if (agreed.get(s.id) === now) continue
      agreed.set(s.id, now)
      if (!mine(s) && !spokenFor.has(s.id)) continue
      void rpc('session.update', { host: s.host, id: s.id, name: s.name, more: sharedMore(s) }).catch(() => {})
    }
  }, 300)
}
onSave.push(pushSoon)

// ------------------------------------------------------------ what a server tells

native.remote = (host, name, data) => {
  const h = hosts()[host]
  if (!h) return
  switch (name) {
    case 'up':
      if (h.off) { void rpc('connect.forget', { host }).catch(() => {}); break } // switched off meanwhile
      online.add(host)
      if (data?.name) h.name = data.name
      if (data?.addrs?.length) h.addrs = data.addrs
      if (data?.version) h.version = data.version
      if (data?.os) h.os = data.os
      // A server first reached after Still opened says only now who you are there.
      if (data?.person) h.person = data.person
      if (data?.device) h.device = data.device
      changed()
      void loadTalk(host)
      void sync(host).then(() => { tell(); return settle(Object.values(ws.sessions).filter(s => s.host === host), host) })
      break
    case 'down':
    case 'denied':
      gone(host)
      changed()
      if (name === 'denied') {
        toast(`${h.name}: ${data?.reason || `this ${computer} is no longer signed in there.`}`, true)
        // Let go of a server that has nothing of yours left: a new invite joins it again. A browser has the one
        // server, and asks to sign in again by itself.
        if (!boot.web && !ws.projects.some(x => x.shared?.host === host)) void forgetServer(host, false)
      }
      break
    case 'state': apply(host, data); break
    case 'talk': talkEvent(host, data); break
    case 'presence':
      here.set(host, data?.here ?? [])
      changed()
      break
    case 'typing': {
      const s = sess(data?.session)
      if (!s || sharedOn(s) !== host) break
      // Counted from when it was heard, on this Mac's clock: the server's may be set differently.
      const until = Date.now() + (data.hold ?? 3000)
      typing.set(s.id, { person: data.person, until })
      const who = typist(s.id)
      terms.get(s.id)?.typing(who && person(host, who), until, who ? face(host, who, '') : undefined)
      break
    }
  }
}

// ------------------------------------------------------------ saying where you are

/** A file or diff that is read on a screen the layout doesn't know of, as a phone's is. */
let reading: { path: string; diff: boolean } | undefined
export function looking(at?: { path: string; diff: boolean }): void { reading = at; tell() }

/** Tells each server which of its projects, sessions and files is in front here, when that changes. */
export function tell(): void {
  // A window that is out of sight, or a phone in a pocket, has nothing in front.
  const c = ws.active && !document.hidden ? ws.canvases[ws.active] : undefined
  const p = c?.project ? proj(c.project) : undefined
  const v = c && currentView(c)
  const s = v?.t === 's' && !reading ? sess(v.sid) : undefined
  const file = document.hidden ? undefined : reading ?? (v && v.t !== 's' ? { path: v.path, diff: v.t === 'd' } : undefined)
  const sid = s && sharedOn(s) === p?.shared?.host ? s.id : ''
  const now = `${p?.shared?.host ?? ''} ${p?.shared?.id ?? ''} ${sid} ${file?.diff ?? ''}${file?.path ?? ''} ${[...online].join(',')}`
  if (now === told) return
  told = now
  for (const host of online) {
    const mineHere = p?.shared?.host === host
    void rpc('presence.set', { host, project: mineHere ? p!.shared!.id : '', session: mineHere ? sid : '', file: mineHere ? file?.path ?? '' : '', diff: mineHere && !!file?.diff, active: Date.now(), on: mobile ? 'phone' : 'computer' }).catch(() => {})
  }
}

export function startConnect(): void {
  document.addEventListener('visibilitychange', tell)
  connectAll()
  syncBadge()
}
