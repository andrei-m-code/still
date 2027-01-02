// Still Connect: projects that live on a server a team shares, and the people in them.
//
// The server keeps what is the same for everyone (projects, people, sessions and their runs) and numbers every
// change. This module keeps this Mac's copy current, passes on what changes here, and says who is around and
// who types. The layout, the themes and what is open stay each person's own.

import { type Held, native, rpc, boot, mobile, pc, windows } from './bridge'
import { currentView, newGroup } from './layout'
import { type Host, type Kind, type Project, type Session, beside, afterRender, basename, fallbackCanvas, hidden, invalidate, mine, online, onSave, person, proj, rt, save, sess, syncBadge, uid, ws,  } from './store'
import { activate, askedFor, dropProject, forget, refreshUsage, sayAway, settle, sharedMore } from './actions'
import { popFaces, writing as inWords } from './faces'
import { terms } from './term'
import { alert, prompt, toast } from './ui'
import { forgetTalk, loadTalk, peopleChanged, talkEvent } from './talk'
import { hear, sentences } from './lang'
import { tr, type Constant } from './words'
import { inviteDialog, type Contact } from './invite'

interface SPerson { id: string; name: string; email?: string; avatar?: string; admin?: boolean }
interface SProject { id: string; name: string; path: string; paused?: boolean; /** Where the conversations of that computer's automations are. */ auto?: boolean }
interface SSession {
  id: string; project: string; owner: string; kind: Kind; name: string; cwd: string
  runs?: { id: string; by: string; started: number }[]; created: number; rev: number
  /** One of the app's own on the server's computer: the server only shows it. */
  local?: boolean
  more?: Record<string, any>
}
interface StateMsg {
  rev: number
  asks?: boolean
  autos?: boolean
  full?: { people: SPerson[]; projects: SProject[]; sessions: SSession[]; app?: string }
  changes?: { kind: 'person' | 'project' | 'session'; id: string; value: any }[]
}
/** Where someone is: one entry for each of their open Stills. */
export interface There { conn: number; person: string; project?: string; session?: string; file?: string; diff?: boolean; away?: boolean; active?: number; on?: string; other?: boolean }

const hosts = (): Record<string, Host> => ws.hosts ?? {}

// ------------------------------------------------------------ what doesn't outlive the connection

const synced = new Set<string>()
/** Whether a server has said what it holds since Still opened: until then an empty list means nothing. */
export const isSynced = (host: string): boolean => synced.has(host)
const here = new Map<string, There[]>()
const conns = new Map<string, number>() // which of a server's connections is this one
const typing = new Map<string, { person: string; until: number }>()
const writing = new Map<string, Map<string, number>>() // who writes in a session, each until when that is believed
let told = ''
/** What looks again when somebody has sent a session's agent a message: its conversation, where it shows. */
export const onSaid = new Map<string, () => void>()
/** What autos.ts does with the automations of one's computers: a server that tells of some answers (`there`), or this
 *  computer's own does (`here`); the other says what it has (`heard`); and it asks for something of one here (`asked`). */
export const autoLink = { there: (_host: string): void => {}, here: (_host: string): void => {}, heard: (_host: string, _shown: unknown): void => {}, asked: async (_q: unknown): Promise<unknown> => { throw new Error('This automation is gone.') } }

/** Whether a server answers right now. */
export const isOnline = (host: string | undefined): boolean => !!host && online.has(host)

/** Whether what a connection has in front is shown among the others: someone else's always. Yours has a face of its
 *  own on a computer (`self`). On a phone it is the one device you are at but for the phone. */
const shows = (t: There, me: string | undefined): boolean => t.person !== me || (mobile && t === elsewhere()?.t)

/** Where everyone on a server is: each person once, on the device they used last. Someone whose window is out of sight
 *  is away (the user's wish: a face that left with the window read as nobody there): they stay on what the last such
 *  window had open, and only until a window of theirs shows something, which is then where they are. Your own other
 *  devices are left as they are, for `elsewhere` to choose from. */
export function places(host: string): There[] {
  const all = here.get(host) ?? [], at = new Map<string, There>()
  const rank = (t: There): number => !t.project ? 0 : t.away ? 1 : 2
  for (const t of all) {
    const was = at.get(t.person)
    if (!t.other && (!was || rank(t) > rank(was) || rank(t) === rank(was) && (t.active ?? 0) > (was.active ?? 0))) at.set(t.person, t)
  }
  return all.filter(t => t.other || at.get(t.person) === t)
}

/** What a server knows of this window itself. */
const ownEntry = (host: string): There | undefined => here.get(host)?.find(t => t.person === hosts()[host]?.person && !t.other)

export interface Self { p?: Project; sid: string; file?: { path: string; diff: boolean }; /** The other device you are at. */ on?: 'phone' | 'computer'; away?: boolean }

/** Where you are yourself, which is one place on all your devices (the user's choice): what this window has in front, or
 *  what another device of yours has, once you used that one last. Which was used last goes by each server's own clock.
 *  One with nothing of a server in front is nowhere, so then you are where the other is, away from it or not. */
export function self(): Self {
  const f = front(), e = elsewhere()
  if (!e || f.p?.shared && e.lead <= 0) return f
  const { t } = e
  return { p: e.p, sid: t.session ?? '', file: t.file ? { path: t.file, diff: !!t.diff } : undefined, on: t.on === 'phone' ? 'phone' : 'computer', away: t.away }
}

/** Of your other devices that have something of a server in front, the one you used last, and by how much it leads this
 *  window. One that is out of sight never leads. */
function elsewhere(): { t: There; p: Project; lead: number } | undefined {
  let best: { t: There; p: Project; lead: number } | undefined
  for (const [host, all] of here) {
    const own = ownEntry(host)?.active ?? 0
    for (const t of all) {
      const p = t.other && t.project ? local(host, t.project) : undefined
      const lead = (t.active ?? 0) - own - (t.away ? 1e13 : 0)
      if (p && (!best || lead > best.lead)) best = { t, p, lead }
    }
  }
  return best
}

/** Whether someone is away: where they show is what they left open, and their face is dimmed there. */
export const isAway = (host: string, id: string): boolean => places(host).some(t => t.person === id && !!t.away && shows(t, hosts()[host]?.person))

/** The people who have a project open, other than you, and the ones looking at one of its sessions. */
export function present(p: Project, sid?: string): string[] {
  const sh = p.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const out = new Set<string>()
  for (const t of places(sh.host)) if (shows(t, me) && t.project === sh.id && (!sid || t.session === sid)) out.add(t.person)
  return [...out]
}

/** Whether someone, or another device of yours, has a project of this computer in front now: Still doesn't restart by
 *  itself then. A window that is out of sight is away, and holds nothing off. */
export const visited = (): boolean => (here.get(beside.host) ?? []).some(t => !!t.project && !t.away && (t.person !== hosts()[beside.host]?.person || !!t.other))

/** What another device of yours is, as it says itself. */
export function deviceOf(host: string, me: string): 'phone' | 'computer' | undefined {
  const t = here.get(host)?.find(t => t.other && t.person === me && shows(t, me))
  return t ? (t.on === 'phone' ? 'phone' : 'computer') : undefined
}

/** The server a session is shared through: the one it lives on, or the one that shows it from this computer. */
export const sharedOn = (s: Session | undefined): string | undefined => s?.host ?? proj(s?.project)?.shared?.host

/** The server to ask about a session and to send its messages through: the one it lives on, or for one of this computer's
 *  own that is shared, the one that shows it to the others. That one knows who wrote what, and keeps two who write apart.
 *  The way to it leads over the internet though, and back: while that is slow, this computer does without. */
