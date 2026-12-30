// Talk: what people say to each other about a session, beside it. Each session that is shared has a chat, kept by the
// server that shares it, whose room is the session's id. This is what the page holds of it. The desktop draws it in a
// panel beside the work (talkpanel.ts), the phone on a screen of its own.

import { TALK, rpc } from './bridge'
import { type Host, isAdmin, save, ws } from './store'
import { toast } from './ui'
import { tr } from './words'

/** What a message points at, for the others to open: a file of a project (by its server id), or its changes. */
export interface Ref { project: string; file: string; diff?: boolean }
/** `room` is the session it is about. `id` is when it was said, in ms. */
export interface Msg { id: number; room: string; person: string; name: string; at: number; text: string; ref?: Ref }

interface Listed { messages: Msg[]; more: boolean }
/** A server's messages: all sessions' together, oldest first. `done` are the rooms read back to their start. */
interface Held { list: Msg[]; more: boolean; done: Set<string> }
const held = new Map<string, Held>()

const listeners: ((host: string, m?: Msg) => void)[] = []
/** Called after anything of the messages changes, with the message when one has just come from someone else. */
export const onTalk = (f: (host: string, m?: Msg) => void): void => { listeners.push(f) }
const fire = (host: string, m?: Msg): void => { counted.delete(host); for (const f of listeners) f(host, m) }

export const talkHosts = (): Host[] => Object.values(ws.hosts ?? {}).filter(h => TALK && !h.off)

export const messages = (host: string, room: string): Msg[] => (held.get(host)?.list ?? []).filter(m => m.room === room)

export const hasOlder = (host: string, room: string): boolean => {
  const h = held.get(host)
  return !!h && h.more && !h.done.has(room)
}

/** Reads what a server holds of late, when it answers. */
export async function loadTalk(host: string): Promise<void> {
  if (!TALK) return
  let got: Listed
  try { got = await rpc<Listed>('talk.list', { host, limit: 200 }) } catch { return } // it comes when the server is back
  held.set(host, { list: got.messages, more: got.more, done: new Set() })
  const h = ws.hosts?.[host]
  // Whoever has just come starts caught up: what was said before is there to read, and isn't news.
  if (h && !h.read) { h.read = { '*': got.messages[got.messages.length - 1]?.id ?? 0 }; save() }
  fire(host)
}

export async function loadOlder(host: string, room: string): Promise<void> {
  const h = held.get(host)
  if (!h || !hasOlder(host, room)) return
  const oldest = (h.list.find(m => m.room === room) ?? h.list[0])?.id
  let got: Listed
  try { got = await rpc<Listed>('talk.list', { host, room, before: oldest ?? 0 }) } catch { return }
  if (held.get(host) !== h) return
  const have = new Set(h.list.map(m => m.id))
  h.list = [...got.messages.filter(m => !have.has(m.id)), ...h.list].sort((a, b) => a.id - b.id)
  if (!got.more) h.done.add(room)
  fire(host)
}

function add(host: string, m: Msg): boolean {
  let h = held.get(host)
  if (!h) held.set(host, (h = { list: [], more: true, done: new Set() }))
  let i = h.list.length
  while (i > 0 && h.list[i - 1].id > m.id) i--
  if (h.list[i - 1]?.id === m.id) return false // our own, heard back
  h.list.splice(i, 0, m)
  return true
}

/** What a server tells of its messages. */
export function talkEvent(host: string, data: { message?: Msg; deleted?: number }): void {
  if (!TALK) return
  if (data.message) {
    if (add(host, data.message)) fire(host, data.message.person === ws.hosts?.[host]?.person ? undefined : data.message)
  } else if (data.deleted) {
    const h = held.get(host)
    if (h) h.list = h.list.filter(m => m.id !== data.deleted)
    fire(host)
  }
}

export function forgetTalk(host: string): void {
  called.delete(host)
  if (held.delete(host)) fire(host)
}

export async function say(host: string, room: string, text: string, ref?: Ref): Promise<boolean> {
  try {
    const m = await rpc<Msg>('talk.send', { host, room, text, ref })
    if (add(host, m)) fire(host)
    markRead(host, room)
    return true
  } catch (e) {
    // A server from before sessions had chats takes the session for a project it doesn't have.
    const old = /project is no longer shared/.test(String((e as { said?: string }).said))
    toast(old ? tr('{name} needs a newer Still for this. It gets it when Still opens there.', { name: ws.hosts?.[host]?.name || tr('Server') }) : String((e as Error).message), true)
    return false
  }
}

