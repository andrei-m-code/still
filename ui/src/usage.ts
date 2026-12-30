// A usage limit as a row: its name, when it resets, how much is used, and a bar with a tick at how much of its
// window has gone by. The desktop's sidebar and the phone draw the same.

import { type UsageWindow } from './store'
import { h } from './ui'
import { locale } from './lang'
import { tr } from './words'

export const SESSION = 5 * 3600_000, WEEK = 7 * 86400_000

/** How far through its window a limit is, in percent, from when it resets. */
export const passed = (resets: number, len: number, now: number) => Math.max(0, Math.min(100, (1 - (resets - now) / len) * 100))
export const clampPct = (p: number) => Math.max(0, Math.min(100, Math.round(p)))
export const heat = (pct: number) => (pct >= 90 ? ' hot' : pct >= 75 ? ' warm' : '')
export const span = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? tr('{n}m', { n: m }) : tr('{h}h {m}m', { h: Math.floor(m / 60), m: m % 60 }) }
/** When a limit resets, briefly: in 3h 12m, or Thu 4 AM. */
export const weekTime = (t: number) => {
  // A full hour goes without its minutes beside am or pm; on a 24-hour clock a bare 4 wouldn't read as a time.
  const d = new Date(t), short = !d.getMinutes() && new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).resolvedOptions().hour12
  return d.toLocaleString(locale(), { weekday: 'short', hour: 'numeric', ...(short ? {} : { minute: '2-digit' }) })
}
export const resetsText = (t: number, now: number) => (t <= now ? tr('Reset~done') : t - now < 24 * 3600_000 ? tr('Resets in {span}', { span: span(t - now) }) : tr('Resets {when}', { when: weekTime(t) }))
export const lower = (t: string) => t[0].toLowerCase() + t.slice(1)

export function usageBar(pct: number, resets: number, len: number, now: number): HTMLElement {
  const at = passed(resets, len, now)
  return h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } }),
    resets > now ? h('b', { style: { left: `${at}%` } }) : null)
}

/** What a limit stands at. `over`: it has reset since its agent last reported it, so nobody knows yet. */
function standing(w: UsageWindow, now: number): { over: boolean; pct: number } {
  const over = !!w.resets && w.resets <= now
  return { over, pct: over ? 0 : clampPct(w.pct) }
}

export function usageRow(label: string, w: UsageWindow, now: number, len: number): HTMLElement {
  const { over, pct } = standing(w, now)
  const reset = w.resets ? lower(resetsText(w.resets, now)) : ''
  return h('div', { class: 'usage-row' + heat(pct) },
    h('div', { class: 'usage-line' }, h('span', { class: 'usage-label' }, label), h('span', { class: 'usage-reset' }, reset), h('span', { class: 'usage-pct' }, over ? '—' : `${pct}%`)),
    w.resets ? usageBar(pct, w.resets, len, now) : h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })))
}

// The compact view: a ring around the agent's mark, whose upper half is the first limit and the lower half the
// second, each filled from the left, and beside it their percentages, one over the other in the same order.
const HALVES = ['M1.7 11.8a12.5 12.5 0 0 1 24.6 0', 'M1.7 16.2a12.5 12.5 0 0 0 24.6 0'], WHOLE = 'M14 1.5a12.5 12.5 0 0 1 0 25 12.5 12.5 0 0 1 0-25'
const line = (d: string, cls: string, fill?: number): SVGElement => {
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  p.setAttribute('class', cls)
  if (fill != null) { p.setAttribute('pathLength', '100'); p.setAttribute('stroke-dasharray', `${fill} 200`) }
  return p
}

export function usageRing(limits: { label: string; w: UsageWindow }[], now: number): { ring: Element; figures: HTMLElement } {
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  ring.setAttribute('viewBox', '0 0 28 28')
  ring.setAttribute('class', 'usage-ring')
  const all = limits.map(l => ({ ...l, ...standing(l.w, now) })), path = (i: number) => (all.length > 1 ? HALVES[i] : WHOLE)
  ring.append(...all.map((_, i) => line(path(i), 'bed')), ...all.map((l, i) => line(path(i), 'fill' + heat(l.pct) + (l.pct ? '' : ' nil'), l.pct)))
  return { ring, figures: h('div', { class: 'usage-figs' }, all.flatMap(l => [h('b', { class: heat(l.pct).trim() }, l.over ? '—' : `${l.pct}%`), h('span', null, l.label)])) }
}
