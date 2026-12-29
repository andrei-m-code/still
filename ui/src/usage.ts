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

export function usageRow(label: string, w: UsageWindow, now: number, len: number): HTMLElement {
  const over = !!w.resets && w.resets <= now // it has reset since Claude last reported it
  const pct = over ? 0 : clampPct(w.pct)
  const reset = w.resets ? lower(resetsText(w.resets, now)) : ''
  return h('div', { class: 'usage-row' + heat(pct) },
    h('div', { class: 'usage-line' }, h('span', { class: 'usage-label' }, label), h('span', { class: 'usage-reset' }, reset), h('span', { class: 'usage-pct' }, over ? '—' : `${pct}%`)),
    w.resets ? usageBar(pct, w.resets, len, now) : h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })))
}
