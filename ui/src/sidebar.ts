// Left column: Sessions, Files and Changes.

import {
  acknowledge, activate, archive, envInfo, focusActive, isWorking, muteItem, newCanvas, newConversation, newSession, onAskName, openFolder, openView, removeSession, removingSince, spin,
  backfillCodexUsage, refreshCodexUsage, refreshUsage, rename, resume, stopAndRemove, sessionLaunch, sessionTheme, start, stop, unarchive,
  changeFolder, hideEverywhere,
  unwake, wake,
} from './actions'
import { rpc } from './bridge'
import { type DragSide, dragFrom, removeRing } from './canvas'
import { changes } from './changes'
import { explorer } from './explorer'
import { keyLabel } from './keymap'
import { activeView, focusedGroup, locate } from './layout'
import {
  type BgTask, type ExtraUsage, type Project, type Session, type UsageWindow, cv, invalidate, isAgent, isLive, lastRun, on, proj, rt, save, setShown, shown, syncBadge, tildify, usageOn, ws,
} from './store'
import { type MenuItem, alert, h, ibtn, icon, kindIcon, menuAt, popup, prompt, setKids, timeAgo } from './ui'
import { openSettings } from './settings'
import { terms } from './term'

const sb = () => document.getElementById('sidebar')!
let bodyEl: HTMLElement
let sessionsEl: HTMLElement
let modesEl: HTMLElement

export function buildSidebar(): void {
  const s = sb()
  modesEl = h('div', { class: 'seg sb-modes', role: 'tablist' })
  sessionsEl = h('div', { class: 'sess-list', tabindex: '-1', role: 'listbox', 'aria-label': 'Sessions' })
  sessionsEl.addEventListener('keydown', listKeys)
  bodyEl = h('div', { class: 'sb-body' })
  usageEl = h('div', { class: 'usage', hidden: true })
  // Right-click picks which limits show, without a trip to Settings.
  usageEl.addEventListener('contextmenu', e => {
    e.preventDefault()
    closeUsage()
    const pick = (label: string, key: string): MenuItem => ({ label, checked: shown(key), run: () => { setShown(key, !shown(key)); save(); invalidate('usage') } })
    void popup([
      pick('Claude Session', 'usage.claude.session'), pick('Claude Week', 'usage.claude.week'),
      pick('Codex Session', 'usage.codex.session'), pick('Codex Week', 'usage.codex.week'),
      { sep: true },
      { label: 'Set Up Usage View…', run: () => openSettings('sidebar', 'Claude session') },
    ], e.clientX, e.clientY)
  })
  s.replaceChildren(
    h('div', { class: 'sb-head' }, h('div', { class: 'grow', 'data-drag': '1', style: { alignSelf: 'stretch' } }),
      ibtn('sidebar', `Hide Sidebar  ${keyLabel('toggleSidebar')}`, () => toggleSidebar())),
    modesEl,
    bodyEl,
    usageEl,
    h('div', { class: 'sb-foot' },
      h('div', { class: 'grow' }, h('button', { class: 'tbtn', onclick: () => openFolder() }, icon('folder'), 'Open Folder…')),
      ibtn('gear', 'Settings', () => openSettings())),
  )
  renderModes()
  renderBody()
  renderUsage()
  resizer()
}

// ------------------------------------------------------------ usage limits

let usageEl: HTMLElement
on('usage', () => renderUsage())
setInterval(() => { if (!document.hidden) renderUsage() }, 60_000)

/** Each agent's session and weekly limits above the footer, under its mark: Claude's as its status line last
 *  reported them, Codex's once a Codex session here has. */
function renderUsage(): void {
  if (!usageEl) return
  const now = Date.now()
  // Codex's limits stay once it has been used here, with or without a session of it now. Settings hides them.
  const codex = ws.codexUsage
  const group = (name: string, glyph: string, key: Who, u: typeof ws.usage) => {
    const rows = ([['Session', 'session', SESSION], ['Week', 'week', WEEK]] as const).flatMap(([label, k, len]) => {
      const w = shown(`usage.${key}.${k}`) ? u?.[k] : undefined
      return w ? [usageRow(label, w, now, len)] : []
    })
    // Extra usage shows once some is spent, in place of a limit that has nothing more to say.
    if (rows.length && u?.extra?.used) rows.push(extraRow(u.extra))
    return rows.length ? [h('div', { class: 'usage-group' + (usageWho === key && usagePop ? ' open' : ''), 'data-who': key, title: `Show ${name} usage details`, onclick: () => void toggleUsage(key) },
      h('span', { class: 'usage-who', 'aria-label': name }, icon(glyph)), h('div', { class: 'usage-rows' }, rows))] : []
  }
  const groups = [...group('Claude', 'agent', 'claude', ws.usage), ...group('Codex', 'codex', 'codex', codex)]
  usageEl.hidden = !groups.length
  usageEl.replaceChildren(...groups)
  if (usagePop && !groups.some(g => g.dataset.who === usageWho)) closeUsage()
}

const SESSION = 5 * 3600_000, WEEK = 7 * 86400_000
/** How far through its window a limit is, in percent, from when it resets. */
const passed = (resets: number, len: number, now: number) => Math.max(0, Math.min(100, (1 - (resets - now) / len) * 100))
const clampPct = (p: number) => Math.max(0, Math.min(100, Math.round(p)))
const heat = (pct: number) => (pct >= 90 ? ' hot' : pct >= 75 ? ' warm' : '')
const longDate = (t: number) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** A usage bar with a tick at how much of the window has gone by. */
function usageBar(pct: number, resets: number, len: number, now: number): HTMLElement {
  const at = passed(resets, len, now)
  return h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } }),
    resets > now ? h('b', { style: { left: `${at}%` } }) : null)
}

function usageRow(label: string, w: UsageWindow, now: number, len: number): HTMLElement {
  const over = w.resets <= now // it has reset since Claude last reported it
  const pct = over ? 0 : clampPct(w.pct)
  const when = new Date(w.resets)
  const reset = over ? 'reset' : w.resets - now < 24 * 3600_000 ? `resets in ${span(w.resets - now)}`
    : `resets ${when.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', ...(when.getMinutes() ? { minute: '2-digit' } : {}) })}`
  return h('div', { class: 'usage-row' + heat(pct) },
    h('div', { class: 'usage-line' }, h('span', { class: 'usage-label' }, label), h('span', { class: 'usage-reset' }, reset), h('span', { class: 'usage-pct' }, over ? '—' : `${pct}%`)),
    usageBar(pct, w.resets, len, now))
}

