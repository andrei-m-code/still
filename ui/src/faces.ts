// People as bubbles: their picture, or their initials on a color of their own, wherever they are.

import { deviceOf, present } from './connect'
import { type Session, mine, person, proj, sess, ws } from './store'
import { h, icon } from './ui'
import { tr } from './words'

/** A picture a server sends is shown only as what it says it is: it goes into a style. */
const PICTURE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/

/** The first letters of the first name and the last. */
export const initials = (name: string): string => name.split(/\s+/).filter(Boolean).filter((_, i, all) => !i || i === all.length - 1).map(w => [...w][0].toUpperCase()).join('')

/** Someone's bubble. The picture is a background, so a list drawn again and thrown away decodes nothing. */
export function bubble(name: string, id: string, avatar: string | undefined, title: string, cls = ''): HTMLElement {
  // A color of their own, the same everywhere.
  let n = 0
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0
  const pic = avatar && PICTURE.test(avatar) ? avatar : ''
  return h('span', { class: ['face', pic ? 'pic' : '', cls].filter(Boolean).join(' '), title: title || null, 'data-who': id, style: `--hue:${n % 360}${pic ? `;background-image:url("${pic}")` : ''}` }, pic ? null : initials(name))
}

/** Someone on a server; you, on another of your devices, as that device. */
export function face(host: string, id: string | undefined, title: string, cls = ''): HTMLElement {
  const h_ = ws.hosts?.[host]
  const on = id && id === h_?.person ? deviceOf(host, id) : undefined
  if (on) return h('span', { class: ['face me', cls].filter(Boolean).join(' '), 'data-who': id, title: on === 'phone' ? tr('You, on your phone') : tr('You, on another computer') }, icon(on))
  return bubble(person(host, id), id ?? '', h_?.people?.[id ?? '']?.avatar, title, cls)
}

/** The faces of whoever else has a session in front, for its row, its tab and its window. */
export function lookers(sid: string): HTMLElement[] {
  const p = proj(sess(sid)?.project)
  return p?.shared ? present(p, sid).slice(0, 3).map(id => face(p.shared!.host, id, tr('{name} is here', { name: person(p.shared!.host, id) }))) : []
}

/** Whose session it is, when that is someone else: unless they are looking at it, and their bubble is there already. */
export function ownerFace(s: Session, cls = ''): HTMLElement | null {
  const p = proj(s.project)
  if (!s.host || mine(s) || (p && present(p, s.id).includes(s.owner ?? ''))) return null
  return face(s.host, s.owner, tr('{name}’s session', { name: person(s.host, s.owner) }), cls)
}

/** A bubble that wasn't there a moment ago pops in. A row drawn again with the same people in it stays still. */
let seen = new Set<string>()
export function popFaces(): void {
  const now = new Set<string>()
  for (const el of document.querySelectorAll<HTMLElement>('.face[data-who]')) {
    const at = el.closest<HTMLElement>('[data-sid], [data-k], [data-path], [data-at]')
    const key = `${el.dataset.who}@${at?.dataset.sid ?? at?.dataset.k ?? at?.dataset.path ?? at?.dataset.at ?? el.parentElement?.className}`
    now.add(key)
    if (!seen.has(key)) el.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.3, 1.4, .6, 1)' })
  }
  seen = now
}