export const through = (s: Session): string | undefined => {
  const on = sharedOn(s)
  return s.host ?? (isOnline(on) && (slow.get(on!) ?? 0) < Date.now() ? on : undefined)
}
const slow = new Map<string, number>()
/** What a server says of a session of this computer's own, if it says so soon. */
export function soon<T>(host: string, answer: Promise<T>): Promise<T> {
  return new Promise((ok, fail) => {
    const late = setTimeout(() => { slow.set(host, Date.now() + 120_000); fail(new Error('slow')) }, 2500)
    answer.then(ok, fail).finally(() => clearTimeout(late))
  })
}

/** Who types in a session now, if it is someone else. */
export function typist(sid: string): string | undefined {
  const t = typing.get(sid), on = sharedOn(sess(sid))
  if (!t || !on || t.until <= Date.now() || t.person === hosts()[on]?.person) return
  return t.person
}

/** Everyone else who writes in a session now: in its terminal, or in a box of their own (`Reader`). */
export function writers(sid: string): string[] {
  const now = Date.now(), t = typist(sid), me = hosts()[sharedOn(sess(sid)) ?? '']?.person
  return [...new Set([...(t ? [t] : []), ...[...writing.get(sid) ?? []].filter(([id, until]) => until > now && id !== me).map(([id]) => id)])]
}

/** The same for a session's chat, which is kept among the sessions under a key of its own. */
export function talkers(host: string, room: string): string[] {
  const now = Date.now(), me = hosts()[host]?.person
  return [...writing.get(roomKey(host, room)) ?? []].filter(([id, until]) => until > now && id !== me).map(([id]) => id)
}
const roomKey = (host: string, room: string): string => `${host}\n${room}`

const shownWriters = new Map<string, string>(), ends = new Map<string, number>()

/** Shows who writes in a session where it shows, when that has changed, and looks again when the first of it runs out. */
function wrote(sid: string, all = () => writers(sid)): void {
  const now = Date.now(), who = all().join()
  clearTimeout(ends.get(sid))
  const next = [typing.get(sid)?.until ?? 0, ...writing.get(sid)?.values() ?? []].filter(t => t > now)
  if (next.length) ends.set(sid, window.setTimeout(() => wrote(sid, all), Math.min(...next) - now + 20))
  if (who === (shownWriters.get(sid) ?? '')) return
  shownWriters.set(sid, who)
  terms.get(sid)?.typing(inWords(sid))
  changed(false)
}

/** Others hear every so often that you write, and believe it for twice that. */
const WRITES = 2500
const said = new Map<string, number>()

/** Tells whoever shares a session that you write in it, or that you have stopped: never what. A server says by itself
 *  who types in its terminal, so this is for a box of one's own, and for the app's own terminal, whose keys (`keys`)
 *  don't pass the server. */
export const write = (sid: string, on: boolean, keys = false): void => announce(sharedOn(sess(sid)), sid, on, { session: sid, keys })
/** The same for a session's chat. */
export const writeRoom = (host: string, room: string, on: boolean): void => announce(host, roomKey(host, room), on, { room })

function announce(host: string | undefined, key: string, on: boolean, where: object): void {
  const last = said.get(key) ?? 0, now = Date.now()
  if (!host || !online.has(host) || (on ? now - last < WRITES : !last)) return
  if (on) said.set(key, now)
  else said.delete(key)
  if (!(here.get(host) ?? []).some(t => t.person !== hosts()[host]?.person)) return // nobody to tell
  void rpc('session.writing', { host, on, ...where }).catch(() => {}) // a server from before it
}