const money = (v: number, currency: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(v) } catch { return `${v.toFixed(2)} ${currency}` } }
const extraPct = (x: ExtraUsage) => clampPct(x.pct ?? (x.limit ? x.used / x.limit * 100 : 0))
const extraText = (x: ExtraUsage) => (x.limit ? `${money(x.used, x.currency)} of ${money(x.limit, x.currency)}` : `${money(x.used, x.currency)} spent`)

function extraRow(x: ExtraUsage): HTMLElement {
  const pct = extraPct(x)
  return h('div', { class: 'usage-row' + heat(pct), title: 'Extra usage this month, paid for past your limits' },
    h('div', { class: 'usage-line' }, h('span', { class: 'usage-label' }, 'Extra'), h('span', { class: 'usage-reset' }, extraText(x)), h('span', { class: 'usage-pct' }, x.limit ? `${pct}%` : '')),
    x.limit ? h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })) : null)
}

// ------------------------------------------------------------ usage details

interface UsageLimit { kind: string; group: string; name?: string; pct: number; resets?: number; allowance?: number }
interface UsageDetail { at: number; session: UsageWindow | null; week: UsageWindow | null; limits?: UsageLimit[] }

/** Each agent has its own details: the popup opens for the group that was clicked. */
type Who = 'claude' | 'codex'
let usagePop: HTMLElement | null = null
let usageWho: Who = 'claude'
const groupEl = (who: Who) => usageEl.querySelector<HTMLElement>(`.usage-group[data-who="${who}"]`)
const outsideUsage = (e: MouseEvent) => { if (!usagePop?.contains(e.target as Node) && !usageEl.contains(e.target as Node)) closeUsage() }
const escUsage = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeUsage() } }

function closeUsage(): void {
  if (!usagePop) return
  usagePop.remove()
  usagePop = null
  usageEl.querySelector('.usage-group.open')?.classList.remove('open')
  document.removeEventListener('mousedown', outsideUsage, true)
  document.removeEventListener('keydown', escUsage, true)
  window.removeEventListener('blur', closeUsage)
}

async function toggleUsage(who: Who): Promise<void> {
  const same = usagePop && usageWho === who
  closeUsage()
  if (same) return
  usageWho = who
  const d: UsageDetail | null = who === 'claude' ? await refreshUsage() : null
  const g = groupEl(who)
  if (usagePop || usageWho !== who || !g) return
  const r = g.getBoundingClientRect()
  usagePop = h('div', { class: 'upop', role: 'dialog', 'aria-label': 'Usage limits', style: { left: `${r.left + 8}px`, bottom: `${innerHeight - r.top + 8}px` } },
    ...(who === 'claude' ? usageDetail(d) : codexDetail()))
  document.body.append(usagePop)
  g.classList.add('open')
  document.addEventListener('mousedown', outsideUsage, true)
  document.addEventListener('keydown', escUsage, true)
  window.addEventListener('blur', closeUsage)
  if (who === 'claude' && Date.now() - Math.max(d?.at ?? 0, ws.usage?.at ?? 0) > 5 * 60_000) void reloadUsage() // stale: fetch on open
}

/** Opens the usage details, from search. */
export function showUsage(): void {
  if (!usageOn('claude') && !usageOn('codex')) { openSettings('sidebar', 'Claude session'); return }
  if (ws.sidebar.hidden) toggleSidebar()
  if (!usagePop) requestAnimationFrame(() => { const g = usageEl.querySelector<HTMLElement>('.usage-group'); if (g) void toggleUsage(g.dataset.who as Who) })
}

/** Asks Claude Code for fresh usage, or reads Codex's latest, then redraws the popup. */
async function reloadUsage(): Promise<void> {
  const pop = usagePop, who = usageWho
  if (!pop || pop.classList.contains('loading')) return
  pop.classList.add('loading')
  const d: UsageDetail | null = who === 'claude' ? await refreshUsage(true) : (await refreshCodexUsage(), null)
  pop.classList.remove('loading')
  if (usagePop === pop) pop.replaceChildren(...(who === 'claude' ? usageDetail(d) : codexDetail()))
}

const upopHead = (name: string, glyph: string, at: number) => h('div', { class: 'upop-head' }, icon(glyph), h('span', null, name),
  h('span', { class: 'upop-at' }, at ? `Updated ${timeAgo(at)}` : ''), ibtn('refresh', 'Refresh', () => void reloadUsage()))

function usageItem(name: string, pctRaw: number, resets: number | undefined, len: number, now: number, note?: string): HTMLElement {
  const over = !!resets && resets <= now
  const pct = over ? 0 : clampPct(pctRaw)
  const sub = note ? [note] : [resets ? `${over ? 'Reset' : 'Resets'} ${resets - now < 24 * 3600_000 && !over ? `in ${span(resets - now)}` : longDate(resets)}` : '']
  return h('div', { class: 'uitem' + heat(pct) },
    h('div', { class: 'uitem-top' }, h('span', { class: 'uitem-name' }, name), h('span', { class: 'uitem-pct' }, over ? '—' : `${pct}%`)),
    resets ? usageBar(pct, resets, len, now) : h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })),
    h('div', { class: 'uitem-sub' }, sub.filter(Boolean).join(' · ')))
}

/** Codex's two limits, as its latest conversation recorded them. */
function codexDetail(): HTMLElement[] {
  const x = ws.codexUsage, now = Date.now()
  const chart = ws.codexUsageLog ? burnup(now, ws.codexUsageLog) : null
  const resets = x?.week && x.week.resets > now ? x.week.resets : 0
  const day = resets ? Math.min(7, Math.floor(passed(resets, WEEK, now) / 100 * 7) + 1) : 0
  const out: (HTMLElement | null)[] = [upopHead('Codex', 'codex', x?.at ?? 0),
    x?.session ? h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'Current session')), usageItem('All models', x.session.pct, x.session.resets, SESSION, now)) : null,
    x?.week ? h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'Weekly limits'), day ? h('span', { class: 'upop-day', title: `${Math.round(passed(resets, WEEK, now))}% of the week has gone by` }, `Day ${day} of 7`) : null), usageItem('All models', x.week.pct, x.week.resets, WEEK, now)) : null,
    chart ? h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'This week')), chart) : null,
  ]
  // The first time, the week so far is read from Codex's own records, then drawn.
  void backfillCodexUsage().then(more => { if (more && usagePop && usageWho === 'codex') usagePop.replaceChildren(...codexDetail()) })
  return out.filter((e): e is HTMLElement => !!e)
}

