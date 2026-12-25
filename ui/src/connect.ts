// Still Connect: projects that live on a server a team shares, and the people in them.
//
// The server keeps what is the same for everyone (projects, people, sessions and their runs) and numbers every
// change. This module keeps this Mac's copy current, passes on what changes here, and says who is around and
// who types. The layout, the themes and what is open stay each person's own.

import { native, rpc } from './bridge'
import { currentView, newGroup } from './layout'
import {
  type Host, type Kind, type Project, type Role, type Session,
  basename, invalidate, mine, online, onSave, person, proj, save, sess, syncBadge, uid, ws,
} from './store'
import { activate, dropProject, forget, settle, sharedMore } from './actions'
import { terms } from './term'
import { alert, prompt, toast } from './ui'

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

/** Joins a shared project with an invite link: pasted, or opened from wherever it was sent. */
export async function joinShared(link?: string): Promise<void> {
  const known = Object.values(hosts())[0]
  const first = known ? person(known.id, known.person) : ''
  const r = await prompt('Join a shared project', 'Paste the invite link you were sent. It lets one person in, once.', [
    { label: 'Invite link', placeholder: 'still://join/…', value: link ?? '', mono: true },
    { label: 'Your name', placeholder: 'As your team will see you', value: first === 'Someone' ? '' : first },
    { label: 'Email', placeholder: 'For the commits you make there (optional)', value: (known && known.people?.[known.person]?.email) || '' },
  ], 'Join')
  if (!r) return
  await join(r[0], r[1], r[2])
}

/** Joins with a link and the name to go by. */
export async function join(link: string, name: string, email = ''): Promise<void> {
  const found = link.match(LINK)?.[0]
  name = name.trim()
  if (!found) { toast('That isn’t an invite link. It starts with still://join/', true); return }
  if (!name) { toast('Enter your name, so your team knows who joined.', true); return }
  let res: { host: Host; project: string }
  try { res = await rpc('connect.join', { link: found, name, email: email.trim() }) } catch (e) { toast(String((e as Error).message), true); return }
  const h = res.host, old = hosts()[h.id]
  ;(ws.hosts ??= {})[h.id] = { ...old, id: h.id, name: h.name, addrs: h.addrs, device: h.device, person: h.person, os: h.os, rev: old?.rev }
  online.add(h.id)
  save()
  await sync(h.id)
  const p = ws.projects.find(x => x.shared?.host === h.id && (!res.project || x.shared.id === res.project))
  if (p) activate(p.canvas)
  else toast(`You’re in. ${h.name} has no projects yet: share a folder there with “still-server project add”.`)
}

/** Connects to every server this Mac has joined. Each says `up` when it answers. */
export function connectAll(): void {
  for (const h of Object.values(hosts())) void rpc('connect.open', { host: h.id, addrs: h.addrs, device: h.device }).catch(() => {})
}

/** A link that lets one more person into a project. */
export async function invite(p: Project): Promise<void> {
  const sh = p.shared
  if (!sh) return
  const role = await alert(`Invite someone to “${p.name}”`, 'The link lets one person in, once, within a week. A member starts sessions and types; a viewer only looks.', ['As Member', 'As Viewer', 'Cancel'])
  if (role > 1) return
  try {
    const r = await rpc<{ link: string }>('invite.create', { host: sh.host, project: sh.id, role: role ? 'viewer' : 'member' })
    await navigator.clipboard.writeText(r.link)
    toast('Invite link copied. Send it to one person: it works once.')
  } catch (e) { toast(String((e as Error).message), true) }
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
  if (!ws.projects.some(x => x.shared?.host === sh.host)) { delete hosts()[sh.host]; online.delete(sh.host); void rpc('connect.forget', { host: sh.host }).catch(() => {}); save() }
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
  const changed: Session[] = []
  if (msg.full) {
    h.people = {}
    for (const x of msg.full.people) h.people[x.id] = { name: x.name, email: x.email }
    const projects = new Set(msg.full.projects.map(x => x.id)), sessions = new Set(msg.full.sessions.map(x => x.id))
    for (const p of [...ws.projects]) if (p.shared?.host === host && !projects.has(p.shared.id)) dropProject(p)
    for (const s of Object.values(ws.sessions)) if (s.host === host && !sessions.has(s.id)) forget(s.id)
    for (const x of msg.full.projects) putProject(h, x)
    for (const x of msg.full.sessions) putSession(h, x, changed)
  }
  for (const c of msg.changes ?? []) {
    if (c.kind === 'person') { if (c.value) (h.people ??= {})[c.id] = { name: c.value.name, email: c.value.email }; else delete h.people?.[c.id] }
    else if (c.kind === 'project') { if (c.value) putProject(h, c.value); else { const p = local(host, c.id); if (p) dropProject(p) } }
    else if (c.value) putSession(h, c.value, changed)
    else if (sess(c.id)?.host === host) forget(c.id)
  }
  h.rev = msg.rev
  save()
  invalidate('sidebar', 'canvas', 'headers', 'toolbar')
  if (changed.length) void settle(changed, host)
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

function putSession(h: Host, x: SSession, changed: Session[]): void {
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
  if (s.runs.length !== before || !agreed.has('seen:' + s.id)) { agreed.set('seen:' + s.id, '1'); changed.push(s) }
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
      online.add(host)
      if (data?.name) h.name = data.name
      if (data?.addrs?.length) h.addrs = data.addrs
      invalidate('sidebar', 'headers')
      void sync(host).then(() => { tell(); return settle(Object.values(ws.sessions).filter(s => s.host === host), host) })
      break
    case 'down':
    case 'denied':
      online.delete(host)
      here.delete(host)
      told = ''
      invalidate('sidebar', 'headers')
      if (name === 'denied') {
        toast(`${h.name}: ${data?.reason || 'this Mac is no longer signed in there.'}`, true)
        // Let go of a server that has nothing of yours left: a new invite joins it again.
        if (!ws.projects.some(x => x.shared?.host === host)) { delete hosts()[host]; void rpc('connect.forget', { host }).catch(() => {}); save() }
      }
      break
    case 'state': apply(host, data); break
    case 'presence':
      here.set(host, data?.here ?? [])
      invalidate('sidebar', 'headers')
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

native.join = link => void joinShared(link)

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