/** Who else is in a project, and what each of them is doing. */
export function whereabouts(p: Project): { id: string; name: string; what: string; sid?: string }[] {
  const sh = p.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const out = new Map<string, { id: string; name: string; what: string; sid?: string; rank: number }>()
  for (const t of places(sh.host)) {
    if (!shows(t, me) || t.project !== sh.id) continue
    const s = t.session ? sess(t.session) : undefined
    const away = !!t.away, left = s?.name ?? (t.file ? basename(t.file) : '')
    const what = away ? (left ? tr('away, with {name} open', { name: left }) : tr('away'))
      : s ? (writers(s.id).includes(t.person) ? tr('typing in {name}', { name: s.name }) : tr('in {name}', { name: s.name }))
      : t.file ? (t.diff ? tr('looking at changes to {file}', { file: basename(t.file) }) : tr('reading {file}', { file: basename(t.file) })) : tr('in the workspace')
    // Of several devices, the one with something in front speaks for them.
    const rank = s ? 2 : t.file ? 1 : 0
    if (rank >= (out.get(t.person)?.rank ?? 0)) out.set(t.person, { id: t.person, name: t.other ? (t.on === 'phone' ? tr('Your phone') : tr('Your computer')) : person(sh.host, t.person), what, sid: s?.id, rank })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ------------------------------------------------------------ joining

const LINK = /still:\/\/join\/\S+/

/** The name and email this Mac goes by on a server it has joined, to offer them for the next. */
export function known(): { name: string; email: string } {
  for (const h of Object.values(hosts())) { const me = h.people?.[h.person]; if (me) return { name: me.name, email: me.email ?? '' } }
  return { name: '', email: '' }
}

/** Whoever shows the servers (the Settings page) is told when something of them changes. */
let watcher: (() => void) | undefined
export const watch = (f: () => void): void => { watcher = f }
/** Something of a server changed. With `layout` off nothing came or went (someone moved, a session has a new
 *  name), and only what shows that is drawn again: the lists, the bars and the faces, not every pane and window. */
function changed(layout = true): void {
  invalidate('sidebar', 'headers', 'toolbar', 'presence')
  if (layout) invalidate('canvas')
  afterRender(popFaces)
  watcher?.()
}

/** Who has a file of a project in front, or its changes: whoever else it is, by id. With a path ending in a
 *  slash, whoever has anything under it. */
export function readers(p: Project | undefined, path: string, diff = false): string[] {
  const sh = p?.shared
  if (!sh) return []
  const me = hosts()[sh.host]?.person
  const out = new Set<string>()
  for (const t of places(sh.host)) {
    if (!shows(t, me) || t.project !== sh.id || !t.file) continue
    if (reads(t.file, !!t.diff, path, diff)) out.add(t.person)
  }
  return [...out]
}

const reads = (file: string, changes: boolean, path: string, diff: boolean): boolean =>
  path.endsWith('/') ? file.startsWith(path) : file === path && changes === diff

/** Whether that file, or something under that folder, is what you have in front yourself. */
export function reading(p: Project | undefined, path: string, diff = false): boolean {
  const f = self()
  return !!p && f.p === p && !!f.file && reads(f.file.path, f.file.diff, path, diff)
}

/** Joins with a link and the name to go by: on a phone, and to test sharing between two copies of the app, which
 *  offers it nowhere. */
export async function join(link: string, name: string, email = ''): Promise<boolean> {
  const found = link.match(LINK)?.[0]
  name = name.trim()
  if (!found) { toast(tr('That isn’t an invite link. It starts with still://join/'), true); return false }
  if (!name) { toast(tr('Enter your name, so your team knows who joined.'), true); return false }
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
  if (!addr || !login || !password) { toast(tr('Enter the server’s address, your login and your password.'), true); return false }
  try {
    const found = await rpc<{ pin: string; name: string; fingerprint: string }>('connect.probe', { addr })
    if (await alert(tr('Sign in to {name}?', { name: found.name || addr }), tr('Its fingerprint is {fingerprint}. It should match the one the server shows when it starts, and the one under Account in its web page.', { fingerprint: found.fingerprint }), [tr('Sign In'), tr('Cancel')]) !== 0) return false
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
  for (const c of Object.values(hosts())) if (c.cloud && c.pin === h.id) twice(c.id)
  save()
  await sync(h.id)
  void loadTalk(h.id) // the server said it was up before this computer knew of it
  const p = ws.projects.find(x => x.shared?.host === h.id && (!res.project || x.shared.id === res.project))
  if (p) activate(p.canvas)
  else toast(tr('You’re in. {name} has no workspaces for you yet.', { name: h.name }))
  changed()
}

/** Connects to every server this Mac has joined. Each says `up` when it answers. The computers of a Still
 *  Cloud account are connected to once Still Cloud has said which of them are on (`followCloud`). */
export function connectAll(): void {
  for (const h of Object.values(hosts())) if (!h.off && !followed(h)) void rpc('connect.open', { host: h.id, addrs: h.addrs, device: h.device }).catch(() => {})
}

/** Switches a server on or off. Off, Still holds no connection to it and shows nothing of its projects; on
 *  again, they are back as they were. What runs there is untouched either way. */
export function setServer(host: string, on: boolean): void {
  const h = hosts()[host]
  if (!h || !h.off === on) return
  h.off = on ? undefined : true
  if (on) {
    if (followed(h)) { away.delete(host); void followCloud() }
    else void rpc('connect.open', { host, addrs: h.addrs, device: h.device }).catch(() => {})
    // With nothing in front, its first project comes there.
    const next = fallbackCanvas()
    if (next && !(ws.active && ws.canvases[ws.active])) activate(next)
  } else {
    opened.delete(host)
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
  if (ask && await alert(h.name ? tr('Forget {name}?', { name: h.name }) : tr('Forget this server?'), sentences(tr('It and its workspaces go from this Still. They stay on the server for everyone else, and what you run there runs on.'),
    mobile ? tr('To come back you need a new invite.') : pc ? tr('To come back, sign in with your login again.') : tr('Still on a Mac can’t come back to it.')), [tr('Forget'), tr('Cancel')], 0) !== 0) return
  for (const p of ws.projects.filter(x => x.shared?.host === host)) drop(p)
  delete ws.hosts?.[host]
  forgetTalk(host)
  gone(host)
  synced.delete(host)
  opened.delete(host)
  away.delete(host)
  void rpc('connect.forget', { host }).catch(() => {})
  save()
  changed()
}

/** A server no longer answers, or is no longer asked. */
function gone(host: string): void {
  online.delete(host)
  here.delete(host)
  conns.delete(host)
  told = ''
  // What it hadn't answered may never have reached it: it is said again when the server is back.
  for (const [sid, u] of unanswered) if (u.host === host) { if (agreed.get(sid) === u.now) agreed.set(sid, u.was); unanswered.delete(sid) }
}

/** Invites someone to a computer of the account by their email. In a browser, a server's owner gets a link that
 *  makes an account for one new person, with the whole of the server. */
export async function invite(host: string): Promise<void> {
  if (hosts()[host]?.cloud) return inviteTo(host)
  try {
    const r = await rpc<{ link: string }>('invite.create', { host })
    await rpc('clip.write', { text: r.link })
    toast(tr('Invite link copied. Send it to one person: it lets them in once, within a week.'))
  } catch (e) { toast(String((e as Error).message), true) }
}

// ------------------------------------------------------------ Still Cloud
//
// An account at Still Cloud links computers, each running a server of its own, and Still Cloud passes a
// connection through to whichever of them is on. Signed in to the account, this app has one server for each
// computer: the same as one it joined by link, but found, named and let in on the account's word. The app keeps
// the sign-in (`cloud.signin`, `cloud.computers`, `cloud.signout`); the page never holds it.

/** Still Cloud's own address. */
export const CLOUD = 'https://stilldesk.dev'

export interface CloudAccount { id: string; name: string; email: string; standing: string; may: boolean; left: string; price?: string; /** It pays nothing, and may be asked for support. */ give?: boolean; /** A mark of their picture, which changes with it. */ picture?: string }
/** Somebody lets you in to a computer of theirs, once you accept. */
export interface CloudInvite { id: string; owner: string; name: string }
/** Someone who was invited to a computer: `in` once they accepted, `late` when they didn't in time. */
export interface Guest { id: string; email: string; name?: string; in?: boolean; late?: boolean; paused?: boolean }
export interface CloudComputer { id: string; name: string; os?: string; online: boolean; summary: string; people?: Guest[]; /** Somebody else's, who invited you to it. */ guest?: boolean }
interface Listing { url: string; account: CloudAccount; computers: CloudComputer[]; invites?: CloudInvite[]; here?: Here; /** What Still Cloud calls the list as it stands: `hearNews`. */ at?: string }
interface Here { computer: string; hand: string; on: boolean; shared: boolean }

/** The account and its computers, as Still Cloud last said. */
let cloud: Listing | undefined
/** Still Cloud didn't answer the last time it was asked. */
let cloudDown = false
/** Whether there is an account to ask about: until someone signs in, nothing is asked again. */
let following = false
/** The computers a connection was asked for. */
const opened = new Set<string>()
/** Why a computer that is on isn't connected to: its server turned this app away, or (`direct`) this app has
 *  joined that server by link as well, and uses that connection. */
const away = new Map<string, string>()
/** What the last try to reach a computer came to, while it is on and still being tried. */
const tried = new Map<string, string>()
let cloudTimer = 0, asking: Promise<void> | undefined, comingOn = 0
/** How often in a row this computer's own server is asked about soon, and Still Cloud while it hasn't answered yet. */
const SOON = 8, EARLY = 20
let heard = false, early = 0
/** How often in a row Still Cloud didn't answer, and a computer that is on couldn't be reached. */
let downs = 0
const fails = new Map<string, number>()

/** Whether a server is a computer this app reaches through its own sign-in to Still Cloud, and so connects to
 *  when Still Cloud says it is on. In a browser the page Still Cloud serves does that for itself (`web/src/cloud.ts`). */
const followed = (h: Host | undefined): boolean => !!h?.cloud && !boot.web

/** Which of the account's computers this one is, or nothing: linked by its button, or by hand with still-cloud-connector. */
export function cloudHere(): string {
  const { computer = '', hand = '' } = cloud?.here ?? {}
  return [computer, hand].find(id => id && cloud!.computers.some(c => c.id === id)) ?? ''
}
/** Whether this app linked this computer itself, and so can take it off the account again. */
export const cloudMine = (): boolean => !!cloud?.here?.computer && cloudHere() === cloud.here.computer

/** Whether this computer can be opened from elsewhere, or sharing it is switched off. */
export const cloudShared = (): boolean => cloud?.here?.shared !== false

/** Switches sharing this computer off for everyone, or on again. It stays linked, and nothing stops running. */
export async function shareThis(on: boolean): Promise<void> {
  try {
    const now = await rpc<Here>('cloud.share', { on })
    if (cloud) cloud.here = now
  } catch (e) { toast(String((e as Error).message), true) }
  comingOn = 0
  invalidate('sidebar', 'headers')
  await followCloud(true)
}

/** Invites someone to a computer of the account. What that lets them do is said where the email is asked for. */
async function inviteTo(host: string): Promise<void> {
  inviteDialog(async email => (await rpc<{ contacts: Contact[] }>('cloud.contacts', { email })).contacts, async email => {
    const r = await people('invite', { id: host, email })
    if (!r) return false
    if (r.link) await rpc('clip.write', { text: r.link })
    toast(r.link ? tr('Invite link copied. Send it to one person: it lets them in once, within a week.') : tr('Invitation sent to {email}.', { email }))
    return true
  }, () => cloud?.computers.find(c => c.id === host)?.people ?? [])
}

/** Removes an owned computer from the cloud account on every device, even while that computer is offline. */
export async function removeComputer(c: CloudComputer): Promise<void> {
  if (c.guest) return
  if (await alert(tr('Remove {name} from Still Cloud?', { name: c.name }), tr('All devices lose access through Still Cloud. Your sessions keep running; sessions started by guests end. You can link it again later.'), [tr('Remove'), tr('Cancel')], 0) !== 0) return
  try { await rpc('cloud.unlink', { id: c.id }) } catch (e) { toast((e as Error).message, true); return }
  await followCloud(true)
}

/** Keeps someone out for now, or lets them back in. They stay invited, and what they started runs on. */
export const pauseGuest = (g: Guest): Promise<unknown> => people('pause', { id: g.id, on: !g.paused })
export async function removeGuest(g: Guest): Promise<void> {
  if (await alert(tr('Remove {name}?', { name: g.name || g.email }), tr('What they have open closes at once, and the sessions they started stop.'), [tr('Remove'), tr('Cancel')], 0) === 0) await people('remove', { id: g.id })
}

/** Calls a computer of the account something else, for everyone who opens it. */
export async function renameComputer(c: CloudComputer, to?: string): Promise<void> {
  const raw = to !== undefined ? to : (await prompt(tr('Rename computer'), tr('Everyone who can open it sees this name.'), [{ value: c.name }], tr('Rename')))?.[0]
  const name = raw?.replace(/\s+/g, ' ').trim()
  if (!name || name === c.name) return
  const was = c.name
  c.name = name
  if (c.id === cloudHere()) { ws.computer = name; save() }
  if (ws.hosts?.[c.id]) ws.hosts[c.id].name = name
  invalidate('sidebar')
  if (!await people('rename', { id: c.id, name })) {
    c.name = was
    if (c.id === cloudHere()) { ws.computer = was; save() }
    if (ws.hosts?.[c.id]) ws.hosts[c.id].name = was
    invalidate('sidebar')
  }
}

/** What this computer is called: as Still Cloud has it once it is linked there, where everyone who can open it sees
 *  the name, else as its person named it here. Nothing while it has no name of its own. */
export const hereName = (): string => cloud?.computers.find(c => c.id === cloudHere())?.name ?? ws.computer ?? ''

/** Names this computer before it is linked. The name is kept here, and is its name at Still Cloud too once it is
 *  linked there (`linkHere`). */
export function renameHere(to: string): void {
  const name = to.replace(/\s+/g, ' ').trim()
  if (!name || name === ws.computer) return
  ws.computer = name
  save()
  invalidate('sidebar')
}

/** Takes a project off the server it is shared from, for everyone. Its folder stays as it is. */
export async function stopSharing(host: string, id: string, name: string): Promise<void> {
  if (await alert(tr('Stop sharing “{name}”?', { name }), tr('Everyone loses it, and what runs in it is stopped. Its folder stays as it is.'), [tr('Stop Sharing'), tr('Cancel')], 0) !== 0) return
  try { await rpc('project.remove', { host, id }) } catch (e) { toast(String((e as Error).message), true) }
}

/** Keeps a project from everyone but you, or shares it with them again. What runs in it runs on. */
export async function pauseProject(p: Project): Promise<void> {
  const { host, id } = p.shared!
  try { await rpc('project.update', { host, id, paused: !p.paused }) } catch (e) {
    const old = /needs a name/.test(String((e as { said?: string }).said)) // from before it could
    toast(old ? tr('Update Still on that computer first.') : String((e as Error).message), true)
  }
}

export async function people(act: 'invite' | 'rename' | 'pause' | 'remove', of: { id: string; email?: string; name?: string; on?: boolean }): Promise<{ link?: string } | undefined> {
  try {
    const r = await rpc<{ link?: string }>('cloud.people', { act, ...of })
    await followCloud(true)
    return r
  } catch (e) { toast(String((e as Error).message), true) }
}

/** Links this computer to the account: the native side fetches what connects it and runs it while Still is open.
 *  Answers once it is online, or a few seconds later all the same. */
export async function linkHere(): Promise<boolean> {
  try { await rpc('cloud.link') } catch (e) { toast(String((e as Error).message), true); return false }
  for (let i = 0; i < 10; i++) {
    await followCloud()
    const id = cloudHere()
    if (id && online.has(id)) break
    await new Promise(r => setTimeout(r, 700))
  }
  // A name it was given before it was linked is its name there too.
  const id = cloudHere(), name = ws.computer
  if (id && name && cloud?.computers.find(c => c.id === id)?.name !== name) await people('rename', { id, name })
  return true
}

export async function unlinkHere(ask = true): Promise<void> {
  if (ask && await alert(tr('Unlink this {computer}?'), tr('Your other devices and the people you invited can’t reach it any more, and sessions they started on it end. Yours go on.'), [tr('Unlink'), tr('Cancel')], 0) !== 0) return
  try { await rpc('cloud.unlink') } catch (e) { toast(String((e as Error).message), true); return }
  await followCloud()
}

/** Shows a project of this computer to the account's other devices, and to whoever was invited to it. */
export async function shareHere(p: Project): Promise<void> {
  const host = cloudHere(), root = p.roots.find(r => !r.host)
  if (!host || !root) return
  if (!online.has(host)) { toast(tr('This {computer} isn’t connected to Still Cloud yet. Try again in a moment.'), true); return }
  try { await rpc('project.add', { host, path: root.path, name: p.name }) } catch (e) { toast(String((e as Error).message), true) }
}

/** How it stands with Still Cloud, for whoever shows it. */
export const cloudNow = (): { account?: CloudAccount; computers: CloudComputer[]; invites: CloudInvite[]; url: string; down: boolean; computer: (id: string) => CloudComputer | undefined; away: (id: string) => string | undefined } =>
  ({ account: cloud?.account, computers: cloud?.computers ?? [], invites: cloud?.invites ?? [], url: cloud?.url ?? '', down: cloudDown, computer: id => cloud?.computers.find(c => c.id === id), away: id => away.get(id) })

/** What stands between this app and a computer of the account, in the order one would check. `wait` says
 *  that the connection is being made. */
export function cloudState(host: Host): { text: string; wait: boolean } {
  const c = cloud?.computers.find(x => x.id === host.id), why = away.get(host.id)
  const say = (text: string, wait = false) => ({ text, wait })
  const unreachable = tr('Still Cloud can’t be reached. Still keeps trying.')
  if (online.has(host.id)) return say(tr('Connected through Still Cloud.'))
  if (!cloud) return cloudDown ? say(unreachable) : heard ? say(tr('Sign in to Still Cloud to reach it.')) : say(tr('Connecting…'), true)
  if (!cloud.account.may) return say(tr('Your Still Cloud plan has ended. Subscribe on your account page to reach it.'))
  if (why === 'direct') return say(tr('This {computer} has joined it by link as well, and uses that connection.'))
  if (why) return say(tr('It is on, but didn’t let this {computer} in: {why}', { why: hear(why) }))
  if (c && c.id === cloudHere() && !cloudShared()) return say(tr('Sharing is off'))
  if (c && !c.online) return say(hear(c.summary) || tr('Offline.'))
  return cloudDown ? say(unreachable) : say(hear(tried.get(host.id)) || tr('Connecting…'), true)
}

/** Whether a server isn't connected yet, but is being connected to: neither on nor off. */
export const connecting = (host: string): boolean => { const h = hosts()[host]; return !!h?.cloud && !online.has(host) && cloudState(h).wait }

/** How a computer shows, by what its row goes by ('' is this one; the user's choice of colors): `on` in green, one that
 *  answers, or this one while it is shared; `wait` in amber, on its way there; `off` in grey, out of reach; and '' in
 *  the color of the text, this one while it isn't shared. */
export function deviceState(host: string): 'on' | 'wait' | 'off' | '' {
  const id = host || cloudHere()
  if (!host && (!id || !cloudShared())) return ''
  return online.has(id) ? 'on' : connecting(id) ? 'wait' : 'off'
}

/** The same in a sentence. */
export function deviceSays(host: string): string {
  const id = host || cloudHere(), x = hosts()[id]
  if (!id) return tr('Not linked yet, so nobody can open it from elsewhere.')
  if (!x) return online.has(id) ? '' : tr('not connected')
  return x.cloud ? cloudState(x).text : [x.addrs[0], online.has(id) ? '' : tr('not connected')].filter(Boolean).join(' · ')
}

/** What a terminal says while its server can't be reached: what Still Cloud knows of it, such as a paused access. */
export function whyAway(host: string): string {
  const c = hosts()[host]?.cloud ? cloud?.computers.find(x => x.id === host) : undefined
  return c && !c.online && hear(c.summary) || tr('Waiting for the server…')
}

const STANDING: Record<string, Constant> = { active: 'Subscribed', past_due: 'Payment failed', ended: 'Trial ended', canceled: 'Canceled', suspended: 'Suspended' }
/** An account's plan, in a word or two. One that pays nothing has none (the user's choice), and nothing is said of it. */
export const cloudPlan = (a: CloudAccount): string => a.standing === 'trial' ? tr('Trial · {left}', { left: hear(a.left) }) : STANDING[a.standing] ? tr(STANDING[a.standing]) : ''

/** Lets a computer's connection go, and leaves the computer among the servers. */
function letGo(host: string): void {
  if (!opened.delete(host) && !online.has(host)) return
  void rpc('connect.forget', { host }).catch(() => {})
  if (online.has(host)) { gone(host); changed() }
}

/** This app has joined the server of one of the account's computers by link too: that connection is the one
 *  used, and the computer's projects show once. */
function twice(host: string): void {
  away.set(host, 'direct')
  for (const p of ws.projects.filter(x => x.shared?.host === host)) drop(p)
  synced.delete(host)
  letGo(host)
}

const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** When the request that waits for news was made, or 0. */
let listening = 0

/** Has Still Cloud say when something of the account's computers changes: it holds the request until then, so a computer
 *  that comes on or goes off shows at once, also in a window nobody looks at. The list is still asked for every so
 *  often, for what isn't news, and because a request can be lost with its network. Still Cloud from before this
 *  has no mark on its list, and is only asked. */
async function hearNews(): Promise<void> {
  // One that was made longer ago than Still Cloud holds it went down with its network, or while this computer slept.
  if (!following || !cloud?.at || listening && Date.now() - listening < 30_000) return
  const since = cloud.at, began = listening = Date.now()
  const at = await rpc<{ at?: string } | null>('cloud.changes', { since }).then(x => x?.at, () => undefined)
  const took = Date.now() - began
  await pause(at === undefined || at === since && took < 1000 ? 2000 : Math.max(0, 300 - took)) // never a request after the other
  if (listening !== began) return
  listening = 0
  if (at === since) void hearNews()
  else if (following) await followCloud(true) // which listens again
}

/** Asks which computers the account has and which of them are on, and brings the servers in line: one for each
 *  computer, connected to while it is on and the account may reach it. */
export async function followCloud(fresh = false): Promise<void> {
  if (boot.web) {
    // The browser owns its connections, but the shared UI needs the account's ownership and invitation data.
    try {
      const was = JSON.stringify([cloud, cloudDown])
      cloud = await rpc<Listing>('cloud.computers')
      heard = following = true
      cloudDown = false
      downs = 0
      let renamed = false // from another device
      for (const c of cloud.computers) { const h = hosts()[c.id]; if (h && h.name !== c.name) { h.name = c.name; renamed = true } }
      if (renamed) save()
      if (JSON.stringify([cloud, cloudDown]) !== was) { invalidate('sidebar', 'headers'); watcher?.(); sayAway() }
      void hearNews()
    } catch {
      // A server's own page has no account to ask about. One request that is lost isn't said: a phone that was just
      // picked up has no network for a moment.
      clearTimeout(cloudTimer)
      if (!following) return
      if (downs++ && !cloudDown) { cloudDown = true; invalidate('sidebar', 'headers'); watcher?.(); sayAway() }
      cloudTimer = window.setTimeout(() => void followCloud(), Math.min(15_000, 1000 * 2 ** downs))
    }
    return
  }
  // After a change, an answer that was asked for before it won't do.
  while (asking) { if (!fresh) return; await asking }
  clearTimeout(cloudTimer)
  let now: Listing | null | undefined
  asking = rpc<Listing | null>('cloud.computers').then(x => { now = x }, () => {})
  await asking
  asking = undefined
  if (now !== undefined) { heard = true; downs = 0 }
  const before = JSON.stringify([cloud, cloudDown])
  if (now === undefined) {
    // Still Cloud can't be reached. What is connected stays so; it is asked again in a while. Only somebody who is
    // signed in hears of it.
    cloudDown = following = true
  } else if (!now) {
    // Nobody is signed in, or Still Cloud no longer takes the sign-in. The computers stay, out of reach.
    cloud = undefined
    beside.host = ''
    cloudDown = false
    following = false
    for (const h of Object.values(hosts())) if (h.cloud) letGo(h.id)
  } else {
    const was = cloud
    cloud = now
    beside.host = cloudMine() ? cloudHere() : ''
    cloudDown = false
    following = true
    let layout = false
    const listed = new Set(now.computers.map(c => c.id))
    // A computer that was unlinked from the account goes, with its projects.
    for (const h of Object.values(hosts())) if (h.cloud && !listed.has(h.id)) { await forgetServer(h.id, false); layout = true }
    for (const c of now.computers) {
      let h = hosts()[c.id]
      if (!h) { h = (ws.hosts ??= {})[c.id] = { id: c.id, name: c.name, addrs: [], device: '', person: '', os: c.os, cloud: true }; layout = true }
      if (!h.cloud) continue
      // This one shows as this computer from the start, not as another until it is connected. An older Settings, which
      // listed it with the others, may have switched it off.
      if (c.id === cloudHere() && (!h.self || h.off)) { h.self = true; h.off = undefined; layout = true }
      if (h.name !== c.name) { h.name = c.name; layout = true }
      // Off and on again is a new start: whatever kept this app out may be gone. So is leaving the server that
      // was joined by link as well.
      const direct = h.pin ? hosts()[h.pin] : undefined
      if (away.get(c.id) === 'direct' ? !direct || direct.off : c.online && !was?.computers.find(x => x.id === c.id)?.online) away.delete(c.id)
      const want = c.online && now.account.may && !h.off && !away.has(c.id)
      if (!c.online) { tried.delete(c.id); fails.delete(c.id) }
      if (!want) letGo(c.id)
      else if (!opened.has(c.id)) {
        opened.add(c.id)
        // It says `up` when it answers. One that doesn't is asked again in a moment, a few times, and then each time round.
        void rpc('connect.open', { host: c.id, cloud: true }).then(() => { tried.delete(c.id); fails.delete(c.id) }, e => {
          opened.delete(c.id)
          const n = (fails.get(c.id) ?? 0) + 1
          fails.set(c.id, n)
          if (n < 4) window.setTimeout(() => void followCloud(), 1000 * 2 ** n)
          const why = String((e as Error)?.message ?? '')
          if (tried.get(c.id) !== why) { tried.set(c.id, why); invalidate('sidebar', 'headers'); watcher?.() }
        })
      }
    }
    if (layout) { save(); changed() }
  }
  if (JSON.stringify([cloud, cloudDown]) !== before) { invalidate('sidebar', 'headers'); watcher?.(); sayAway() }
  if (following || Object.values(hosts()).some(h => h.cloud)) {
    // This computer's own server starts with Still and is on a moment later: asked about again soon, a few times.
    const self = cloudHere(), soon = !!self && cloudShared() && !cloud?.computers.find(c => c.id === self)?.online && comingOn < SOON
    comingOn = soon ? comingOn + 1 : self && comingOn < SOON ? 0 : comingOn
    // And when Still opens at login, the network comes a moment after the apps: until Still Cloud has answered once
    // it is asked every other second, whether or not anybody looks at the window.
    const unheard = !heard && early++ < EARLY
    // Out of reach, it is asked again soon also in a window out of sight: what that shows of the computers is old.
    cloudTimer = window.setTimeout(() => void followCloud(), soon ? (comingOn < 3 ? 600 : 1500) : unheard ? 2000 : cloudDown ? Math.min(15_000, 2000 * 2 ** downs++) : document.hidden ? 60_000 : 10_000)
  }
  if (!cloudDown) void hearNews()
}

/** Signs this app in to a Still Cloud account. Its computers come as servers, and stay through restarts. */
export async function cloudSignIn(url: string, email: string, password: string): Promise<boolean> {
  url = (url.trim() || CLOUD).replace(/\/+$/, '')
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url
  email = email.trim()
  if (!url || !email || !password) { toast(CLOUD ? tr('Enter your email and your password.') : tr('Enter Still Cloud’s address, your email and your password.'), true); return false }
  try { await rpc('cloud.signin', { url, email, password }) } catch (e) { toast(String((e as Error).message), true); return false }
  away.clear()
  following = true
  await followCloud()
  return true
}

/** Signs this app in through the browser, where Google and a password manager are. It takes as long as the person
 *  does: `cloudCallOff` ends the wait. */
export async function cloudBrowser(url = ''): Promise<boolean> {
  try { await rpc('cloud.browser', { url: url || CLOUD }) } catch (e) {
    const why = String((e as Error).message ?? '')
    if (why) toast(why, true) // none: it was called off
    return false
  }
  away.clear()
  following = true
  await followCloud()
  return true
}
export const cloudCallOff = (): void => { void rpc('cloud.calloff').catch(() => {}) }

/** Signs this app out of Still Cloud. The account's computers go from it, with their projects; nothing stops
 *  running on them. */
export async function cloudSignOut(ask = true): Promise<void> {
  if (ask && await alert(tr('Sign out of Still Cloud?'), tr('Your computers and their workspaces go from this {computer}. Nothing stops running on them.'), [tr('Sign Out'), tr('Cancel')]) !== 0) return
  if (boot.web) { await rpc('web.signout').catch(() => {}); return } // the page itself goes
  await rpc('cloud.signout').catch(() => {})
  cloud = undefined
  cloudDown = false // nobody is left for whom it is out of reach
  following = false
  clearTimeout(cloudTimer)
  for (const h of Object.values(hosts())) if (h.cloud) await forgetServer(h.id, false)
  invalidate('sidebar', 'headers')
  watcher?.()
}

// ------------------------------------------------------------ this Mac's copy of a server's state

async function sync(host: string): Promise<void> {
  const h = hosts()[host]
  if (!h) return
  // The first time since Still opened it is read whole: what the server holds stands over what was saved here.
  try {
    const msg = await rpc<StateMsg>('state.sync', { host, rev: synced.has(host) ? h.rev ?? 0 : 0, autos: true })
    h.asks = msg.asks || undefined
    h.autos = msg.autos || undefined
    apply(host, msg)
    synced.add(host)
  } catch { return /* it comes again when the server is back */ }
  if (!h.self) { if (h.autos) autoLink.there(host); return }
  void rpc('app.here', { host }).then(() => { if (h.autos) autoLink.here(host) }, () => {}) // this app does what its person asks of its sessions from elsewhere
  for (const p of ws.projects) if (p.own && p.shared?.host === host) oneName(p)
}

const personOf = (x: SPerson) => ({ name: x.name, email: x.email, avatar: x.avatar, admin: x.admin })

function apply(host: string, msg: StateMsg): void {
  const h = hosts()[host]
  if (!h || !msg) return
  const fresh: Session[] = []
  // A project or a session that comes or goes lays the canvas out again; anything else is drawn where it shows.
  let layout = !!msg.full, people = !!msg.full
  if (msg.full) {
    h.people = {}
    for (const x of msg.full.people) h.people[x.id] = personOf(x)
    // Through Still Cloud a server can't tell that this app is beside it. The native side knows which computer it linked.
    h.self = (h.cloud ? host === cloudHere() : !!msg.full.app && samePath(msg.full.app + '/runs', boot.runs)) || undefined
    const projects = new Set(msg.full.projects.map(x => x.id)), sessions = new Set(msg.full.sessions.map(x => x.id))
    for (const p of [...ws.projects]) if (p.shared?.host === host && !projects.has(p.shared.id)) drop(p)
    for (const s of Object.values(ws.sessions)) if (s.host === host && !sessions.has(s.id)) forget(s.id)
    for (const x of msg.full.projects) putProject(h, x)
    for (const x of msg.full.sessions) putSession(h, x, fresh)
  }
  for (const c of msg.changes ?? []) {
    if (c.kind === 'person') { people = true; if (c.value) (h.people ??= {})[c.id] = personOf(c.value); else delete h.people?.[c.id] }
    else if (c.kind === 'project') { layout = true; if (c.value) putProject(h, c.value); else { const p = local(host, c.id); if (p) drop(p) } }
    else if (c.value) { layout ||= !sess(c.id); putSession(h, c.value, fresh) }
    else if (sess(c.id)?.host === host) { layout = true; forget(c.id) }
  }
  if (people) peopleChanged(host)
  h.rev = msg.rev
  save()
  changed(layout)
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
  delete p.paused
}

function putProject(h: Host, x: SProject): void {
  if (x.auto && h.self) return // here they are projects of their own
  let p = local(h.id, x.id)
  // A server on this computer shares a folder that a project here already has: they are one project.
  if (!p && h.self) {
    p = ws.projects.find(q => !q.shared && q.roots.some(r => !r.host && samePath(r.path, x.path)))
    if (p) { p.own = true; p.shared = { host: h.id, id: x.id } }
  }
  if (p) p.paused = x.paused || undefined
  if (p?.own) { oneName(p, x.name); return } // its folders are this computer's
  if (!p) {
    const cid = uid(), g = newGroup()
    p = { id: uid(), name: x.name, canvas: cid, sessions: [], open: true, shared: { host: h.id, id: x.id }, roots: [{ id: uid(), path: x.path, name: basename(x.path), host: h.id }] }
    p.paused = x.paused || undefined
    if (x.auto) { p.autos = true; p.roots[0].git = null }
    // Opened on this computer from another one: it is this app's, as if it had been opened here.
    if (h.self) { p.own = true; p.shared!.name = x.name; delete p.roots[0].host }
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
    void rpc<any>('git.info', { path: x.path, host: root.host }).then(i => { root.git = i?.git ? { top: i.top, branch: i.branch, worktree: i.worktree } : null; save(); invalidate('sidebar', 'toolbar', 'changes') }).catch(() => { root.git = undefined })
  }
}

/** A project of this computer goes by one name here and on the server that shows it: the one it was given last, there
 *  (`theirs`) or here, also while the two weren't connected. */
export function oneName(p: Project, theirs?: string): void {
  const sh = p.shared!
  if (theirs !== undefined) {
    if (sh.name !== undefined && theirs !== sh.name) {
      p.name = theirs
      if (ws.canvases[p.canvas]) ws.canvases[p.canvas].name = theirs
    }
    sh.name = theirs
  }
  // Once the server has it, it tells everyone, this app too, and the two agree.
  if (p.name !== sh.name && online.has(sh.host)) void rpc('project.update', { host: sh.host, id: sh.id, name: p.name }).catch(() => {})
}

/** What you asked the app on another computer to make of its session. It shows here at once, and stands until that
 *  computer has said the same, or for a few seconds. */
const wished = new Map<string, { want: Wants; until: number }>()
export interface Wants { name?: string; command?: string; model?: string; effort?: string }

/** Has the app that keeps a session on another computer of yours start it, remove it or change it (`appsOwn`). */
export async function wish(s: Session, act: 'start' | 'resume' | 'new' | 'remove' | 'set', want: Wants = {}): Promise<void> {
  const was: Wants = { name: s.name, command: s.command ?? '', model: s.model ?? '', effort: s.effort ?? '' }, mark = { want: { ...wished.get(s.id)?.want, ...want }, until: Date.now() + 30_000 }
  if (act === 'set') { wished.set(s.id, mark); become(s, want) }
  try {
    await rpc('session.ask', { host: s.host, id: s.id, do: act, ...want })
    mark.until = Date.now() + 5000 // it is saved there, and read from there, a moment later
  } catch (e) {
    if (wished.get(s.id) === mark) { wished.delete(s.id); become(s, Object.fromEntries(Object.keys(want).map(k => [k, was[k as keyof Wants]]))) }
    throw e
  }
}
function become(s: Session, want: Wants): void {
  if (want.name) { s.name = want.name; s.named = true }
  if (want.command) s.command = want.command
  for (const k of ['model', 'effort'] as const) if (want[k] !== undefined) { if (want[k]) s[k] = want[k]; else delete s[k] }
  save()
  invalidate('sidebar', 'headers', 'toolbar')
}

/** Another device of yours asks this app for something of a session it runs. */
async function asked(host: string, a: Wants & { n: number; session: string; do: string; auto?: unknown }): Promise<void> {
  const s = sess(a.session)
  let error = '', said: unknown
  try {
    if (a.auto) {
      if (!hosts()[host]?.self) throw new Error('This automation is gone.')
      said = await autoLink.asked(a.auto)
    } else {
      if (!hosts()[host]?.self || !s || s.host) throw new Error('This session is gone.')
      await askedFor(s, a.do, a)
    }
    await save(true) // the server reads it from there
  } catch (e) { error = String((e as { said?: string }).said || (e as Error)?.message || e) }
  void rpc('app.done', { host, n: a.n, error, said }).catch(() => {})
}

/** The largest file that goes to another computer: it goes in one message. */
export const CARRY = 10 << 20
/** Takes a file to the computer a session runs on, for its agent to read, and says where it is there. */
export async function carry(s: Session, f: Held | File): Promise<Held> {
  const own = f instanceof File ? undefined : f, name = f instanceof File ? f.name || `image.${f.type.slice(6)}` : basename(f.path)
  if (own?.dir) throw new Error(tr('“{name}” is a folder. Only files can be sent to another computer.', { name }))
  const large = () => new Error(tr('“{name}” is too large to send to another computer. Files of up to 10 MB can go.', { name }))
  let data = '', src = ''
  if (f instanceof File) {
    if (f.size > CARRY) throw large()
    src = await new Promise<string>((done, no) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f) })
    data = src.slice(src.indexOf(',') + 1)
  } else {
    const r = await rpc<{ data?: string; big?: boolean; error?: string }>('fs.bytes', { path: f.path, max: CARRY })
    if (r.big) throw large()
    if (r.error) throw new Error(r.error)
    data = r.data ?? ''
    src = (boot.img ?? 'still-img://') + f.path.split('/').map(encodeURIComponent).join('/')
  }
  const kept = await rpc<{ path: string }>('attach', { host: s.host, session: s.id, name, data }).catch(e => {
    throw /doesn.t know/.test(String((e as { said?: string }).said)) ? new Error(tr('Update Still on that computer first.')) : e
  })
  return { path: kept.path, src }
}

/** What of a session was last agreed with its server, to tell what changed here since. */
const agreed = new Map<string, string>()
const shape = (s: Session): string => JSON.stringify({ name: s.name, more: sharedMore(s) })
/** The sessions a server has told of since Still opened: one told of for the first time is settled. */
const seen = new Set<string>()
/** What was sent to a server and not answered yet, or not taken: what it was sent as, and what was agreed before. */
const unanswered = new Map<string, { host: string; now: string; was: string }>()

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
  // One that its app keeps is as that app says, but for what was asked of it a moment ago (`wish`).
  const unsent = !x.local && agreed.has(s.id) && agreed.get(s.id) !== shape(s)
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
    s.parent = m.parent ?? undefined // under which one it stands
    agreed.set(s.id, shape(s))
  }
  const w = x.local ? wished.get(s.id) : undefined
  if (w) {
    if (w.until < Date.now() || (Object.keys(w.want) as (keyof Wants)[]).every(k => (s![k] ?? '') === w.want[k])) wished.delete(s.id)
    else become(s, w.want)
  }
  const before = s.runs.length
  for (const r of x.runs ?? []) if (!s.runs.some(y => y.id === r.id)) s.runs.push({ id: r.id, started: r.started, mode: s.runs.length ? 'resume' : 'new', titled: s.kind === 'codex' || s.kind === 'agy' || undefined })
  if (s.runs.length !== before || !seen.has(s.id)) { seen.add(s.id); fresh.push(s) }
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
      const now = shape(s), was = agreed.get(s.id)!
      if (was === now) continue
      agreed.set(s.id, now)
      if (!mine(s) && !spokenFor.has(s.id)) continue
      unanswered.set(s.id, { host: s.host, now, was })
      void rpc('session.update', { host: s.host, id: s.id, name: s.name, more: sharedMore(s) }).then(() => { if (unanswered.get(s.id)?.now === now) unanswered.delete(s.id) }, () => {})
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
      if (h.cloud) {
        h.pin = data?.pin || h.pin
        // Joined by link too: that server is here already.
        const direct = h.pin ? hosts()[h.pin] : undefined
        if (direct && !direct.off) { twice(host); save(); changed(); break }
      }
      online.add(host)
      tried.delete(host)
      if (data?.name && !h.cloud) h.name = data.name // a computer goes by the name its account gave it
      if (data?.addrs?.length) h.addrs = data.addrs
      if (data?.version) h.version = data.version
      if (data?.os) h.os = data.os
      // A server first reached after Still opened says only now who you are there.
      if (data?.person) h.person = data.person
      if (data?.device) h.device = data.device
      changed()
      void loadTalk(host)
      if (boot.web) void refreshUsage() // the limits it shows are those of the agents there
      void sync(host).then(() => { tell(); return settle(Object.values(ws.sessions).filter(s => s.host === host), host) })
      break
    // In a browser, whose connections are its page's: what the last try to reach a computer came to.
    case 'tried':
      if (tried.get(host) === data?.why) break
      tried.set(host, data?.why)
      changed(false)
      break
    case 'down':
    case 'denied':
      gone(host)
      changed()
      if (followed(h)) {
        // Still Cloud says whether the computer went off or the account may no longer reach it. One whose server
        // turned this app away is left alone until it has been off and on again.
        if (name === 'denied') { away.set(host, data?.reason || tr('Its server didn’t let this {computer} in.')); letGo(host) }
        window.setTimeout(() => void followCloud(), 800)
        break
      }
      if (name === 'denied') {
        toast(`${h.name}: ${hear(data?.reason) || tr('this {computer} is no longer signed in there.')}`, true)
        // Let go of a server that has nothing of yours left: it doesn't know this device any more. A browser has the one
        // server, and asks to sign in again by itself.
        if (!boot.web && !ws.projects.some(x => x.shared?.host === host)) void forgetServer(host, false)
      }
      break
    case 'state': apply(host, data); break
    case 'ask': void asked(host, data); break
    case 'autos': autoLink.heard(host, data?.shown); break
    case 'talk': talkEvent(host, data); break
    case 'presence':
      here.set(host, moved(host, data))
      changed(false)
      break
    case 'typing': {
      const s = sess(data?.session)
      if (!s || sharedOn(s) !== host) break
      // Counted from when it was heard, on this Mac's clock: the server's may be set differently.
      const until = Date.now() + (data.hold ?? 3000)
      typing.set(s.id, { person: data.person, until })
      if (typist(s.id)) terms.get(s.id)?.touched(until) // what they type is drawn here too
      wrote(s.id)
      break
    }
    case 'said': onSaid.get(data?.session)?.(); break
    case 'writing': {
      const s = sess(data?.session), until = data?.on ? Date.now() + 2 * WRITES : 0
      if (typeof data?.room === 'string' && data.person !== h.person) {
        const key = roomKey(host, data.room)
        writing.set(key, (writing.get(key) ?? new Map()).set(data.person, until))
        wrote(key, () => talkers(host, data.room))
        break
      }
      if (!s || sharedOn(s) !== host || data.person === h.person) break
      if (data.keys) terms.get(s.id)?.touched(until)
      writing.set(s.id, (writing.get(s.id) ?? new Map()).set(data.person, until))
      wrote(s.id)
      break
    }
  }
}