/** Every limit Claude Code knows, newest figures first, with a tick for how far the window has gone. */
function usageDetail(d: UsageDetail | null): HTMLElement[] {
  const u = ws.usage, now = Date.now()
  const live = !!u && (!d || u.at > d.at) // a session reported after Claude Code saved its copy
  const item = (name: string, pct: number, resets: number | undefined, len: number, note?: string) => usageItem(name, pct, resets, len, now, note)
  const out: HTMLElement[] = []
  const at = Math.max(u?.at ?? 0, d?.at ?? 0)
  out.push(upopHead('Claude', 'agent', at))

  if (u?.session) {
    out.push(h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'Current session')),
      item('All models', u.session.pct, u.session.resets, SESSION)))
  }

  const weekly = d?.limits?.filter(l => l.group === 'weekly').length ? d.limits.filter(l => l.group === 'weekly')
    : u?.week ? [{ kind: 'weekly_all', group: 'weekly', pct: u.week.pct, resets: u.week.resets } as UsageLimit] : []
  if (weekly.length) {
    const resets = weekly.find(l => l.resets && l.resets > now)?.resets
    const day = resets ? Math.min(7, Math.floor(passed(resets, WEEK, now) / 100 * 7) + 1) : 0
    out.push(h('div', { class: 'upop-sec' },
      h('div', { class: 'upop-sec-h' }, h('span', null, 'Weekly limits'), day ? h('span', { class: 'upop-day', title: `${Math.round(passed(resets!, WEEK, now))}% of the week has gone by` }, `Day ${day} of 7`) : null),
      ...weekly.map(l => {
        const all = l.kind === 'weekly_all'
        const w = all && live && u?.week ? u.week : l
        return item(all ? 'All models' : l.name ?? l.kind.replace(/_/g, ' '), w.pct, w.resets, WEEK,
          // A model's own limit usually resets with the weekly one; say only what's different about it.
          all ? undefined : [l.allowance ? `Up to ${Math.round(l.allowance)}% of the weekly limit` : '', l.resets && l.resets !== resets ? `resets ${longDate(l.resets)}` : '']
            .filter(Boolean).join(' · ') || undefined)
      })))
  }

  const x = u?.extra
  if (x) {
    const pct = extraPct(x)
    out.push(h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'Extra usage')),
      h('div', { class: 'uitem' + heat(pct) },
        h('div', { class: 'uitem-top' }, h('span', { class: 'uitem-name' }, 'This month'), h('span', { class: 'uitem-pct' }, x.limit ? `${pct}%` : money(x.used, x.currency))),
        x.limit ? h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })) : null,
        h('div', { class: 'uitem-sub' }, x.limit ? extraText(x) : 'Paid for past your limits, with no monthly cap'))))
  }

  const chart = burnup(now)
  if (chart) out.push(h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, 'This week')), chart))
  return out
}

type Pts = [number, number][]
const CW = 256, CH = 84, CTOP = 10

/** The week's readings as a burn-up: all models, the model with its own limit, and the even pace that
 *  would use the whole limit by the reset. Usage is 0 when the window opens, so the lines start there;
 *  the part before Still's first reading is dotted. Hover reads the values at any time. */
function burnup(now: number, log = ws.usageLog): HTMLElement | null {
  const end = log?.resets ?? 0, start = end - WEEK
  const all = log?.all.filter(p => p[0] >= start && p[0] <= now) ?? []
  if (!log || end <= now || !all.length) return null
  const model = log.model?.filter(p => p[0] >= start && p[0] <= now) ?? []
  const x = (t: number) => ((t - start) / WEEK) * CW
  const y = (p: number) => CTOP + (1 - Math.max(0, Math.min(100, p)) / 100) * (CH - CTOP)
  const pt = (p: [number, number]) => `${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`
  const line = (pts: Pts) => 'M' + pts.map(pt).join('L')
  const known = (pts: Pts): Pts => [...pts, [now, pts[pts.length - 1][1]]] // flat from the last reading to now
  const guess = (pts: Pts) => `<path class="ub-guess${pts === model ? ' m' : ''}" d="${line([[start, 0], pts[0]])}"/>`
  const day = 86400_000
  const days = Array.from({ length: 7 }, (_, i) => `<text class="ub-ax" x="${x(start + (i + .5) * day).toFixed(1)}" y="${CH + 13}" text-anchor="middle">${new Date(start + (i + .5) * day).toLocaleString(undefined, { weekday: 'short' })}</text>`).join('')
  const a = known(all), m = model.length ? known(model) : null
  const svg = `<svg width="${CW}" height="${CH + 18}" viewBox="0 0 ${CW} ${CH + 18}" aria-hidden="true">`
    + [0, 50, 100].map(p => `<line class="ub-grid" x1="0" x2="${CW}" y1="${y(p)}" y2="${y(p)}"/>`).join('')
    + `<text class="ub-ax" x="0" y="${y(100) - 3}">100%</text><text class="ub-ax" x="0" y="${y(50) - 3}">50%</text>` + days
    + `<line class="ub-pace" x1="0" y1="${y(0)}" x2="${CW}" y2="${y(100)}"/>`
    + `<path class="ub-area" d="${line(a)}L${x(now).toFixed(1)} ${y(0)}L${x(a[0][0]).toFixed(1)} ${y(0)}Z"/>`
    + guess(all) + (m ? guess(model) + `<path class="ub-model" d="${line(m)}"/>` : '')
    + `<path class="ub-all" d="${line(a)}"/>`
    + `<circle class="ub-dot" cx="${x(now).toFixed(1)}" cy="${y(a[a.length - 1][1]).toFixed(1)}" r="4"/>`
    + `<line class="ub-x" x1="0" x2="0" y1="${CTOP - 4}" y2="${y(0)}" visibility="hidden"/></svg>`
  const box = h('div', { class: 'ub', role: 'img', 'aria-label': `This week: all models at ${clampPct(a[a.length - 1][1])}%, even pace ${Math.round(passed(end, WEEK, now))}%` })
  box.innerHTML = svg
  const tip = h('div', { class: 'ub-tip', hidden: true })
  box.append(tip)

  // The value at t: between readings, along the line; before the first, unknown.
  const at = (pts: Pts, t: number) => {
    if (!pts.length || t < pts[0][0]) return null
    const i = pts.findIndex(p => p[0] >= t)
    if (i < 0) return pts[pts.length - 1][1]
    if (i === 0) return pts[0][1]
    const [t0, v0] = pts[i - 1], [t1, v1] = pts[i]
    return v0 + (v1 - v0) * (t - t0) / (t1 - t0 || 1)
  }
  const cross = box.querySelector('.ub-x') as SVGLineElement
  box.addEventListener('pointermove', e => {
    const r = box.getBoundingClientRect()
    const t = Math.max(start, Math.min(now, start + ((e.clientX - r.left) / CW) * WEEK))
    const cx = x(t).toFixed(1)
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible')
    const row = (key: string, name: string, v: number | null) =>
      h('div', { class: 'ub-row' }, h('i', { class: 'ub-k ' + key }), h('span', null, name), h('b', null, v === null ? '—' : `${clampPct(v)}%`))
    tip.replaceChildren(h('div', { class: 'ub-when' }, longDate(t)),
      row('all', 'All models', at(a, t)), ...(m ? [row('m', log.name ?? 'Model', at(m, t))] : []), row('p', 'Even pace', passed(end, WEEK, t)))
    tip.hidden = false
    const left = x(t) + 10, w = tip.offsetWidth
    tip.style.left = `${left + w > CW ? x(t) - 10 - w : left}px`
  })
  box.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden') })

  const key = (k: string, name: string) => h('span', null, h('i', { class: 'ub-k ' + k }), name)
  const since = all[0][0] - start > 3600_000 ? h('div', { class: 'uitem-sub' }, `Recorded from ${longDate(all[0][0])}`) : null
  return h('div', { class: 'ub-wrap' }, box,
    h('div', { class: 'ub-leg' }, key('all', 'All models'), m ? key('m', log.name ?? 'Model') : null, key('p', 'Even pace')), since)
}

