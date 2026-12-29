// People as bubbles: their picture, or their initials on a color of their own, wherever they are.

import { front, isAway, isOnline, present, sharedOn, writers } from './connect'
import { type Project, type Session, mine, person, proj, sess, ws } from './store'
import { calm } from './motion'
import { h } from './ui'
import { tr } from './words'

/** A picture a server sends is shown only as what it says it is: it goes into a style. */
const PICTURE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/

/** The first letters of the first name and the last. */
export const initials = (name: string): string => name.split(/\s+/).filter(Boolean).filter((_, i, all) => !i || i === all.length - 1).map(w => [...w][0].toUpperCase()).join('')

/** A color of their own, the same for everyone who sees them: what their id gives, or the next that is free among the
 *  people of the server, so that two of a small team never look alike. */
const HUES = 12
function hue(id: string): number {
  const at = (s: string) => { let n = 0; for (const c of s) n = (n * 31 + c.charCodeAt(0)) >>> 0; return n % HUES }
  const all = Object.values(ws.hosts ?? {}).find(h => h.people?.[id])?.people
  let mine = at(id)
  if (all) {
    const taken = new Set<number>()
    for (const x of Object.keys(all).sort()) {
      let n = at(x)
      for (let i = 0; i < HUES && taken.has(n); i++) n = (n + 5) % HUES // far from the one it would have had
      taken.add(n)
      if (x === id) { mine = n; break }
    }
  }
  return mine * (360 / HUES)
}

/** Someone's bubble. The picture is a background, so a list drawn again and thrown away decodes nothing. */
export function bubble(name: string, id: string, avatar: string | undefined, title: string, cls = ''): HTMLElement {
  const pic = avatar && PICTURE.test(avatar) ? avatar : ''
  return h('span', { class: ['face', pic ? 'pic' : '', cls].filter(Boolean).join(' '), title: title || null, 'data-who': id, style: `--hue:${hue(id)}${pic ? `;background-image:url("${pic}")` : ''}` }, pic ? null : initials(name))
}

/** Someone on a server. */
export function face(host: string, id: string | undefined, title: string, cls = ''): HTMLElement {
  return bubble(person(host, id), id ?? '', ws.hosts?.[host]?.people?.[id ?? '']?.avatar, title, cls)
}

/** Someone where they are, with what to say of them there. Away, they are dimmed on what they left open, and
 *  the bubble says so unless what is `said` of them does already. */
export function placed(host: string, id: string, title: string, said = false): HTMLElement {
  const away = isAway(host, id)
  return face(host, id, away && !said ? tr('{name} is away', { name: person(host, id) }) : title, away ? 'away' : '')
}

/** You, on what you have in front yourself, as others see you there. It is there at once and doesn't pop in. */
export function ownFace(p: Project | undefined): HTMLElement | null {
  const host = p?.shared?.host, h_ = ws.hosts?.[host ?? '']
  if (!host || !h_?.person || !isOnline(host)) return null
  const el = bubble(person(host, h_.person), h_.person, h_.people?.[h_.person]?.avatar, tr('You are here'))
  delete el.dataset.who
  return el
}

/** The faces of whoever has a session in front, yours first, for its row, its tab and its window. */
export function lookers(sid: string): HTMLElement[] {
  const p = proj(sess(sid)?.project)
  if (!p?.shared) return []
  const host = p.shared.host, who = writers(sid)
  const faces = [...new Set([...present(p, sid), ...who])].slice(0, 3).map(id => placed(host, id, tr('{name} is here', { name: person(host, id) })))
  const own = front().sid === sid ? ownFace(p) : null
  if (own) faces.unshift(own)
  return who.length ? [...faces, h('span', { class: 'dots', title: typingWords(host, who, who.length) }, h('i'), h('i'), h('i'))] : faces
}

const typingWords = (host: string, [a, b, c]: string[], n = 0): string => c ? tr('{n} people are typing', { n })
  : b ? tr('{name} and {other} are typing', { name: person(host, a), other: person(host, b) }) : tr('{name} is typing', { name: person(host, a) })

/** Who else writes in a session now: their faces, their names, and dots that move for as long as they do. */
export function writing(sid: string): Node[] {
  const host = sharedOn(sess(sid))
  return host ? typingLine(host, writers(sid)) : []
}

export function typingLine(host: string, who: string[]): Node[] {
  if (!who.length) return []
  return [...who.slice(0, 3).map(id => face(host, id, '')), h('span', null, typingWords(host, who, who.length)), h('span', { class: 'dots' }, h('i'), h('i'), h('i'))]
}

/** Whose session it is, when that is someone else: unless they are looking at it, and their bubble is there already. */
export function ownerFace(s: Session, cls = ''): HTMLElement | null {
  const p = proj(s.project)
  if (!s.host || mine(s) || (p && [...present(p, s.id), ...writers(s.id)].includes(s.owner ?? ''))) return null
  return face(s.host, s.owner, tr('{name}’s session', { name: person(s.host, s.owner) }), cls)
}

/** Faces as one stack, with a count for those it has no room for: who they are is under the pointer. */
export function stack(faces: (HTMLElement | null)[], rest: string[] = [], at?: string): HTMLElement | null {
  const shown = faces.filter((x): x is HTMLElement => !!x)
  if (!shown.length) return null
  return h('span', { class: 'faces', 'data-at': at ?? null }, ...shown, rest.length ? h('span', { class: 'face more', title: rest.join('\n') }, `+${rest.length}`) : null)
}

/** The stack on a session's row: whose it is, when that is someone else's, then whoever has it in front. */
export function sessionFaces(s: Session): HTMLElement | null {
  const p = proj(s.project), host = p?.shared?.host
  return stack([ownerFace(s), ...lookers(s.id)], host ? present(p!, s.id).slice(3).map(id => person(host, id)) : [])
}

/** A bubble that wasn't there a moment ago pops in. A row drawn again with the same people in it stays still. */
let seen = new Set<string>()
export function popFaces(): void {
  const now = new Set<string>()
  for (const el of document.querySelectorAll<HTMLElement>('.face[data-who]')) {
    const at = el.closest<HTMLElement>('[data-sid], [data-k], [data-path], [data-at]')
    const key = `${el.dataset.who}@${at?.dataset.sid ?? at?.dataset.k ?? at?.dataset.path ?? at?.dataset.at ?? el.parentElement?.className}`
    now.add(key)
    if (!seen.has(key) && !calm()) el.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.3, 1.4, .6, 1)' })
  }
  seen = now
}