/** Who is where, after what a server said: everyone, or what changed since (asked for with `deltas`). */
function moved(host: string, data: { you?: number; here?: There[]; set?: There[]; gone?: number[] } | undefined): There[] {
  if (!data?.you && !data?.set && !data?.gone) return (data?.here ?? []).filter(someone)
  if (data.you) conns.set(host, data.you)
  const news = data.here ?? data.set ?? [], over = new Set([...data.gone ?? [], ...news.map(t => t.conn)])
  const kept = data.here ? [] : (here.get(host) ?? []).filter(t => !over.has(t.conn))
  // What everyone is told alike can't say which of them are yours.
  const me = hosts()[host]?.person
  return [...kept, ...news.filter(someone).map(t => ({ ...t, other: t.person === me && t.conn !== conns.get(host) }))].sort((a, b) => a.conn - b.conn)
}
/** A Still with no window is connected as its person, to do what they ask of their sessions there: nobody sits at it. */
const someone = (t: There): boolean => t.on !== 'nobody'

// ------------------------------------------------------------ saying where you are

/** A file or diff that is read on a screen the layout doesn't know of, as a phone's is. */
let onScreen: { path: string; diff: boolean } | undefined
export function looking(at?: { path: string; diff: boolean }): void { onScreen = at; tell() }