const span = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m` }

export function toggleSidebar(): void {
  ws.sidebar.hidden = !ws.sidebar.hidden
  document.body.classList.toggle('sb-hidden', ws.sidebar.hidden)
  save()
  invalidate('toolbar')
}

export function setMode(m: 'sessions' | 'files' | 'changes'): void {
  if (ws.sidebar.hidden) toggleSidebar()
  ws.sidebar.mode = m
  save()
  renderModes()
  renderBody()
}

function renderModes(): void {
  const mk = (m: 'sessions' | 'files' | 'changes', label: string, k: string) =>
    h('button', { class: ws.sidebar.mode === m ? 'on' : '', role: 'tab', 'aria-selected': String(ws.sidebar.mode === m), title: `${label}  ${keyLabel(k)}`, onclick: () => setMode(m) }, label)
  modesEl.replaceChildren(mk('sessions', 'Sessions', 'modeSessions'), mk('files', 'Files', 'modeFiles'), mk('changes', 'Changes', 'modeChanges'))
}

function renderBody(): void {
  const m = ws.sidebar.mode
  const want = m === 'sessions' ? sessionsEl : m === 'files' ? explorer.el : changes.el
  if (bodyEl.firstElementChild !== want) {
    bodyEl.replaceChildren(want)
    bodyEl.scrollTop = 0
  }
  if (m === 'sessions') renderSessions()
  else if (m === 'files') explorer.update()
  else changes.update(true)
}

function resizer(): void {
  const r = document.getElementById('sb-resize')!
  r.addEventListener('pointerdown', e => {
    e.preventDefault()
    r.setPointerCapture(e.pointerId)
    r.classList.add('on')
    document.body.classList.add('resizing-x')
    const move = (ev: PointerEvent) => {
      ws.sidebar.w = Math.max(208, Math.min(440, ev.clientX))
      document.documentElement.style.setProperty('--sbw', ws.sidebar.w + 'px')
    }
    const up = () => {
      r.removeEventListener('pointermove', move)
      r.removeEventListener('pointerup', up)
      r.classList.remove('on')
      document.body.classList.remove('resizing-x')
      save()
    }
    r.addEventListener('pointermove', move)
    r.addEventListener('pointerup', up)
  })
  r.addEventListener('dblclick', () => {
    ws.sidebar.w = 264
    document.documentElement.style.setProperty('--sbw', '264px')
    save()
  })
}

// ------------------------------------------------------------ sessions

function selectedSid(): string | undefined {
  const c = cv()
  if (c?.grid) return c.gridFocus
  const v = c && activeView(focusedGroup(c))
  return v?.t === 's' ? v.sid : undefined
}

function statusText(s: Session): HTMLElement | null {
  const r = rt(s.id)
  if (r.attn && !r.attn.acked) {
    if (r.attn.kind === 'failed') return h('span', { class: 'st failed', title: r.attn.msg }, h('i'), r.attn.msg.replace('Exited with code', 'Exit'))
    const what = r.attn.kind === 'question' ? 'Question' : 'Needs input'
    return s.muted ? h('span', { class: 'st dead', title: r.attn.msg }, what) : h('span', { class: 'st input', title: r.attn.msg }, h('i'), what)
  }
  if (r.state === 'starting') return h('span', { class: 'st starting' }, 'Starting…')
  if (r.state === 'unreachable') return h('span', { class: 'st dead', title: 'Its worker did not answer. It may still be running.' }, 'Unknown')
  if (isLive(s.id)) {
    if (isAgent(s.kind)) {
      return null // the spark turns while working, and wears a dot when it finished unseen
    }
    return s.kind === 'process' ? h('span', { class: 'st dead' }, 'Running') : null
  }
  const rec = lastRun(s)
  if (!rec) return null
  if (rec.error) return h('span', { class: 'st failed' }, 'Failed')
  return h('span', { class: 'st dead', title: rec.ended ? new Date(rec.ended).toLocaleString() : '' }, rec.lost ? 'Ended' : 'Exited')
}

function onCanvasAnywhere(sid: string): boolean {
  return Object.values(ws.canvases).some(c => !!locate(c, 's:' + sid))
}

/** A session's menu: in the list here, and on its window in the windows view. */
export async function sessionMenu(s: Session): Promise<MenuItem[]> {
  const live = isLive(s.id)
  const r = rt(s.id)
  const items: MenuItem[] = []
  if (r.attn && !r.attn.acked) items.push({ label: 'Acknowledge', run: () => acknowledge(s.id) }, { sep: true })
  items.push({ label: 'Rename…', icon: 'pencil', run: () => beginRename(s.id) })
  if (!live && isAgent(s.kind)) items.push({ label: 'Resume Conversation', run: () => resume(s.id) }, { label: 'New Conversation', run: () => newConversation(s.id) })
  else if (!live) items.push({ label: s.kind === 'shell' ? 'New Shell' : 'Start', run: () => start(s.id) })
  if (s.kind === 'process') {
    items.push({ label: 'Edit Command…', run: async () => {
      const v = await prompt('Edit command', `Runs in ${tildify(s.cwd)}. The change applies on the next start.`, [{ label: 'Command', value: s.command, mono: true }], 'Save')
      if (v && v[0].trim()) { s.command = v[0].trim(); save() }
    } })
  }
  if (isAgent(s.kind)) items.push({ sep: true }, ...await sessionLaunch(s))
  items.push({ sep: true }, sessionTheme(s))
  // Listening ports are looked up only when the menu opens.
  // Not for Codex: it listens on a port of its own, which is no page to open.
  const child = live && s.kind !== 'codex' ? lastRun(s)?.child : undefined
  const ports = child
    ? (await rpc<Record<string, number[]>>('ports', { pids: { [s.id]: child }, skipRoot: s.kind === 'claude' ? [s.id] : [] }).catch(() => ({} as Record<string, number[]>)))[s.id] ?? []
    : []
  if (ports.length) items.push({ sep: true }, ...ports.map(p => ({ label: `Open http://localhost:${p}`, run: () => rpc('open.url', { url: `http://localhost:${p}` }) })))
  items.push({ sep: true }, { label: 'Reveal Folder in Finder', icon: 'folder', run: () => rpc('reveal', { path: s.cwd }) })
  items.push({ sep: true })
  items.push(muteItem(s))
  if (s.archived) items.push({ label: 'Unarchive', icon: 'archivebox', run: () => unarchive(s.id) })
  else items.push({ label: 'Archive', icon: 'archivebox', run: () => archive(s.id) })
  items.push({ label: 'Remove', icon: 'trash', run: () => stopAndRemove(s.id) })
  return items
}

