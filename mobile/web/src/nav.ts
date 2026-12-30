// Screens, one on another, and the pieces they are made of.

import { type Session, isLive, isWorking, lastRun, mine, online, person, proj, rt, ws } from '../../../ui/src/store'
import { deviceOf, isAway, present } from '../../../ui/src/connect'
import { bubble } from '../../../ui/src/faces'
import { h, icon, kindIcon, timeAgo } from '../../../ui/src/ui'
import { doing, glance } from './glance'
import { talkBadge } from './talk'
import { locale } from '../../../ui/src/lang'
import { tr } from './words'

export interface Screen {
  el: HTMLElement
  /** What brings it back when the page starts over in a browser (web.ts). None: it isn't brought back. */
  at?: string
  /** Draws what shows. Asked again whenever something changes. */
  draw(): void
  /** Came to the front, or back to it. */
  shown?(): void
  /** Another screen covers it, or it is going. */
  covered?(): void
  /** Left for good. */
  closed?(): void
}

const stack: Screen[] = []
export const top = (): Screen | undefined => stack[stack.length - 1]
const calm = matchMedia('(prefers-reduced-motion: reduce)')

// A tablet has room for the first screen beside the others, as the desktop's sidebar is beside its canvas: there it is
// always in sight and drawn, and what is opened from it takes the place of what was open. A phone on its side has not:
// its short side says so, which no keyboard changes.
const broad = matchMedia('(min-width: 700px)')
export const beside = (): boolean => broad.matches && Math.min(window.screen.width, window.screen.height) >= 600
/** Whether the last tap was in the first screen. */
let fromList = false
addEventListener('click', e => { fromList = !!stack[0]?.el.contains(e.target as Node) }, true)
function settle(): void {
  document.documentElement.classList.toggle('beside', beside())
  const first = stack[0]
  if (stack.length < 2 || first.el.hidden !== beside()) return
  first.el.hidden = !beside()
  if (beside()) { first.draw(); first.shown?.() } else first.covered?.()
}
broad.addEventListener('change', settle)

/** Hears of every screen that came or went. */
let moved = (): void => {}
export const onMove = (f: () => void): void => { moved = f }
export const depth = (): number => stack.length
/** Where you are, screen on screen, as far as each can be brought back. */
export function trail(): string[] {
  const over = stack.slice(1), end = over.findIndex(s => !s.at)
  return (end < 0 ? over : over.slice(0, end)).map(s => s.at!)
}

/** Puts a screen on top. `there`: it was there already, and doesn't slide in. */
export function push(s: Screen, there = false): void {
  if (beside() && fromList) home()
  fromList = false
  const under = top(), stays = beside() && under === stack[0]
  if (!stays) under?.covered?.()
  stack.push(s)
  document.body.append(s.el)
  if (under) {
    const settled = () => { s.el.classList.remove('m-in'); if (top() !== under && !stays) under.el.hidden = true }
    // With Reduce Motion on nothing slides in, so nothing ends either: the screen underneath goes at once.
    if (calm.matches || there || stays) settled()
    else {
      s.el.classList.add('m-in')
      s.el.addEventListener('animationend', settled, { once: true })
    }
  }
  redraw()
  s.shown?.()
  moved()
}

/** Leaves the screen on top. The first one stays. */
export function pop(): boolean {
  if (stack.length < 2) return false
  const s = stack.pop()!
  s.covered?.()
  s.closed?.()
  s.el.remove()
  const under = top()!
  under.el.hidden = false
  under.draw()
  under.shown?.()
  moved()
  return true
}

/** Back to the first screen. */
export function home(): void { while (pop()); }

export const redraw = (): void => { top()?.draw(); if (stack.length > 1 && beside()) stack[0].draw() }
settle()

export const screen = (...kids: Node[]): HTMLElement => h('section', { class: 'm-screen' }, ...kids)

/** A screen's title bar: back (but on the first), the title and what stands under it, and buttons. */
export function bar(title: string, sub: string, actions: Node[] = [], back = true): HTMLElement {
  return h('header', { class: 'm-bar' },
    back ? h('button', { class: 'm-back', 'aria-label': tr('Back'), onclick: () => pop() }, icon('back')) : null,
    h('div', { class: 'm-titles' }, h('b', null, title), sub ? h('span', null, sub) : null),
    ...actions)
}

export const barButton = (name: string, label: string, run: () => void, cls = ''): HTMLElement =>
  h('button', { class: cls ? 'm-act ' + cls : 'm-act', 'aria-label': label, onclick: run }, icon(name))