export const canUnsay = (host: string, m: Msg): boolean => m.person === ws.hosts?.[host]?.person || isAdmin(host)

export async function unsay(host: string, id: number): Promise<void> {
  try { await rpc('talk.delete', { host, id }) } catch (e) { toast(String((e as Error).message), true) }
}

// ------------------------------------------------------------ what is news

/** How many messages of others you haven't read about each session, and how many of them name you. Every row of the
 *  Sessions list asks, so they are counted once after each change. */
const counted = new Map<string, Map<string, { n: number; named: number; last: number }>>()
export function news(host: string, room: string): { n: number; named: number; last: number } {
  let all = counted.get(host)
  if (!all) {
    counted.set(host, (all = new Map()))
    const h = ws.hosts?.[host]
    for (const m of h?.read ? held.get(host)?.list ?? [] : []) {
      if (m.person === h!.person || m.id <= Math.max(h!.read!['*'] ?? 0, h!.read![m.room] ?? 0)) continue
      const c = all.get(m.room) ?? { n: 0, named: 0, last: 0 }
      all.set(m.room, { n: c.n + 1, named: c.named + (mentions(host, m.text).includes(h!.person) ? 1 : 0), last: m.id })
    }
  }
  return all.get(room) ?? { n: 0, named: 0, last: 0 }
}

export function markRead(host: string, room: string): void {
  const h = ws.hosts?.[host], list = messages(host, room), last = list[list.length - 1]?.id
  if (!h || !last || (h.read?.[room] ?? 0) >= last) return
  ;(h.read ??= {})[room] = last
  save()
  fire(host)
}

/** What a server's people are called after an @, each name to its person: the whole name, and the first where
 *  only one has it; and how a message is taken apart with them. Made once for a server, since every message drawn
 *  asks for it, and again when its people change (`peopleChanged`, from connect.ts). */
interface Called { names: Map<string, string>; find: RegExp }
const called = new Map<string, Called>()
export const peopleChanged = (host: string): void => { called.delete(host); counted.delete(host) }

function calledOn(host: string): Called {
  let c = called.get(host)
  if (c) return c
  const people = Object.entries(ws.hosts?.[host]?.people ?? {})
  const first = (n: string) => n.split(/\s+/)[0].toLowerCase()
  const firsts = new Map<string, number>()
  for (const [, p] of people) firsts.set(first(p.name), (firsts.get(first(p.name)) ?? 0) + 1)
  const names = new Map<string, string>()
  for (const [id, p] of people) {
    names.set(p.name.toLowerCase(), id)
    if (firsts.get(first(p.name)) === 1) names.set(first(p.name), id)
  }
  const at = [...names.keys()].sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const find = new RegExp('`([^`\\n]+)`|https?://[^\\s<>"`]+' + (at ? `|@(?:${at})(?![\\p{L}\\p{N}_])` : ''), 'giu')
  called.set(host, (c = { names, find }))
  return c
}

/** A message's text in its parts: what is written, `code`, addresses, and the people it names, by their whole
 *  name or by their first where only one has it. Each app draws them its own way. */
export type Part = string | { code: string } | { at: string; person: string } | { url: string }
export function parts(host: string, text: string): Part[] {
  const { names, find } = calledOn(host)
  const out: Part[] = []
  let done = 0
  find.lastIndex = 0
  for (let x: RegExpExecArray | null; (x = find.exec(text));) {
    let found = x[0], part: Part
    if (x[1] !== undefined) part = { code: x[1] }
    else if (found[0] === '@') {
      if (/[\p{L}\p{N}_]/u.test(text[x.index - 1] ?? '')) continue // part of an address, not a call
      part = { at: found, person: names.get(found.slice(1).toLowerCase())! }
    } else {
      // The full stop or bracket after an address isn't part of it.
      found = found.replace(/[.,;:!?'")\]}]+$/, '')
      if (found.includes('(') && x[0][found.length] === ')') found += ')'
      part = { url: found }
    }
    out.push(text.slice(done, x.index), part)
    done = x.index + found.length
  }
  out.push(text.slice(done))
  return out
}

/** Who a message names with an @: the people its parts name. */
export function mentions(host: string, text: string): string[] {
  if (!text.includes('@')) return []
  return [...new Set(parts(host, text).flatMap(p => (typeof p === 'object' && 'at' in p ? [p.person] : [])))]
}