/** The name field being edited. The list doesn't re-render under it; it catches up when editing ends. */
let editing: HTMLInputElement | null = null

/** An inline name field: Return saves, Escape cancels, clicking away saves. */
function nameField(value: string, commit: (name: string | null, how: 'key' | 'blur') => void): HTMLInputElement {
  const i = h('input', { class: 'rename', value, spellcheck: 'false' }) as HTMLInputElement
  let done = false
  const end = (name: string | null, how: 'key' | 'blur') => {
    if (done) return
    done = true
    if (editing === i) editing = null
    window.removeEventListener('focus', back)
    commit(name, how)
  }
  // Switching to another app blurs the field too: it stays open. Back in Still, it goes on if it got focus back.
  const away = () => { if (!done && document.hasFocus() && document.activeElement !== i) end(i.value, 'blur') }
  const back = () => setTimeout(away, 0)
  editing = i
  window.addEventListener('focus', back)
  i.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Enter') { e.preventDefault(); end(i.value, 'key') }
    if (e.key === 'Escape') { e.preventDefault(); end(null, 'key') }
  })
  i.addEventListener('blur', () => setTimeout(away, 0))
  for (const ev of ['pointerdown', 'click', 'dblclick']) i.addEventListener(ev, e => e.stopPropagation())
  requestAnimationFrame(() => { i.focus(); i.select() })
  return i
}

let renamingProject: string | null = null
function beginProjectRename(id: string): void {
  if (ws.sidebar.mode !== 'sessions') setMode('sessions')
  renamingProject = id
  renderSessions()
}
function renameProject(p: Project, name: string): void {
  name = name.replace(/\s+/g, ' ').trim()
  if (!name || name === p.name) return
  p.name = name
  const c = ws.canvases[p.canvas]
  if (c) c.name = name
  save()
  invalidate('sidebar', 'toolbar')
}

let renaming: string | null = null
let renamed: ((ok: boolean) => void) | null = null
function beginRename(sid: string, then?: (ok: boolean) => void): void {
  if (ws.sidebar.mode !== 'sessions') setMode('sessions')
  renamed?.(true)
  renaming = sid
  renamed = then ?? null
  renderSessions()
  sessionsEl.querySelector(`[data-sid="${sid}"]`)?.scrollIntoView({ block: 'nearest' })
}
onAskName(sid => new Promise<boolean>(resolve => beginRename(sid, resolve)))

/** Selects a session from the list without taking keyboard focus away from it. */
function selectFromList(sid: string): void {
  openView({ t: 's', sid }, 'focus', undefined, false)
  sessionsEl.focus({ preventScroll: true })
}

// Finder-style keys while the session list has focus: Return renames, arrows move,
// Escape or Tab goes back to the pane, and typing goes straight to the terminal.
function listKeys(e: KeyboardEvent): void {
  if (e.target !== sessionsEl || e.metaKey || e.ctrlKey) return
  const sel = selectedSid()
  if (e.key === 'Enter' && sel) {
    e.preventDefault()
    beginRename(sel)
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    const ids = [...sessionsEl.querySelectorAll<HTMLElement>('.row.sess[data-sid]')].map(r => r.dataset.sid!)
    if (!ids.length) return
    const i = sel ? ids.indexOf(sel) : -1
    const next = ids[i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)))]
    if (next !== sel) selectFromList(next)
  } else if (e.key === 'Escape' || (e.key === 'Tab' && !e.shiftKey)) {
    e.preventDefault()
    focusActive()
  } else if (e.key.length === 1 && !e.altKey && sel && terms.get(sel)?.term) {
    e.preventDefault()
    focusActive()
    terms.get(sel)!.term.input(e.key)
  }
}