/** A press held rather than tapped: WebKit on a phone has no context menu of its own to hear it by. */
export function hold(el: HTMLElement, run: () => void): void {
  let timer = 0, x = 0, y = 0
  const off = () => clearTimeout(timer)
  el.addEventListener('pointerdown', e => {
    ;[x, y] = [e.clientX, e.clientY]
    off()
    timer = window.setTimeout(() => {
      // Letting go of this press is a tap on nothing: not on the row, and not on the menu now under the finger.
      const eat = (c: Event) => { c.stopPropagation(); c.preventDefault() }
      const released = () => setTimeout(() => removeEventListener('click', eat, true), 80)
      addEventListener('click', eat, true)
      for (const t of ['pointerup', 'pointercancel']) addEventListener(t, released, { once: true, capture: true })
      run()
    }, 450)
  })
  el.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 8) off() })
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, off)
  el.addEventListener('contextmenu', e => e.preventDefault())
}

export const serverUp = (host: string | undefined): boolean => !host || online.has(host)

/** A 16px stroke glyph that the desktop's set (ui.ts) hasn't. */
export function glyph(d: string): SVGSVGElement {
  const svg = icon('')
  svg.firstElementChild!.setAttribute('d', d)
  return svg
}

/** Someone on a server, for every screen of the phone: their picture, or their initials on their color
 *  (faces.ts); you, on another of your devices, as that device, in a phone's words for it, unless `initials`
 *  are wanted. */
export function face(host: string, id: string, cls = '', initials = false): HTMLElement {
  const on = !initials && id === ws.hosts?.[host]?.person ? deviceOf(host, id) : undefined
  if (on) return h('span', { class: 'face me ' + cls + (isAway(host, id) ? ' away' : ''), title: on === 'phone' ? tr('You, on your other phone') : tr('You, on your computer') }, icon(on))
  const name = person(host, id)
  // Away, they are dimmed on what they left open.
  return bubble(name, id, ws.hosts?.[host]?.people?.[id]?.avatar, name, !initials && isAway(host, id) ? cls + ' away' : cls)
}

/** Whether its agent is on a turn, as far as the phone knows. */
const busy = (s: Session): boolean => rt(s.id).agent === 'working' || !!s.tasks?.some(t => t.kind === 'agent' && t.state === 'running')

/** Where a session stands, in a word or two, for its title bar. Its row says more (`state`). */
export function say(s: Session): string {
  if (!serverUp(s.host)) return tr('Offline')
  const r = rt(s.id), rec = lastRun(s)
  if (r.attn && !r.attn.acked && mine(s)) {
    if (r.attn.kind === 'failed') return r.attn.short || r.attn.msg || tr('Failed')
    return r.attn.kind === 'question' ? tr('Question') : tr('Needs input')
  }
  if (r.state === 'starting') return tr('Starting…')
  if (r.state === 'unreachable') return tr('Unknown')
  if (!isLive(s.id)) return !rec ? tr('Not started') : rec.error ? tr('Failed') : rec.ended ? tr('Ended {ago}', { ago: timeAgo(rec.ended) }) : tr('Ended')
  if (r.agent === 'needs') return tr('Needs input')
  // What a teammate's agent does isn't followed here, unless it is open.
  if (busy(s)) return tr('Working')
  // After a reconnect nothing has happened yet, but the replayed title still says whether it rests.
  const ready = r.agent === 'ready' || (r.agent === 'unknown' && r.idle)
  return r.unseen ? tr('Finished') : ready ? tr('Ready') : tr('Running')
}

/** The faces of whoever has the session in front right now. */
export function lookers(s: Session): HTMLElement[] {
  const p = proj(s.project)
  return p?.shared ? present(p, s.id).slice(0, 3).map(id => face(p.shared!.host, id)) : []
}

/** How long ago, as short as a list wants it. */
function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return tr('now')
  if (s < 3600) return tr('{n}m', { n: Math.floor(s / 60) })
  if (s < 86400) return tr('{n}h', { n: Math.floor(s / 3600) })
  if (s < 7 * 86400) return tr('{n}d', { n: Math.floor(s / 86400) })
  return new Date(t).toLocaleDateString(locale(), { month: 'short', day: 'numeric' })
}

export type Mood = '' | 'working' | 'input' | 'failed' | 'done' | 'off'

/** Its run hasn't ended as far as is known, and its computer hasn't been asked yet. */
export const unasked = (s: Session): boolean => rt(s.id).state === 'none' && !!lastRun(s) && !lastRun(s)!.ended