/** What is in front here, as others hear of it: a project, and in it a session, or a file or its changes. A window
 *  that is out of sight keeps it, and says that you are away (`tell`). */
export function front(): { p?: Project; sid: string; file?: { path: string; diff: boolean } } {
  const c = ws.active ? ws.canvases[ws.active] : undefined
  const p = c?.project ? proj(c.project) : undefined
  const v = c && currentView(c)
  const s = v?.t === 's' && !onScreen ? sess(v.sid) : undefined
  const file = onScreen ?? (v && v.t !== 's' ? { path: v.path, diff: v.t === 'd' } : undefined)
  return { p, sid: s && sharedOn(s) === p?.shared?.host ? s.id : '', file }
}

/** When you last touched this window, and when that was last told as coming back to it from another of your devices. */
let used = 0, claimed = 0, claiming = 0

/** You touched this window. Unless it is known as the last one you used, everyone hears that you are here now. */
function use(at = Date.now()): void {
  used = at
  const behind = [...here].some(([host, all]) => all.some(t => t.other && (t.active ?? 0) >= (ownEntry(host)?.active ?? 0)))
  if (!behind || claiming) return
  const early = claimed + 1000 - Date.now()
  if (early > 0) { // two devices in use at once: a word a second each, and the last touch still counts
    claiming = window.setTimeout(() => { claiming = 0; use(used) }, early)
    return
  }
  claimed = Date.now()
  // Here it shows at once. The server says it again in a moment, by its own clock.
  for (const [host, all] of here) {
    const own = ownEntry(host)
    if (own) own.active = Math.max(own.active ?? 0, ...all.filter(t => t.other).map(t => (t.active ?? 0) + 1))
  }
  tell()
}