function sessionRow(s: Session, sel: string | undefined, nest = false): HTMLElement {
  const live = isLive(s.id)
  const row = h('div', {
    class: 'row sess' + (nest ? ' nest' : '') + (s.id === sel ? ' sel' : '') + (!live && !onCanvasAnywhere(s.id) ? ' off' : ''),
    role: 'option', 'data-sid': s.id, 'aria-selected': String(s.id === sel), title: `${s.name} · ${tildify(s.cwd)}${s.command ? '\n' + s.command : ''}`,
  })
  const name = renaming === s.id
    ? nameField(s.name, (v, how) => {
        renaming = null
        if (v != null) rename(s.id, v)
        renderSessions()
        if (how === 'key') sessionsEl.focus({ preventScroll: true })
        const then = renamed
        renamed = null
        then?.(v != null)
      })
    : h('span', { class: 'name' }, s.name)
  const sp = spin(s.id)
  if (sp.cls) row.classList.add(sp.cls)
  if (sp.until) row.dataset.until = String(sp.until)
  if (sp.cls === 'working') row.title = 'Working'
  const since = removingSince(s.id)
  if (since !== undefined) {
    // The ring fills over the countdown, picking up where it was if the list re-renders.
    row.classList.add('removing')
    row.title = 'Removing · click the ring to cancel'
    row.append(h('span', { class: 'glyph' }, icon(kindIcon(s.kind))), name, h('span', { class: 'acts' }, removeRing(s.id, since)))
    return row
  }
  const acts = h('span', { class: 'acts' })
  if (live) acts.append(ibtn('stop', 'Stop', () => stop(s.id)))
  else if (isAgent(s.kind) && lastRun(s)) acts.append(ibtn('play', 'Resume conversation', () => resume(s.id)))
  else acts.append(ibtn('play', s.kind === 'shell' ? 'New shell' : 'Start', () => start(s.id)))
  if (!live) acts.append(ibtn('trash', 'Remove', () => removeSession(s.id)))
  const st = statusText(s)
  const tasks = nest ? [] : runningTasks(s)
  const open = s.tasksOpen === true
  const r = rt(s.id)
  const done = isAgent(s.kind) && isLive(s.id) && !!r.unseen && !isWorking(s.id) && !(r.attn && !r.attn.acked)
  row.append(h('span', { class: 'glyph' + (done ? ' done' : ''), title: done ? 'Finished while you were away' : null }, icon(kindIcon(s.kind))),
    name, st ? h('span', { class: 'meta hide-on-hover' }, st) : '', acts)
  if (tasks.length) {
    // The arrow for its background tasks follows the name.
    name.after(h('span', {
      class: 'disc' + (open ? ' open' : ''), title: open ? 'Hide background tasks' : 'Show background tasks',
      onclick: (e: Event) => { e.stopPropagation(); s.tasksOpen = !open; save(); renderSessions() },
    }, icon('chev')))
  }
  if (renaming !== s.id) {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.acts, .disc')) return
      dragFrom(e, () => ({ view: { t: 's', sid: s.id }, label: s.name, icon: kindIcon(s.kind) }), () => { selectFromList(s.id); wake(s.id) }, reorder(s, row))
    })
    row.addEventListener('dblclick', e => { if (!(e.target as HTMLElement).closest('.acts')) { unwake(s.id); beginRename(s.id) } })
  }
  row.addEventListener('contextmenu', async e => { e.preventDefault(); void popup(await sessionMenu(s), e.clientX, e.clientY) })
  return row
}

// Background shells and subagents under their Claude session, while they run. Finished ones leave the list.
const runningTasks = (s: Session): BgTask[] => (s.tasks ?? []).filter(t => t.state === 'running')

function taskRows(s: Session): HTMLElement | null {
  const running = runningTasks(s)
  if (!running.length || s.tasksOpen !== true) return null
  return h('div', { class: 'tasks' }, running.map(t => taskRow(s, t)))
}

function taskRow(s: Session, t: BgTask): HTMLElement {
  const chat = t.kind === 'agent'
  // A running subagent's spark turns; a running shell says so.
  const meta = chat ? null : h('span', { class: 'st dead' }, 'Running')
  const when = new Date(t.started).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const title = [
    t.label, t.detail && t.detail !== t.label ? t.detail : '',
    `${chat ? 'Subagent' : 'Background shell'} · started ${when}`,
  ].filter(Boolean).join('\n')
  const showOutput = () => { if (t.out) openView({ t: 'f', root: '/', path: t.out.replace(/^\/+/, ''), name: t.label, chat }) }
  const row = h('div', { class: 'row task' + (chat ? ' working' : ''), title },
    h('span', { class: 'glyph' }, icon(t.kind === 'agent' ? 'agent' : 'shell')), h('span', { class: 'name' }, t.label), h('span', { class: 'meta' }, meta))
  row.addEventListener('click', () => { if (t.out) showOutput(); else selectFromList(s.id) })
  row.addEventListener('contextmenu', e => {
    e.preventDefault()
    const items: MenuItem[] = []
    if (t.out) items.push({ label: chat ? 'Show Conversation' : 'Show Output', run: showOutput }, { label: 'Reveal in Finder', run: () => void rpc('reveal', { path: t.out }) })
    if (t.kind === 'shell' && t.detail) items.push({ label: 'Copy Command', run: () => void rpc('clip.write', { text: t.detail }) })
    if (items.length) void popup(items, e.clientX, e.clientY)
  })
  return row
}

