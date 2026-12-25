// Still Connect: projects that live on a server a team shares, and the people in them.
//
// The server keeps what is the same for everyone (projects, people, sessions and their runs) and numbers every
// change. This module keeps this Mac's copy current, passes on what changes here, and says who is around and
// who types. The layout, the themes and what is open stay each person's own.

import { native, rpc } from './bridge'
import { currentView, newGroup } from './layout'
import {
  type Host, type Kind, type Project, type Role, type Session,
  basename, fallbackCanvas, hidden, invalidate, mine, online, onSave, person, proj, rt, save, sess, syncBadge, uid, ws,
} from './store'
import { activate, dropProject, forget, settle, sharedMore } from './actions'
import { terms } from './term'
import { alert, toast } from './ui'

interface SPerson { id: string; name: string; email?: string }
interface SProject { id: string; name: string; path: string; members: Record<string, Role> }
interface SSession {
  id: string; project: string; owner: string; kind: Kind; name: string; cwd: string; typing: 'owner' | 'members'
  private?: boolean; runs?: { id: string; by: string; started: number }[]; created: number; rev: number
  more?: Record<string, any>
}
interface StateMsg {
  rev: number
  full?: { people: SPerson[]; projects: SProject[]; sessions: SSession[] }
  changes?: { kind: 'person' | 'project' | 'session'; id: string; value: any }[]
}
/** Where someone is: one entry for each of their open Stills. */
export interface There { conn: number; person: string; project?: string; session?: string; active?: number }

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
  for (const t of here.get(sh.host) ?? []) if (t.person !== me && t.project === sh.id && (!sid || t.session === sid)) out.add(t.person)
  return [...out]
}

/** Who types in a session now, if it is someone else. */
export function typist(sid: string): string | undefined {
  const t = typing.get(sid), s = sess(sid)
  if (!t || !s?.host || t.until <= Date.now() || t.person === hosts()[s.host]?.person) return
  return t.person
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
  invalidate('sidebar', 'canvas', 'headers', 'toolbar')
  watcher?.()
}