/** Where a session stands, and the line that says it: what its agent is doing, waits for, or said last. */
export function state(s: Session): { mood: Mood; line: string } {
  const r = rt(s.id), rec = lastRun(s), g = glance(s.id), live = isLive(s.id)
  if (!serverUp(s.host)) return { mood: 'off', line: tr('Offline') }
  const call = g?.who === 'tool' ? doing(g.tool ?? '', g.text ?? '') : null
  const last = !g?.text && !call ? '' : call ? `${call.did} ${call.what}`.trim() : g!.who === 'u' ? tr('Asked: {text}', { text: g!.text ?? '' }) : g!.text ?? ''
  const called = r.attn && !r.attn.acked && mine(s) ? r.attn : null
  if (called?.kind === 'failed') return { mood: 'failed', line: called.short || called.msg || tr('Failed') }
  if (!live && r.state !== 'unreachable' && !unasked(s)) {
    if (!rec) return { mood: 'off', line: tr('Not started') }
    if (rec.error) return { mood: 'failed', line: tr('Failed to start') }
    return { mood: 'off', line: last || tr('Ended') }
  }
  if (called || r.agent === 'needs' || g?.state === 'asking') {
    const line = g?.tool === 'AskUserQuestion' ? g.text! : call ? tr('Waiting for your OK: {what}', { what: call.what || call.did }) : tr('Waiting for your answer')
    return { mood: 'input', line: mine(s) ? line : tr('Waiting for an answer') }
  }
  // What a teammate's agent does isn't streamed to a phone: the server says whether it works.
  if (isWorking(s.id) || (g?.state === 'working' && !(mine(s) && r.agent === 'ready'))) {
    return { mood: 'working', line: call ? `${call.now} ${call.what}`.trim() : g?.who === 'u' ? tr('Thinking…') : tr('Working…') }
  }
  const line = last || (r.state === 'starting' || unasked(s) ? tr('Connecting…') : r.state === 'unreachable' ? tr('Unknown') : tr('Ready'))
  return { mood: r.unseen ? 'done' : '', line }
}

/** The mark of a session's agent, drawn as an app's icon is, with where it stands. */
export const avatar = (s: Session, mood: Mood = ''): HTMLElement => h('span', { class: ['glyph m-ava', s.kind, mood].filter(Boolean).join(' ') }, icon(kindIcon(s.kind)))

/** The row of a session: its mark, its name and when it last moved, and under them what it is at. `detail`
 *  takes the line's place, and `aside` the time's. */
export function sessionRow(s: Session, tap: () => void, more: () => void, detail = '', aside = ''): HTMLElement {
  const { mood, line } = state(s), rec = lastRun(s)
  const when = glance(s.id)?.at ?? rec?.ended ?? rec?.started
  // Everything that changes is on a child, so a row stays itself while the list is redrawn (`setRows`), and its
  // mark turns on.
  const row = h('button', { class: 'm-row m-session' + (beside() && top()?.at === 's:' + s.id ? ' on' : ''), 'data-id': s.id, onclick: tap },
    avatar(s, detail ? 'input' : mood),
    h('span', { class: 'm-text' },
      h('span', { class: 'm-top' }, h('b', null, s.name), h('time', null, aside || (mood === 'working' || !when ? '' : ago(when)))),
      h('span', { class: 'm-under' }, h('small', { class: detail ? 'input' : mood }, detail || line),
        ...lookers(s), (s.host && talkBadge(s.host, s.id)) || null)))
  hold(row, more)
  return row
}

/** `setKids` (ui.ts) for the lists of sessions: a group, a card or a session's row that stays gets its children
 *  the same way. Only one that is the same but for its children stays: a row keeps its handlers, which open the
 *  session it was made for, so it is never kept for another. */
export function setRows(el: Element, kids: Node[]): void {
  const old = [...el.childNodes]
  const kept = (n: Node): n is Element => n instanceof Element && ['m-group', 'm-card', 'm-session'].some(c => n.classList.contains(c))
  kids.forEach((k, i) => {
    const o = old[i]
    if (!o) el.append(k)
    else if (o.isEqualNode(k)) return
    else if (kept(o) && o.cloneNode(false).isEqualNode(k.cloneNode(false))) setRows(o, [...k.childNodes])
    else o.replaceWith(k)
  })
  for (const o of old.slice(kids.length)) o.remove()
}

export const hostName = (id: string | undefined): string => (id && ws.hosts?.[id]?.name) || tr('Server')