// Sessions above History reorder by dragging within their project. Dragged on over the panes, a row opens there.
function reorder(s: Session, row: HTMLElement): DragSide {
  const line = h('div', { class: 'proj-drop' })
  let before: string | null | undefined // the session to land in front of; null for the end; undefined when not over the list
  let last = ''
  return {
    move(ev) {
      const kids = row.parentElement
      const rows = kids?.classList.contains('kids') && !row.classList.contains('nest')
        ? [...kids.querySelectorAll<HTMLElement>(':scope > .row.sess[data-sid]:not(.nest)')] : []
      const box = sessionsEl.getBoundingClientRect()
      const end = rows[rows.length - 1]
      const tail = end?.nextElementSibling?.classList.contains('tasks') ? end.nextElementSibling as HTMLElement : end
      if (rows.length < 2 || ev.clientX < box.left || ev.clientX > box.right
        || ev.clientY < rows[0].getBoundingClientRect().top - 10 || ev.clientY > tail.getBoundingClientRect().bottom + 10) {
        line.remove()
        before = undefined
        return false
      }
      const at = rows.find(x => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 })
      before = at?.dataset.sid ?? null
      last = end.dataset.sid ?? ''
      if (!line.parentElement) sessionsEl.append(line)
      line.style.top = (at ?? tail).getBoundingClientRect()[at ? 'top' : 'bottom'] - box.top + sessionsEl.scrollTop - 1 + 'px'
      return true
    },
    drop() {
      const p = proj(s.project)
      if (!p || before === undefined || before === s.id || (before === null && last === s.id)) return
      const list = p.sessions.filter(x => x !== s.id)
      const i = before ? list.indexOf(before) : list.indexOf(last) + 1
      if (i < 0) return
      list.splice(i, 0, s.id)
      p.sessions = list
      save()
      invalidate('sidebar', 'canvas')
    },
    end() { line.remove() },
  }
}

// Projects reorder by dragging their row; a plain click still opens the project.
function dragProject(e: PointerEvent, p: Project, head: HTMLElement): void {
  if (e.button !== 0 || (e.target as HTMLElement).closest('.acts, .glyph')) return
  const y0 = e.clientY
  let dragging = false
  let to = -1
  const line = h('div', { class: 'proj-drop' })
  const move = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - y0) < 5) return
      dragging = true
      head.classList.add('lifting')
      document.body.classList.add('dragging')
      sessionsEl.append(line)
    }
    // The drop goes before the first project whose row is below the pointer.
    const heads = [...sessionsEl.querySelectorAll<HTMLElement>('.row.proj')]
    to = heads.findIndex(x => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 })
    if (to < 0) to = heads.length
    const last = heads[heads.length - 1]
    const end = last?.nextElementSibling?.classList.contains('kids') ? last.nextElementSibling as HTMLElement : last
    const y = to < heads.length ? heads[to].getBoundingClientRect().top : end.getBoundingClientRect().bottom
    line.style.top = y - sessionsEl.getBoundingClientRect().top + sessionsEl.scrollTop - 1 + 'px'
  }
  const up = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    if (!dragging) return
    line.remove()
    document.body.classList.remove('dragging')
    // Swallow the click that follows the drag so it doesn't also open the project.
    const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const from = ws.projects.indexOf(p)
    const at = to > from ? to - 1 : to
    if (from >= 0 && at !== from) { ws.projects.splice(from, 1); ws.projects.splice(at, 0, p); save() }
    renderSessions()
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
}

// Whether Codex is installed: its button shows only then.
let hasCodex = false
void envInfo().then(e => { if (e.codex) { hasCodex = true; invalidate('sidebar') } }).catch(() => {})

// Next to the project name: one click starts Claude (or Codex, when installed); right-click offers a shell or a process.
function newClaudeButton(p: Project): HTMLElement {
  const b = ibtn('agent', 'New Claude · right-click for Codex or a shell', () => newSession('claude', { rootId: p.roots[0]?.id }))
  b.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); void menuAt(b, newMenu(p)) })
  return b
}

function newMenu(p: Project): MenuItem[] {
  const root = p.roots[0]
  return [
    { label: 'New Claude', key: keyLabel('newClaude'), run: () => newSession('claude', { rootId: root?.id }) },
    { label: 'New Codex', key: keyLabel('newCodex'), run: () => newSession('codex', { rootId: root?.id }) },
    { label: 'New Shell', key: keyLabel('newShell'), run: () => newSession('shell', { rootId: root?.id }) },
  ]
}

function projectMenu(p: Project): MenuItem[] {
  const root = p.roots[0]
  return [
    ...newMenu(p), { sep: true },
    { label: 'Rename', icon: 'pencil', run: () => beginProjectRename(p.id) },
    { label: 'Reveal in Finder', icon: 'folder', run: () => root && rpc('reveal', { path: root.path }) },
    { label: 'Open in Terminal', icon: 'terminal', run: () => root && rpc('open.file', { path: root.path, app: 'com.apple.Terminal' }) },
    { label: 'Change Folder…', icon: 'folder.badge.gearshape', run: () => root && void changeFolder(root.id) },
    { sep: true },
    { label: 'Remove', icon: 'trash', run: () => removeProject(p) },
  ]
}

async function removeProject(p: Project): Promise<void> {
  const live = p.sessions.filter(isLive)
  const n = live.length
  const r = n
    ? await alert(`Stop ${n} running session${n === 1 ? '' : 's'} and remove “${p.name}”?`, 'The running sessions are stopped first, which cuts off their work. Project files and saved terminal history on disk are not touched.', ['Stop and Remove', 'Cancel'], 0)
    : await alert(`Remove “${p.name}” from Still?`, 'Its saved layout and session list are removed. Project files and saved terminal history on disk are not touched.', ['Remove', 'Cancel'], 0)
  if (r !== 0) return
  await Promise.all(live.map(sid => stop(sid)))
  for (let i = 0; i < 30 && live.some(isLive); i++) await new Promise(done => setTimeout(done, 100))
  await Promise.all(live.filter(isLive).map(sid => stop(sid, true)))
  for (const sid of p.sessions) { hideEverywhere(sid); terms.get(sid)?.dispose(); terms.delete(sid) } // other canvases show them too
  for (const sid of p.sessions) delete ws.sessions[sid]
  ws.hiddenRecent = ws.hiddenRecent.filter(sid => !p.sessions.includes(sid))
  delete ws.canvases[p.canvas]
  ws.projects = ws.projects.filter(x => x !== p)
  if (ws.active === p.canvas) ws.active = ws.projects[0]?.canvas ?? Object.keys(ws.canvases)[0] ?? null
  save()
  invalidate('sidebar', 'canvas', 'toolbar', 'explorer', 'changes')
  syncBadge()
}