/** Joins with a link and the name to go by. */
export async function join(link: string, name: string, email = ''): Promise<boolean> {
  const found = link.match(LINK)?.[0]
  name = name.trim()
  if (!found) { toast('That isn’t an invite link. It starts with still://join/', true); return false }
  if (!name) { toast('Enter your name, so your team knows who joined.', true); return false }
  let res: { host: Host; project: string }
  try { res = await rpc('connect.join', { link: found, name, email: email.trim() }) } catch (e) { toast(String((e as Error).message), true); return false }
  const h = res.host, old = hosts()[h.id]
  ;(ws.hosts ??= {})[h.id] = { ...old, id: h.id, name: h.name, addrs: h.addrs, device: h.device, person: h.person, os: h.os, version: h.version, rev: old?.rev, off: undefined }
  online.add(h.id)
  save()
  await sync(h.id)
  const p = ws.projects.find(x => x.shared?.host === h.id && (!res.project || x.shared.id === res.project))
  if (p) activate(p.canvas)
  else toast(`You’re in. ${h.name} has no projects yet: share a folder there with “still-server project add”.`)
  changed()
  return true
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
  for (const p of ws.projects.filter(x => x.shared?.host === host)) dropProject(p)
  delete ws.hosts?.[host]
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

/** A link that lets one more person into a project. */
export async function invite(p: Project): Promise<void> {
  const role = await alert(`Invite someone to “${p.name}”`, 'The link lets one person in, once, within a week. A member starts sessions and types; a viewer only looks.', ['As Member', 'As Viewer', 'Cancel'])
  if (role <= 1) await inviteAs(p, role ? 'viewer' : 'member')
}

/** Makes the link and puts it on the clipboard. */
export async function inviteAs(p: Project, role: Role): Promise<void> {
  const sh = p.shared
  if (!sh) return
  try {
    const r = await rpc<{ link: string }>('invite.create', { host: sh.host, project: sh.id, role })
    await navigator.clipboard.writeText(r.link)
    toast(`Invite link copied. Send it to one person: it lets them in as ${role === 'owner' ? 'an owner' : 'a ' + role}, once, within a week.`)
  } catch (e) { toast(String((e as Error).message), true) }
}

/** Changes what someone may do in a project. Its owners can. */
export async function setRole(p: Project, id: string, role: Role): Promise<void> {
  const sh = p.shared
  if (!sh) return
  try { await rpc('people.role', { host: sh.host, project: sh.id, person: id, role }) } catch (e) { toast(String((e as Error).message), true) }
}

/** Takes someone out of a project. What they run there is stopped. */
export async function removePerson(p: Project, id: string, ask = true): Promise<void> {
  const sh = p.shared
  if (!sh) return
  if (ask && await alert(`Remove ${person(sh.host, id)} from “${p.name}”?`, 'They can no longer see it, and the sessions they started there are stopped. To come back they need a new invite.', ['Remove', 'Cancel'], 0) !== 0) return
  try { await rpc('people.remove', { host: sh.host, project: sh.id, person: id }) } catch (e) { toast(String((e as Error).message), true) }
}

/** Leaves a shared project: it goes from this Mac, and what you run there is stopped. */
export async function leave(p: Project): Promise<void> {
  const sh = p.shared
  if (!sh) return
  const h = hosts()[sh.host]
  const r = await alert(`Leave “${p.name}”?`, `It stays on ${h?.name || 'its server'} for the others. Sessions you started there are stopped, and you need a new invite to come back.`, ['Leave', 'Cancel'], 0)
  if (r !== 0) return
  try { await rpc('people.remove', { host: sh.host, project: sh.id, person: h?.person }) } catch (e) {
    // A server that is gone for good, or that no longer knows this Mac, can't be told: the project still goes from here.
    if (isOnline(sh.host)) { toast(String((e as Error).message), true); return }
  }
  dropProject(p)
  if (!ws.projects.some(x => x.shared?.host === sh.host)) await forgetServer(sh.host, false)
  changed()
}

// ------------------------------------------------------------ this Mac's copy of a server's state

async function sync(host: string): Promise<void> {
  const h = hosts()[host]
  if (!h) return
  // The first time since Still opened it is read whole: what the server holds stands over what was saved here.
  try { apply(host, await rpc<StateMsg>('state.sync', { host, rev: synced.has(host) ? h.rev ?? 0 : 0 })); synced.add(host) } catch { /* it comes again when the server is back */ }
}

function apply(host: string, msg: StateMsg): void {
  const h = hosts()[host]
  if (!h || !msg) return
  const fresh: Session[] = []
  if (msg.full) {
    h.people = {}
    for (const x of msg.full.people) h.people[x.id] = { name: x.name, email: x.email }
    const projects = new Set(msg.full.projects.map(x => x.id)), sessions = new Set(msg.full.sessions.map(x => x.id))
    for (const p of [...ws.projects]) if (p.shared?.host === host && !projects.has(p.shared.id)) dropProject(p)
    for (const s of Object.values(ws.sessions)) if (s.host === host && !sessions.has(s.id)) forget(s.id)
    for (const x of msg.full.projects) putProject(h, x)
    for (const x of msg.full.sessions) putSession(h, x, fresh)
  }
  for (const c of msg.changes ?? []) {
    if (c.kind === 'person') { if (c.value) (h.people ??= {})[c.id] = { name: c.value.name, email: c.value.email }; else delete h.people?.[c.id] }
    else if (c.kind === 'project') { if (c.value) putProject(h, c.value); else { const p = local(host, c.id); if (p) dropProject(p) } }
    else if (c.value) putSession(h, c.value, fresh)
    else if (sess(c.id)?.host === host) forget(c.id)
  }
  h.rev = msg.rev
  save()
  changed()
  if (fresh.length) void settle(fresh, host)
}

const local = (host: string, id: string): Project | undefined => ws.projects.find(p => p.shared?.host === host && p.shared.id === id)

function putProject(h: Host, x: SProject): void {
  let p = local(h.id, x.id)
  if (!p) {
    const cid = uid(), g = newGroup()
    p = { id: uid(), name: x.name, canvas: cid, sessions: [], open: true, shared: { host: h.id, id: x.id }, roots: [{ id: uid(), path: x.path, name: basename(x.path), host: h.id }] }
    ws.projects.push(p)
    ws.canvases[cid] = { id: cid, name: p.name, project: p.id, tree: g, focus: g.id }
    ws.active ??= cid
  }
  p.name = x.name
  if (ws.canvases[p.canvas]) ws.canvases[p.canvas].name = x.name
  p.shared!.role = x.members[h.person]
  p.shared!.members = x.members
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
  // Someone's private session shows nothing of itself, and has no row here.
  if (!p || (x.private && x.owner !== h.person)) { if (sess(x.id)?.host === h.id) forget(x.id); return }
  let s = sess(x.id)
  if (!s) {
    s = { id: x.id, project: p.id, root: p.roots[0].id, kind: x.kind, name: x.name, cwd: x.cwd, created: x.created, runs: [], host: h.id }
    ws.sessions[x.id] = s
    p.sessions.push(x.id)
  }
  // What changed here and hasn't reached the server yet stands: it is on its way there.
  const unsent = agreed.has(s.id) && agreed.get(s.id) !== shape(s)
  s.owner = x.owner
  s.typing = x.typing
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
  for (const r of x.runs ?? []) if (!s.runs.some(y => y.id === r.id)) s.runs.push({ id: r.id, started: r.started, mode: s.runs.length ? 'resume' : 'new', titled: s.kind === 'codex' || undefined })
  if (s.runs.length !== before || !agreed.has('seen:' + s.id)) { agreed.set('seen:' + s.id, '1'); fresh.push(s) }
}

/** After every save: what you changed of your sessions on a server goes to it. */
let pushTimer = 0
function pushSoon(): void {
  clearTimeout(pushTimer)
  pushTimer = window.setTimeout(() => {
    for (const s of Object.values(ws.sessions)) {
      if (!s.host || !isOnline(s.host) || !agreed.has(s.id)) continue
      const now = shape(s)
      if (agreed.get(s.id) === now) continue
      agreed.set(s.id, now)
      // A teammate's session isn't yours to change: its agent's own title may have renamed it here, and the server keeps its name.
      if (!mine(s) && proj(s.project)?.shared?.role !== 'owner') continue
      void rpc('session.update', { host: s.host, id: s.id, name: s.name, more: sharedMore(s) }).catch(() => {})
    }
  }, 300)
}
onSave.push(pushSoon)

/** Lets every member type into your session, or only you. */
export async function setTyping(sid: string, who: 'owner' | 'members'): Promise<void> {
  const s = sess(sid)
  if (!s?.host) return
  try { await rpc('session.update', { host: s.host, id: sid, typing: who }); s.typing = who; save(); invalidate('sidebar', 'headers') } catch (e) { toast(String((e as Error).message), true) }
}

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
      changed()
      void sync(host).then(() => { tell(); return settle(Object.values(ws.sessions).filter(s => s.host === host), host) })
      break
    case 'down':
    case 'denied':
      gone(host)
      changed()
      if (name === 'denied') {
        toast(`${h.name}: ${data?.reason || 'this Mac is no longer signed in there.'}`, true)
        // Let go of a server that has nothing of yours left: a new invite joins it again.
        if (!ws.projects.some(x => x.shared?.host === host)) void forgetServer(host, false)
      }
      break
    case 'state': apply(host, data); break
    case 'presence':
      here.set(host, data?.here ?? [])
      changed()
      break
    case 'typing': {
      const s = sess(data?.session)
      if (!s || s.host !== host) break
      // Counted from when it was heard, on this Mac's clock: the server's may be set differently.
      const until = Date.now() + (data.hold ?? 3000)
      typing.set(s.id, { person: data.person, until })
      const who = typist(s.id)
      terms.get(s.id)?.typing(who && person(host, who), until)
      break
    }
  }
}

// ------------------------------------------------------------ saying where you are

/** Tells each server which of its projects and sessions is in front here, when that changes. */
export function tell(): void {
  const c = ws.active ? ws.canvases[ws.active] : undefined
  const p = c?.project ? proj(c.project) : undefined
  const v = c && currentView(c)
  const s = v?.t === 's' ? sess(v.sid) : undefined
  const now = `${p?.shared?.host ?? ''} ${p?.shared?.id ?? ''} ${s?.host ? s.id : ''} ${[...online].join(',')}`
  if (now === told) return
  told = now
  for (const host of online) {
    const mineHere = p?.shared?.host === host
    void rpc('presence.set', { host, project: mineHere ? p!.shared!.id : '', session: mineHere && s?.host === host ? s.id : '', active: Date.now() }).catch(() => {})
  }
}

export function startConnect(): void {
  connectAll()
  syncBadge()
}