let sayAgain = 0

/** Tells each server which of its projects, sessions and files is in front here, when that changes, and whether this
 *  window is out of sight (a phone's, in a pocket), so that you are away from it. A server from before that takes
 *  you for there. */
export function tell(): void {
  const { p, sid, file } = front(), away = document.hidden
  const now = `${p?.shared?.host ?? ''} ${p?.shared?.id ?? ''} ${sid} ${file?.diff ?? ''}${file?.path ?? ''} ${away} ${claimed} ${[...online].join(',')}`
  if (now === told) return
  told = now
  if (online.size) invalidate('sidebar', 'headers', 'presence') // your own face goes along
  for (const host of online) {
    const mineHere = p?.shared?.host === host
    void rpc('presence.set', { host, project: mineHere ? p!.shared!.id : '', session: mineHere ? sid : '', file: mineHere ? file?.path ?? '' : '', diff: mineHere && !!file?.diff, away: mineHere && away, active: used, now: Date.now(), on: mobile ? 'phone' : 'computer', deltas: true }).catch(() => {
      // It didn't get through, though the connection may stand: said once more, or you would be seen where you were.
      clearTimeout(sayAgain)
      sayAgain = window.setTimeout(() => { told = ''; if (online.has(host)) tell() }, 3000)
    })
  }
}

export function startConnect(): void {
  document.addEventListener('visibilitychange', tell)
  connectAll()
  // Back in front, Still Cloud is asked at once: a computer may have come on meanwhile.
  const back = (): void => { if (!document.hidden && (following || cloudDown)) void followCloud() }
  document.addEventListener('visibilitychange', back)
  window.addEventListener('focus', back)
  window.addEventListener('online', back)
  for (const e of ['keydown', 'pointerdown', 'wheel']) window.addEventListener(e, () => use(), { capture: true, passive: true })
  // Bringing the window forward is using it. As it opens it may do so by itself, at login or after an update; a phone
  // is opened by hand.
  const opens = Date.now()
  window.addEventListener('focus', () => { if (Date.now() - opens > 3000) use() })
  if (mobile) { used = opens; document.addEventListener('visibilitychange', () => { if (!document.hidden) use() }) }
  void followCloud()
  syncBadge()
}