export function renderSessions(): void {
  if (ws.sidebar.mode !== 'sessions' || !sessionsEl || editing?.isConnected) return
  const sel = selectedSid()
  const out: HTMLElement[] = []

  const mixed = Object.values(ws.canvases).filter(c => !c.project)
  if (mixed.length) {
    out.push(h('div', { class: 'sec' }, h('span', { class: 'grow' }, 'Canvases'), ibtn('plus', 'New Canvas', () => promptCanvas())))
    for (const c of mixed) {
      const row = h('div', { class: 'row' + (ws.active === c.id ? ' sel' : ''), onclick: () => activate(c.id) },
        h('span', { class: 'glyph' }, icon('canvas')), h('span', { class: 'name' }, c.name))
      row.addEventListener('contextmenu', e => {
        e.preventDefault()
        void popup([
          { label: 'Rename…', run: async () => { const v = await prompt('Rename canvas', '', [{ value: c.name }], 'Rename'); if (v?.[0].trim()) { c.name = v[0].trim(); save(); invalidate('sidebar', 'toolbar') } } },
          { label: 'Delete Canvas', run: () => { delete ws.canvases[c.id]; if (ws.active === c.id) ws.active = ws.projects[0]?.canvas ?? null; save(); invalidate('sidebar', 'canvas', 'toolbar') } },
        ], e.clientX, e.clientY)
      })
      out.push(row)
    }
  }

  // Projects are headings over their sessions, or, with the Tree layout in Settings, rows of a tree under one label.
  const tree = ws.settings.projects === 'tree'
  sessionsEl.classList.toggle('tree', tree)
  if (tree) {
    out.push(h('div', { class: 'sec' }, h('span', { class: 'grow' }, 'Projects'),
      ibtn('canvas', 'New Canvas', () => promptCanvas()), ibtn('plus', 'Open Folder', () => openFolder())))
  }

  if (!ws.projects.length) {
    out.push(h('div', { class: 'empty-side' }, h('b', null, 'No projects yet. '), 'Open a folder to start Claude, Codex, shells and processes in it.'))
  }

  const activeProject = cv()?.project
  for (const p of ws.projects) {
    const root = p.roots[0]
    // The name, then the arrow that folds it: after the name on hover or while folded, or before it in the Tree layout.
    const head = h('div', { class: 'row proj' + (p.open ? ' open' : '') + (activeProject === p.id ? ' cur' : ''), title: root ? tildify(root.path) : '' },
      renamingProject === p.id
        ? nameField(p.name, v => { renamingProject = null; if (v != null) renameProject(p, v); renderSessions() })
        : h('span', { class: 'name' }, p.name),
      h('span', { class: 'glyph', title: p.open ? 'Fold' : 'Unfold', onclick: (e: MouseEvent) => { e.stopPropagation(); p.open = !p.open; save(); renderSessions() } }, icon('chev', 'chev')),
      h('span', { class: 'acts' },
        hasCodex && shown('btn.codex') ? ibtn('codex', `New Codex  ${keyLabel('newCodex')}`, () => newSession('codex', { rootId: p.roots[0]?.id })) : null,
        shown('btn.claude') ? newClaudeButton(p) : null))
    head.addEventListener('pointerdown', e => dragProject(e, p, head))
    head.addEventListener('click', () => { if (renamingProject !== p.id) { activate(p.canvas); p.open = true; renderSessions() } })
    head.addEventListener('dblclick', e => { if (!(e.target as HTMLElement).closest('.acts, .glyph')) beginProjectRename(p.id) })
    head.addEventListener('contextmenu', e => { e.preventDefault(); void popup(projectMenu(p), e.clientX, e.clientY) })
    out.push(head)
    if (!p.open) continue
    const list = p.sessions.map(id => ws.sessions[id]).filter((s): s is Session => !!s && !s.archived)
    const active = list.filter(s => isLive(s.id) || onCanvasAnywhere(s.id) || s.pinned || !lastRun(s))
    const history = list.filter(s => !active.includes(s))
    const kids = h('div', { class: 'kids' })
    for (const s of active) kids.append(sessionRow(s, sel), taskRows(s) ?? '')
    if (history.length) {
      kids.append(h('div', { class: 'row sess off', onclick: () => { p.historyOpen = !p.historyOpen; save(); renderSessions() } },
        h('span', { class: 'glyph' }, icon(p.historyOpen ? 'down' : 'chev')), h('span', { class: 'name' }, 'History'), h('span', { class: 'meta' }, h('span', { class: 'badge' }, history.length))))
      if (p.historyOpen) {
        for (const s of history.sort((a, b) => (lastRun(b)?.ended ?? 0) - (lastRun(a)?.ended ?? 0))) {
          const row = sessionRow(s, sel, true)
          const ended = lastRun(s)?.ended
          const meta = row.querySelector('.meta')
          if (meta && ended) meta.replaceChildren(h('span', { class: 'st dead' }, timeAgo(ended)))
          kids.append(row)
        }
      }
    }
    out.push(kids)
  }

  const archived = Object.values(ws.sessions).filter(s => s.archived)
  if (archived.length) {
    out.push(h('div', { class: 'row off', style: { marginTop: '10px' }, onclick: () => { showArchived = !showArchived; renderSessions() } },
      h('span', { class: 'glyph' }, icon(showArchived ? 'down' : 'chev')), h('span', { class: 'name' }, 'Archived'), h('span', { class: 'meta' }, h('span', { class: 'badge' }, archived.length))))
    if (showArchived) for (const s of archived) out.push(sessionRow(s, sel))
  }

  const scroll = bodyEl.scrollTop
  setKids(sessionsEl, out, n => n.classList.contains('kids'))
  bodyEl.scrollTop = scroll
}
let showArchived = false

async function promptCanvas(): Promise<void> {
  const v = await prompt('New canvas', 'A canvas arranges sessions from any project. Sessions stay owned by their project.', [{ placeholder: 'Checkout' }], 'Create')
  if (v?.[0].trim()) newCanvas(v[0].trim())
}

on('sidebar', () => { renderModes(); if (ws.sidebar.mode === 'sessions') renderSessions() })
on('explorer', () => { if (ws.sidebar.mode === 'files') explorer.update() })
on('changes', () => { if (ws.sidebar.mode === 'changes') changes.update(false) })

export { renderModes }
