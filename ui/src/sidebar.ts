// Left column: Sessions, Files and Changes.

import {
  acknowledge, activate, envInfo, focusActive, lacking, muteItem, newCanvas, newConversation, newSession, onAskName, openFolder, openView, removingSince,
  backfillCodexUsage, refreshAgyUsage, refreshCodexUsage, refreshUsage, rename, resume, stopAndRemove, sessionLaunch, sessionTheme, start, stop,
  changeFolder, dropProject,
  unwake, wake, setCommand,
} from './actions'
import { boot, rpc, native } from './bridge'
import { accountHost, mayAdd } from './account'
import { addProjectHere } from './admin'
import { bubble, ownFace, placed, sessionFaces, stack, whose } from './faces'
import { type DragSide, dragFrom, sessionButton } from './canvas'
import { changes, scanChanges, uncommitted } from './changes'
import { cloudHere, connecting, invite, isOnline, oneName, pauseProject, present, self, shareHere, stopSharing, whereabouts } from './connect'
import { autoRows, callIt, newAutomation } from './autopage'
import { automation, automations, farAutos, open as openAuto, placeOf, tells } from './autos'
import { callConnector, chats, connectorMenu, connectors, lookAgain, newConnector, openConnector, standsAs, startWith, keyOf } from './connectors'
import { narrowActivity } from './activity'
import { accountButton, cardOpen, cloudLine, compIcon, renderCloud, showComputer, standing } from './cloudpanel'
import { invites, peopleOf } from './computers'
import { deviceSays, deviceState, hereName } from './connect'
import { ROOM, showSidebar, sidebarShows, slim } from './fit'
import { talkItem, talkMark } from './talkpanel'
import { explorer } from './explorer'
import { keyLabel } from './keymap'
import { SESSION, WEEK, clampPct, heat, lower, passed, resetsText, usageBar, usageRing, usageRow, weekTime } from './usage'
import { asText } from './chat'
import { activeView, focusedGroup, locate } from './layout'
import { turnSession } from './reader'
import { GROUPS, nearest } from './agy'
import {
  type Agent, type BgTask, type Device, type ExtraUsage, type LimitReset, type Project, type Session, type UsageWindow, agentName, cv, devices, invalidate, isAgent, isLive, lastRun, canRun, mine, on, person, proj, rt, save, sess, setShown, shown, tildify, usageOn, visibleProjects, ws, isWorking, afterRender,
  isAdmin, keptChild, nested,
} from './store'
import { inOrder, makerOf, nowOf, outputOf, talkOf, talks, tasksOf, whyNot } from './tasks'
import { type MenuItem, alert, h, ibtn, icon, kindIcon, menuAt, morph, popup, prompt, setKids, timeAgo, toast } from './ui'
import { openSettings } from './settings'
import { dropDocs } from './views'
import { locale, sentences } from './lang'
import { tr, type Constant } from './words'
import { type Spot, fade, forget, glide, pop } from './motion'

const sb = () => document.getElementById('sidebar')!
let bodyEl: HTMLElement
let sessionsEl: HTMLElement
let modesEl: HTMLElement

export function buildSidebar(): void {
  const s = sb()
  modesEl = h('div', { class: 'seg sb-modes', role: 'tablist' })
  sessionsEl = h('div', { class: 'sess-list', role: 'listbox', 'aria-label': tr('Sessions') })
  bodyEl = h('div', { class: 'sb-body' })
  usageEl = h('div', { class: 'usage', hidden: true })
  const opened = native.open // a click on a notification
  native.open = id => { if (id.startsWith('limit:')) showUsage(id.slice(6)); else opened(id) }
  // Right-click picks how the limits show and which, without a trip to Settings.
  usageEl.addEventListener('contextmenu', e => {
    e.preventDefault()
    closeUsage()
    const pick = (label: string, key: string): MenuItem => ({ label, checked: shown(key), run: () => { setShown(key, !shown(key)); save(); invalidate('usage') } })
    void popup([
      { label: tr('Compact View'), checked: compactUsage(), run: () => { ws.settings.usageView = compactUsage() ? undefined : 'compact'; save(); invalidate('usage') } },
      { sep: true },
      pick(tr('Claude Session'), 'usage.claude.session'), pick(tr('Claude Week'), 'usage.claude.week'),
      pick(tr('Codex Session'), 'usage.codex.session'), pick(tr('Codex Week'), 'usage.codex.week'),
      pick(tr('Antigravity Session'), 'usage.agy.session'), pick(tr('Antigravity Week'), 'usage.agy.week'),
      { sep: true },
      { label: tr('Set Up Usage View…'), run: () => openSettings('sidebar', tr('Claude session')) },
    ], e.clientX, e.clientY)
  })
  const [asks, acct] = cloudLine()
  s.replaceChildren(
    h('div', { class: 'sb-head' }, h('div', { class: 'grow', 'data-drag': '1' })),
    modesEl,
    bodyEl,
    usageEl,
    asks,
    h('div', { class: 'sb-foot' }, acct, footEl = h('div', { class: 'sb-acts' })),
  )
  renderFoot()
  renderModes()
  renderBody()
  renderUsage()
  resizer()
}

// ------------------------------------------------------------ usage limits

let usageEl: HTMLElement
const compactUsage = () => ws.settings.usageView === 'compact'
on('usage', () => renderUsage())
setInterval(() => { if (!document.hidden) renderUsage() }, 60_000)

/** Each agent's session and weekly limits above the footer, under its mark: Claude's as its status line last
 *  reported them, Codex's and Antigravity's once a session of theirs here has. In a browser they are those of your
 *  own computers (`borrowUsage`). */
function renderUsage(): void {
  if (!usageEl) return
  const now = Date.now(), compact = compactUsage() || slim() // in a drawer the list needs the room
  // Codex's limits stay once it has been used here, with or without a session of it now. Settings hides them.
  const codex = ws.codexUsage
  const group = (name: string, glyph: string, key: Who, u: typeof ws.usage, of?: Constant) => {
    const limits = ([[tr('Session'), 'session', SESSION], [tr('Week'), 'week', WEEK]] as const).flatMap(([label, k, len]) => {
      const w = shown(`usage.${key}.${k}`) ? u?.[k] : undefined
      return w ? [{ label, w, len }] : []
    })
    if (!limits.length) return []
    const held = resetsOf(key, now), spare = held.reduce((n, r) => n + r.left, 0), first = Math.min(...held.map(r => r.until ?? Infinity))
    const dot = held.some(r => worth(key, r, now)), extra = u?.extra?.used ? u.extra : undefined
    // Compact, what the rows would say is in the tooltip.
    const said = compact ? [...limits.map(({ label, w }) => [label, !w.resets || w.resets > now ? `${clampPct(w.pct)}%` : '', w.resets ? resetsText(w.resets, now) : ''].filter(Boolean).join(' · ')), extra ? `${tr('Extra')} · ${extraText(extra)}` : ''] : []
    const { ring, figures } = compact ? usageRing(limits, now) : { ring: null, figures: null }
    return [h('div', { class: 'usage-group' + (usageWho === key && usagePop ? ' open' : ''), 'data-who': key, onclick: () => void toggleUsage(key),
      title: [...said, tr('Show {name} usage details', { name }), of ? tr('{of}: the nearest of its limits', { of: tr(of) }) : '',
        !spare ? '' : isFinite(first) ? tr('{n} limit {n#reset|resets} available, {left} left on the first', { n: spare, left: timeLeft(first - now) }) : tr('{n} limit {n#reset|resets} available', { n: spare })].filter(Boolean).join('\n') },
      h('span', { class: 'usage-who' + (dot ? ' spare' : ''), 'aria-label': name }, ring, icon(glyph)),
      // Extra usage shows once some is spent, in place of a limit that has nothing more to say.
      figures ?? h('div', { class: 'usage-rows' }, limits.map(l => usageRow(l.label, l.w, now, l.len)), extra ? extraRow(extra) : null))]
  }
  const agy = nearest(ws.agyUsage, now)
  const groups = [...group('Claude', 'agent', 'claude', ws.usage), ...group('Codex', 'codex', 'codex', codex), ...group('Antigravity', 'agy', 'agy', agy, agy?.of)]
  usageEl.hidden = !groups.length
  // The groups that are there stay and take the new figures: a bar grows to its new width from where it stood, and
  // one drawn anew would stand at its end already. A group's click only names whose it is, which stays the same.
  const old = [...usageEl.children] as HTMLElement[]
  const same = usageEl.classList.contains('compact') === compact
  usageEl.classList.toggle('compact', compact)
  if (same && old.length === groups.length && old.every((o, i) => o.dataset.who === groups[i].dataset.who)) old.forEach((o, i) => morph(o, groups[i]))
  else usageEl.replaceChildren(...groups)
  if (usagePop && !groups.some(g => g.dataset.who === usageWho)) closeUsage()
}

/** The limit resets an agent's account still holds, as last seen: those with uses left and time to use them. */
const resetsOf = (who: Who, now: number) => ws.resets?.[who]?.list.filter(r => r.left > 0 && (!r.until || r.until > now)) ?? []
/** Whether a reset is worth pointing at, with the dot on the agent's mark: using it now would give something
 *  back. What it clears is mostly used (from 70%, where Claude Code's own meter starts), or it runs out within
 *  a day with something to clear. One held for a limit that is barely touched waits in the details, and so does
 *  one that clears a single model's limit (Fable's), not the week. */
function worth(who: Who, r: LimitReset, now: number): boolean {
  if (r.usable === false || r.whole === false) return false
  const u = who === 'claude' ? ws.usage : ws.codexUsage
  const pct = (w?: UsageWindow) => (w && w.resets > now ? w.pct : 0)
  const used = Math.max(pct(u?.week), pct(u?.session))
  return used >= 70 || (!!r.until && r.until - now < 86400_000 && used >= 5)
}
/** How long is left, the way one would say it: 45 min, 2 hrs, 3 days, 2 months. Rounded down, so it never promises more. */
const timeLeft = (ms: number) => {
  const m = Math.floor(ms / 60_000), hr = Math.floor(m / 60), d = Math.floor(hr / 24)
  return m < 60 ? tr('{n} min', { n: Math.max(1, m) }) : hr < 24 ? tr('{n} {n#hr|hrs}', { n: hr }) : d < 60 ? tr('{n} {n#day|days}', { n: d }) : tr('{n} {n#month|months}', { n: Math.floor(d / 30) })
}
/** The moment itself, with its time zone: Fri, Dec 25, 2:59 AM EST. The year is said only when it is far off. */
const exactTime = (t: number) => new Date(t).toLocaleString(locale(), { weekday: 'short', month: 'short', day: 'numeric', ...(t - Date.now() > 300 * 86400_000 ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const longDate = (t: number) => new Date(t).toLocaleString(locale(), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const money = (v: number, currency: string) => { try { return new Intl.NumberFormat(locale(), { style: 'currency', currency }).format(v) } catch { return `${v.toFixed(2)} ${currency}` } }
const extraPct = (x: ExtraUsage) => clampPct(x.pct ?? (x.limit ? x.used / x.limit * 100 : 0))
const extraText = (x: ExtraUsage) => (x.limit ? tr('{used} of {limit}', { used: money(x.used, x.currency), limit: money(x.limit, x.currency) }) : tr('{used} spent', { used: money(x.used, x.currency) }))

function extraRow(x: ExtraUsage): HTMLElement {
  const pct = extraPct(x)
  return h('div', { class: 'usage-row' + heat(pct), title: tr('Extra usage this month, paid for past your limits') },
    h('div', { class: 'usage-line' }, h('span', { class: 'usage-label' }, tr('Extra')), h('span', { class: 'usage-reset' }, extraText(x)), h('span', { class: 'usage-pct' }, x.limit ? `${pct}%` : '')),
    x.limit ? h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })) : null)
}

// ------------------------------------------------------------ usage details

interface UsageLimit { kind: string; group: string; name?: string; pct: number; resets?: number; allowance?: number }
interface UsageDetail { at: number; session: UsageWindow | null; week: UsageWindow | null; limits?: UsageLimit[] }

/** Each agent has its own details: the popup opens for the group that was clicked. */
type Who = Agent
const detail = (who: Who, d: UsageDetail | null = null): HTMLElement[] => (who === 'claude' ? usageDetail(d) : who === 'agy' ? agyDetail() : codexDetail())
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
  const r = g.getBoundingClientRect(), left = usageEl.getBoundingClientRect().left + 14
  usagePop = h('div', { class: 'upop', role: 'dialog', 'aria-label': tr('Usage limits'), style: { left: `${left}px`, bottom: `${innerHeight - r.top + 8}px`, maxHeight: `${Math.max(240, Math.round(r.top - 16))}px` } },
    ...detail(who, d))
  document.body.append(usagePop)
  g.classList.add('open')
  document.addEventListener('mousedown', outsideUsage, true)
  document.addEventListener('keydown', escUsage, true)
  window.addEventListener('blur', closeUsage)
  // Stale: fetch on open. Antigravity answers for itself, and so does Codex, which is also where its limit resets come from.
  const at = who === 'agy' ? ws.agyUsage?.at ?? 0 : who === 'claude' ? Math.max(d?.at ?? 0, ws.usage?.at ?? 0) : Math.min(ws.codexUsage?.at ?? 0, ws.resets?.codex?.at ?? 0)
  if (Date.now() - at > 5 * 60_000) void reloadUsage()
}

/** Opens the usage details, from search, or an agent's, from what said that its limit is used up. */
export function showUsage(who?: string): void {
  if (!usageOn('claude') && !usageOn('codex') && !usageOn('agy')) { openSettings('sidebar', tr('Claude session')); return }
  if (!sidebarShows()) showSidebar(true)
  if (!usagePop || (who && usageWho !== who)) requestAnimationFrame(() => { const g = (who && groupEl(who as Who)) || usageEl.querySelector<HTMLElement>('.usage-group'); if (g) void toggleUsage(g.dataset.who as Who) })
}

/** Asks the agent for fresh usage, then redraws the popup. */
async function reloadUsage(): Promise<void> {
  const pop = usagePop, who = usageWho
  if (!pop || pop.classList.contains('loading')) return
  pop.classList.add('loading')
  const d: UsageDetail | null = who === 'claude' ? await refreshUsage(true) : (await (who === 'agy' ? refreshAgyUsage(true) : refreshCodexUsage(true)), null)
  pop.classList.remove('loading')
  if (usagePop === pop) pop.replaceChildren(...detail(who, d))
}

/** The agent, a way out to its account on the web, where the plan, the limits and the resets are managed, and Refresh. */
const upopHead = (name: string, glyph: string, at: number, url: string, page = tr('Account')) => h('div', { class: 'upop-head' }, icon(glyph), h('span', null, name),
  h('button', { class: 'upop-acct', title: url.replace('https://', ''), onclick: () => { void rpc('open.url', { url }); closeUsage() } }, icon('open'), page),
  ibtn('refresh', at ? tr('Refresh · updated {ago}', { ago: timeAgo(at) }) : tr('Refresh'), () => void reloadUsage()))

/** A titled part of the details. `side` sits at the right of the title: as a rule, when its limits reset. */
const usec = (title: string, side: string, tip: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'upop-sec' },
  h('div', { class: 'upop-sec-h' }, h('span', null, title), side ? h('span', { class: 'upop-side', ...(tip ? { title: tip } : {}) }, side) : null), ...kids)
const weekDay = (resets: number, now: number) => (resets > now ? tr('Day {n} of 7', { n: Math.min(7, Math.floor(passed(resets, WEEK, now) / 100 * 7) + 1) }) : '')

/** The limit resets an agent holds, set apart at the top: one line each, with the day it must be used by.
 *  Claude Code saves its own only now and then, so they may be an older reading: the tooltip says how old. */
function resetsCard(who: 'claude' | 'codex', now: number): HTMLElement | null {
  // The one to use first comes first.
  const list = resetsOf(who, now).sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity)), seen = ws.resets?.[who]?.at ?? 0
  if (!list.length) return null
  const n = list.reduce((a, r) => a + r.left, 0)
  const counted = ws.resets?.[who]?.counted
  // "New model launch: one Fable reset…" is named by what it is, not by what it was given for.
  const short = (name: string) => { const t = name.slice(name.indexOf(': ') + 1).trim() || name; return t[0].toUpperCase() + t.slice(1) }
  return h('div', { class: 'ureset-card' },
    h('div', { class: 'ureset-h', ...(counted ? { title: tr('One taken off since usage went back. Claude Code hasn’t reported its list since.') }
      : now - seen > 600_000 ? { title: tr('As {agent} last reported, {ago}', { agent: who === 'claude' ? 'Claude Code' : 'Codex', ago: timeAgo(seen) }) } : {}) },
      icon('gift'), tr('{n} limit {n#reset|resets} available', { n })),
    ...list.map(r => {
      const ms = r.until ? r.until - now : Infinity
      // Hover says which reset it is in full, and the moment it expires.
      const more = [r.until ? tr('Expires {when}', { when: exactTime(r.until) }) : '', r.left > 1 ? tr('{n} {n#use|uses} left', { n: r.left }) : '', r.usable === false ? tr('Not usable right now') : ''].filter(Boolean)
      return h('div', { class: 'ureset' + (r.usable === false ? ' off' : ms < 3600_000 ? ' last' : ms < 86400_000 ? ' soon' : '') },
        h('span', { class: 'ureset-name' }, short(r.name) + (r.left > 1 ? ` ×${r.left}` : '')),
        r.until ? h('span', { class: 'ureset-by' }, tr('{time} left', { time: timeLeft(ms) })) : null,
        h('span', { class: 'ureset-tip', role: 'tooltip' }, h('b', null, r.name), ...more.map(l => h('span', null, l))))
    }))
}

/** One limit: its name, how much is used, and a bar with a tick for how far its window has gone. */
function usageItem(name: string, pctRaw: number, resets: number | undefined, len: number, now: number, note?: string): HTMLElement {
  const over = !!resets && resets <= now
  const pct = over ? 0 : clampPct(pctRaw)
  return h('div', { class: 'uitem' + heat(pct) },
    h('div', { class: 'uitem-top' }, h('span', { class: 'uitem-name' }, name), h('span', { class: 'uitem-pct' }, over ? '—' : `${pct}%`)),
    resets ? usageBar(pct, resets, len, now) : h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })),
    note ? h('div', { class: 'uitem-sub' }, note) : null)
}

/** Codex's two limits, as its latest conversation recorded them. */
function codexDetail(): HTMLElement[] {
  const x = ws.codexUsage, now = Date.now()
  const chart = ws.codexUsageLog ? burnup(now, ws.codexUsageLog) : null
  const out: (HTMLElement | null)[] = [upopHead('Codex', 'codex', x?.at ?? 0, 'https://chatgpt.com/settings/usage'),
    resetsCard('codex', now),
    x?.session ? usec(tr('Current session'), resetsText(x.session.resets, now), '', usageItem(tr('All models'), x.session.pct, x.session.resets, SESSION, now)) : null,
    x?.week ? usec(tr('Weekly limit'), resetsText(x.week.resets, now), weekDay(x.week.resets, now), usageItem(tr('All models'), x.week.pct, x.week.resets, WEEK, now)) : null,
    chart ? chartSec(chart) : null,
  ]
  // The first time, the week so far is read from Codex's own records, then drawn.
  void backfillCodexUsage().then(more => { if (more && usagePop && usageWho === 'codex') usagePop.replaceChildren(...codexDetail()) })
  return out.filter((e): e is HTMLElement => !!e)
}

/** Antigravity's limits: Google's models share one pair, the other makers' another, each with its week's chart. */
function agyDetail(): HTMLElement[] {
  const u = ws.agyUsage, now = Date.now()
  const out = [upopHead('Antigravity', 'agy', u?.at ?? 0, 'https://antigravity.google/docs/plans', tr('Plans'))]
  for (const [k, name] of GROUPS) {
    const g = u?.[k]
    if (!g) continue
    const item = (label: string, w: UsageWindow | undefined, len: number) => w
      ? usageItem(label, w.pct, w.resets || undefined, len, now, w.resets > now ? resetsText(w.resets, now) : w.resets ? undefined : tr('Nothing used')) : null
    out.push(usec(tr(name), '', '', item(tr('Current session'), g.session, SESSION), item(tr('Week'), g.week, WEEK)))
    // A chart for a week that something was used in.
    const log = k === 'gemini' ? ws.agyUsageLog : ws.agyOtherLog
    const chart = g.week?.pct && log ? burnup(now, log) : null
    if (chart) out.push(chartSec(chart))
  }
  return out
}

/** Every limit Claude Code knows, newest figures first, with a tick for how far the window has gone. */
function usageDetail(d: UsageDetail | null): HTMLElement[] {
  const u = ws.usage, now = Date.now()
  const live = !!u && (!d || u.at > d.at) // a session reported after Claude Code saved its copy
  const item = (name: string, pct: number, resets: number | undefined, len: number, note?: string) => usageItem(name, pct, resets, len, now, note)
  const out: HTMLElement[] = []
  const at = Math.max(u?.at ?? 0, d?.at ?? 0)
  out.push(upopHead('Claude', 'agent', at, 'https://claude.ai/settings/usage'))
  const spare = resetsCard('claude', now)
  if (spare) out.push(spare)

  if (u?.session) out.push(usec(tr('Current session'), resetsText(u.session.resets, now), '', item(tr('All models'), u.session.pct, u.session.resets, SESSION)))

  const weekly = d?.limits?.filter(l => l.group === 'weekly').length ? d.limits.filter(l => l.group === 'weekly')
    : u?.week ? [{ kind: 'weekly_all', group: 'weekly', pct: u.week.pct, resets: u.week.resets } as UsageLimit] : []
  if (weekly.length) {
    const resets = weekly.find(l => l.resets && l.resets > now)?.resets
    out.push(usec(tr('Weekly limits'), resets ? resetsText(resets, now) : '', resets ? weekDay(resets, now) : '',
      ...weekly.map(l => {
        const all = l.kind === 'weekly_all'
        const w = all && live && u?.week ? u.week : l
        return item(all ? tr('All models') : l.name ?? l.kind.replace(/_/g, ' '), w.pct, w.resets, WEEK,
          // A model's own limit usually resets with the weekly one; say only what's different about it.
          all ? undefined : [l.allowance ? tr('Up to {n}% of weekly', { n: Math.round(l.allowance) }) : '', l.resets && l.resets !== resets ? lower(resetsText(l.resets, now)) : '']
            .filter(Boolean).join(' · ') || undefined)
      })))
  }

  // Extra usage, paid for past the limits: what this month's came to, against its cap if it has one.
  const x = u?.extra
  if (x) {
    const pct = extraPct(x)
    out.push(usec(tr('Extra usage'), x.limit ? extraText(x) : tr('No monthly cap'), tr('Paid for past your limits'),
      h('div', { class: 'uitem' + heat(pct) },
        h('div', { class: 'uitem-top' }, h('span', { class: 'uitem-name' }, tr('This month')), h('span', { class: 'uitem-pct' }, x.limit ? `${pct}%` : money(x.used, x.currency))),
        x.limit ? h('div', { class: 'usage-bar' }, h('i', { style: { width: `${pct}%` } })) : null)))
  }

  const chart = burnup(now)
  if (chart) out.push(chartSec(chart))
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
  const days = Array.from({ length: 7 }, (_, i) => `<text class="ub-ax" x="${x(start + (i + .5) * day).toFixed(1)}" y="${CH + 13}" text-anchor="middle">${new Date(start + (i + .5) * day).toLocaleString(locale(), { weekday: 'short' })}</text>`).join('')
  const a = known(all), m = model.length ? known(model) : null
  // Where use went back by much, a limit reset was used: named beside the top of the drop, once per moment.
  const dropsOf = (pts: Pts) => pts.flatMap((p, i) => (i > 0 && pts[i - 1][1] - p[1] >= 15 ? [[p[0], pts[i - 1][1]] as [number, number]] : []))
  const falls = [...dropsOf(all), ...dropsOf(model)]
    .filter((d, i, l) => !l.slice(0, i).some(e => Math.abs(e[0] - d[0]) < 3600_000))
    .map(d => { const cx = x(d[0]), edge = cx > CW - 30; return `<text class="ub-ax" x="${(edge ? cx : cx + 4).toFixed(1)}" y="${(y(d[1]) + (edge ? -4 : 8)).toFixed(1)}" text-anchor="${edge ? 'end' : 'start'}">${tr('reset~chart')}</text>` }).join('')
  const svg = `<svg width="${CW}" height="${CH + 18}" viewBox="0 0 ${CW} ${CH + 18}" aria-hidden="true">`
    + [0, 50, 100].map(p => `<line class="ub-grid" x1="0" x2="${CW}" y1="${y(p)}" y2="${y(p)}"/>`).join('')
    + `<text class="ub-ax" x="0" y="${y(100) - 3}">100%</text><text class="ub-ax" x="0" y="${y(50) - 3}">50%</text>` + days
    + `<line class="ub-pace" x1="0" y1="${y(0)}" x2="${CW}" y2="${y(100)}"/>`
    + `<path class="ub-area" d="${line(a)}L${x(now).toFixed(1)} ${y(0)}L${x(a[0][0]).toFixed(1)} ${y(0)}Z"/>`
    + guess(all) + (m ? guess(model) + `<path class="ub-model" d="${line(m)}"/>` : '')
    + `<path class="ub-all" d="${line(a)}"/>` + falls
    + `<circle class="ub-dot" cx="${x(now).toFixed(1)}" cy="${y(a[a.length - 1][1]).toFixed(1)}" r="4"/>`
    + `<line class="ub-x" x1="0" x2="0" y1="${CTOP - 4}" y2="${y(0)}" visibility="hidden"/></svg>`
  const box = h('div', { class: 'ub', role: 'img', 'aria-label': tr('This week: all models at {used}%, even pace {pace}%', { used: clampPct(a[a.length - 1][1]), pace: Math.round(passed(end, WEEK, now)) }) })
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
      row('all', tr('All models'), at(a, t)), ...(m ? [row('m', log.name ?? tr('Model'), at(m, t))] : []), row('p', tr('Even pace'), passed(end, WEEK, t)))
    tip.hidden = false
    const left = x(t) + 10, w = tip.offsetWidth
    tip.style.left = `${left + w > CW ? x(t) - 10 - w : left}px`
  })
  box.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden') })

  const key = (k: string, name: string) => h('span', null, h('i', { class: 'ub-k ' + k }), name)
  const el = h('div', { class: 'ub-wrap' }, box,
    h('div', { class: 'ub-leg' }, key('all', tr('All models')), m ? key('m', log.name ?? tr('Model')) : null, key('p', tr('Even pace'))))
  // Still began to record partway through the week: its title says since when.
  if (all[0][0] - start > 3600_000) el.dataset.since = tr('since {when}', { when: weekTime(all[0][0]) })
  return el
}

const chartSec = (chart: HTMLElement) => usec(tr('This week'), chart.dataset.since ?? '', tr('Still’s first reading this week. The line before it is dotted.'), chart)



export function setMode(m: 'sessions' | 'files' | 'changes'): void {
  if (!sidebarShows()) showSidebar(true)
  ws.sidebar.mode = m
  save()
  renderModes()
  renderBody()
}

function renderModes(): void {
  const mk = (m: 'sessions' | 'files' | 'changes', label: string, k: string) =>
    h('button', { class: ws.sidebar.mode === m ? 'on' : '', role: 'tab', 'aria-selected': String(ws.sidebar.mode === m), title: `${label}  ${keyLabel(k)}`, onclick: () => setMode(m) }, label)
  modesEl.replaceChildren(mk('sessions', tr('Sessions'), 'modeSessions'), mk('files', tr('Files'), 'modeFiles'), mk('changes', tr('Changes'), 'modeChanges'))
}

function renderBody(): void {
  const m = ws.sidebar.mode
  const want = m === 'sessions' ? sessionsEl : m === 'files' ? explorer.el : changes.el
  if (bodyEl.firstElementChild !== want) {
    editing?.blur() // a name being typed is kept, as when clicking away: a field taken off the page gets no blur
    bodyEl.replaceChildren(want)
    bodyEl.scrollTop = 0
    forget('sessions') // a list that comes back stands as it is, with nothing moving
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
      ws.sidebar.w = Math.max(208, Math.min(440, innerWidth - ROOM, ev.clientX))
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
    if (r.attn.kind === 'failed') return h('span', { class: 'st failed', title: r.attn.msg }, h('i'), r.attn.short ?? r.attn.msg)
    const what = r.attn.kind === 'question' ? tr('Question') : tr('Needs input')
    return s.muted ? h('span', { class: 'st dead', title: r.attn.msg }, what) : h('span', { class: 'st input', title: r.attn.msg }, h('i'), what)
  }
  if (r.state === 'starting') return h('span', { class: 'st starting' }, tr('Starting…'))
  if (r.state === 'unreachable') {
    // Its computer is off or out of reach: that much is known. Unknown is for a worker that is there and doesn't answer.
    if (s.host && !isOnline(s.host)) { const p = proj(s.project); return h('span', { class: 'st dead', title: p?.shared ? sharedFrom(p) : null }, connecting(s.host) ? tr('Connecting…') : tr('Offline')) }
    return h('span', { class: 'st dead', title: tr('Its worker did not answer. It may still be running.') }, tr('Unknown'))
  }
  // What runs says nothing in words: a ring turns while it works, and a dot stays when an agent finished unseen.
  if (isLive(s.id)) {
    if (isWorking(s.id)) return h('span', { class: 'spinner', title: tr('Working') })
    return isAgent(s.kind) && r.unseen ? h('span', { class: 'st unseen', title: tr('Finished while you were away') }, h('i')) : null
  }
  const rec = lastRun(s)
  if (!rec) return null
  if (rec.error) return h('span', { class: 'st failed' }, tr('Failed'))
  return h('span', { class: 'st dead', title: rec.ended ? new Date(rec.ended).toLocaleString(locale()) : '' }, rec.lost ? tr('Ended') : tr('Exited'))
}

function onCanvasAnywhere(sid: string): boolean {
  return Object.values(ws.canvases).some(c => !!locate(c, 's:' + sid))
}

/** A session's menu: in the list here, and on its window in the tiles view. */
export async function sessionMenu(s: Session): Promise<MenuItem[]> {
  const live = isLive(s.id)
  const r = rt(s.id)
  const items: MenuItem[] = []
  if (r.attn && !r.attn.acked) items.push({ label: tr('Acknowledge'), run: () => acknowledge(s.id) }, { sep: true })
  const can = canRun(s)
  if (can) items.push({ label: tr('Rename…'), icon: 'pencil', run: () => beginRename(s.id) })
  if (live) items.push({ label: tr('Stop'), icon: 'stop', run: () => stop(s.id) })
  else if (!can) { /* kept by the app on the server's computer: that one starts it */ }
  else if (isAgent(s.kind)) items.push({ label: tr('Resume Conversation'), run: () => resume(s.id) }, { label: tr('New Conversation'), run: () => newConversation(s.id) })
  else items.push({ label: s.kind === 'shell' ? tr('New Shell') : tr('Start'), run: () => start(s.id) })
  if (s.kind === 'process' && can) {
    items.push({ label: tr('Edit Command…'), run: async () => {
      const v = await prompt(tr('Edit command'), tr('Runs in {path}. The change applies on the next start.', { path: tildify(s.cwd) }), [{ label: tr('Command'), value: s.command, mono: true }], tr('Save'))
      if (v && v[0].trim()) setCommand(s, v[0].trim())
    } })
  }
  if (isAgent(s.kind) && can) items.push({ sep: true }, ...await sessionLaunch(s))
  const text = asText(s)
  items.push({ sep: true }, { label: text ? tr('Show Terminal') : isAgent(s.kind) ? tr('Show Conversation') : tr('Show Text'), run: () => { openFromList(s.id); turnSession(s.id, text) } }, sessionTheme(s))
  // Listening ports are looked up only when the menu opens.
  // Not for Codex or Antigravity: each listens on a port of its own, which is no page to open.
  const child = live && (!isAgent(s.kind) || s.kind === 'claude') && !s.host ? lastRun(s)?.child : undefined
  const ports = child
    ? (await rpc<Record<string, number[]>>('ports', { pids: { [s.id]: child }, skipRoot: s.kind === 'claude' ? [s.id] : [] }).catch(() => ({} as Record<string, number[]>)))[s.id] ?? []
    : []
  if (ports.length) items.push({ sep: true }, ...ports.map(p => ({ label: tr('Open http://localhost:{p}', { p }), run: () => rpc('open.url', { url: `http://localhost:${p}` }) })))
  if (!s.host) items.push({ sep: true }, { label: tr('Reveal Workspace in {fileManager}'), icon: 'folder', run: () => rpc('reveal', { path: s.cwd }) })
  else if (!mine(s)) items.push({ sep: true }, { header: true, label: whose(s) })
  const chat = talkItem(s)
  items.push({ sep: true }, ...(chat ? [chat] : []), muteItem(s))
  // One that another agent had started: whether it goes once it is done.
  if (s.parent && !s.host) items.push({ label: tr('Stay When Done'), checked: keptChild(s), run: () => { s.stays = !keptChild(s); save() } })
  if (can) items.push({ label: tr('Remove'), icon: 'xmark.circle', run: () => stopAndRemove(s.id) })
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
  const p = proj(id)
  if (p?.shared && !p.own && !isAdmin(p.shared.host)) return // the server's to name, and the owner's to say
  if (ws.sidebar.mode !== 'sessions') setMode('sessions')
  renamingProject = id
  renderSessions()
}
function renameProject(p: Project, name: string): void {
  name = name.replace(/\s+/g, ' ').trim()
  if (!name || name === p.name) return
  if (p.shared && !p.own) void rpc('project.update', { host: p.shared.host, id: p.shared.id, name }).catch((e: Error) => toast(e.message, true))
  p.name = name
  if (p.own && p.shared) oneName(p)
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

/** A click on a session shows it and hands its terminal the keyboard, unless a rename has begun (a double-click). */
function openFromList(sid: string): void {
  openView({ t: 's', sid }, 'focus', undefined, false)
  afterRender(() => { if (!renaming) focusActive() })
}

/** Any click on a row: a session that isn't running is taken up again too. */
function takeRow(sid: string): void {
  openFromList(sid)
  wake(sid)
}

/** The click that brought Still forward fell here: on a session, or a task under it, it goes there as any other does.
 *  What else a row has to press waits for a click of its own. */
export function clickedRow(at: Element): boolean {
  const row = at.closest<HTMLElement>('.row.sess, .row.task')
  if (!row || at.closest('.acts, .tchip, .tmark, input')) return false
  if (row.dataset.sid && sess(row.dataset.sid)) takeRow(row.dataset.sid)
  else row.click()
  return true
}

function sessionRow(s: Session, sel: string | undefined, nest = false): HTMLElement {
  const live = isLive(s.id)
  const row = h('div', {
    class: 'row sess' + (nest ? ' nest' : '') + (s.id === sel ? ' sel' : '') + (!live && !onCanvasAnywhere(s.id) ? ' off' : ''),
    role: 'option', 'data-sid': s.id, 'aria-selected': String(s.id === sel),
    title: `${s.name} · ${isAgent(s.kind) ? agentName(s.kind) : s.kind === 'shell' ? tr('Shell') : tr('Process')} · ${tildify(s.cwd)}${s.command ? '\n' + s.command : ''}${whose(s) ? '\n' + whose(s) : ''}`,
  })
  const name = renaming === s.id
    ? nameField(s.name, (v, how) => {
        renaming = null
        if (v != null) rename(s.id, v)
        renderSessions()
        if (how === 'key') focusActive()
        const then = renamed
        renamed = null
        then?.(v != null)
      })
    : h('span', { class: 'name' }, s.name)
  // What it is, before its name (Session icons in Settings): its agent's logo, a shell's or a process's mark. It
  // stays still: the ring at the right says that it works.
  const kind = shown('session.icons') ? icon(kindIcon(s.kind), 'kind') : null
  const named = kind ? [kind, name] : [name]
  // One button. Nothing here starts a session: a click brings it back (`wake`). On the left it takes the place of
  // what the session is, so that nothing moves under the pointer.
  const left = ws.settings.closeSide === 'left', act = sessionButton(s)
  const acts = act ? h('span', { class: 'acts' }, act) : ''
  if (left && act) { row.classList.add('x-left'); named.unshift(acts as HTMLElement) }
  if (removingSince(s.id) !== undefined) {
    // The ring fills over the countdown, picking up where it was if the list re-renders.
    row.classList.add('removing')
    row.title = tr('Removing · click the ring to cancel')
    row.append(...named, left ? '' : acts)
    return row
  }
  const st = statusText(s)
  const tasks = nest ? [] : tasksOf(s)
  const open = s.tasksOpen === true
  // The name, then at the right what it is doing, which is where it asks for you too.
  row.append(...named, st ? h('span', { class: acts && !left ? 'meta hide-on-hover' : 'meta' }, st) : '', left ? '' : acts)
  // Whose it is and whoever has it in front right now, as one stack.
  const who = sessionFaces(s)
  if (who) name.after(who)
  const said = talkMark([s])
  if (said) name.after(said)
  if (tasks.length) {
    // Its background tasks fold behind a small count after the name, so that no row keeps room in front for an
    // arrow that most of them lack.
    row.classList.add('tasked')
    name.after(h('span', {
      class: 'tchip' + (open ? ' open' : ''), title: open ? tr('Hide background tasks') : tr('Show background tasks'),
      onclick: (e: Event) => { e.stopPropagation(); s.tasksOpen = !open; save(); fold() },
    }, icon('chev'), String(tasks.length)))
  }
  if (renaming !== s.id) {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.acts, .tchip, .tmark')) return
      dragFrom(e, () => ({ view: { t: 's', sid: s.id }, label: s.name, icon: kindIcon(s.kind) }), () => takeRow(s.id), reorder(s, row))
    })
    row.addEventListener('dblclick', e => { if (canRun(s) && !(e.target as HTMLElement).closest('.acts, .tchip, .tmark')) { unwake(s.id); beginRename(s.id) } })
  }
  row.addEventListener('contextmenu', async e => { e.preventDefault(); void popup(await sessionMenu(s), e.clientX, e.clientY) })
  return row
}

// Background shells and subagents under their Claude session, while they run. Finished ones leave the list.
function taskRows(s: Session): HTMLElement | null {
  const rows = s.tasksOpen === true ? inOrder(s) : []
  return rows.length ? h('div', { class: 'tasks' }, rows.map(({ t, deep }) => taskRow(s, t, deep))) : null
}

function taskRow(s: Session, t: BgTask, deep = 0): HTMLElement {
  const by = makerOf(s, t), busy = t.kind === 'agent' // it has the ring; a shell is listed only while it runs, and needs no word for it
  const when = new Date(t.started).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
  const title = [
    t.label, t.detail && t.detail !== t.label ? t.detail : '',
    `${[by && agentName(by), t.by ? '' : busy ? tr('Subagent') : tr('Background shell')].filter(Boolean).join(' · ')} · ${tr('started {when}', { when })}`,
  ].filter(Boolean).join('\n')
  const showOutput = () => { const v = outputOf(s, nowOf(s, t)); if (v) openView(v) }
  const showTalk = async (): Promise<void> => { const v = await talkOf(s, nowOf(s, t)); if (v) openView(v); else openFromList(s.id) }
  // One that has nothing to read yet, or keeps nothing, says so rather than doing nothing.
  const nothing = () => { openFromList(s.id); const why = whyNot(s, t); if (why) toast(why) }
  const row = h('div', { class: 'row task', title, style: deep ? `--deep: ${Math.min(deep, 5)}` : undefined },
    icon('elbow'), by ? icon(kindIcon(by), 'kind') : null, h('span', { class: 'name' }, t.label || (by ? agentName(by) : '')), busy ? h('span', { class: 'meta' }, h('span', { class: 'spinner', title: tr('Working') })) : null)
  row.addEventListener('click', () => { const x = nowOf(s, t); if (talks(x)) void showTalk(); else if (x.out) showOutput(); else nothing() })
  row.addEventListener('contextmenu', e => {
    e.preventDefault()
    const items: MenuItem[] = [], x = nowOf(s, t)
    if (talks(x)) items.push({ label: tr('Show Conversation'), run: () => void showTalk() })
    if (x.out && (t.by || !busy)) items.push({ label: tr('Show Output'), run: showOutput })
    if (x.out && !s.host) items.push({ label: tr('Reveal in {fileManager}'), run: () => void rpc('reveal', { path: x.out }) })
    if ((t.kind === 'shell' || t.by) && t.detail) items.push({ label: tr('Copy Command'), run: () => void rpc('clip.write', { text: t.detail }) })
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
    // The drop goes before the first project whose row is below the pointer, among those of the same computer.
    const heads = [...sessionsEl.querySelectorAll<HTMLElement>('.row.proj')].filter(x => x.dataset.dev === head.dataset.dev)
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
    // Before the project it was dropped above, or at the end. Those that don't show keep their places.
    const vis = devices().find(d => d.host === head.dataset.dev)?.projects ?? [], before = vis[to]
    if (before !== p && vis[to - 1] !== p) {
      ws.projects = ws.projects.filter(x => x !== p)
      ws.projects.splice(before ? ws.projects.indexOf(before) : ws.projects.length, 0, p)
      save()
    }
    renderSessions()
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
}

void envInfo().catch(() => {})
/** What a project's + and its menu start: the agents, each with its logo, and a shell. One that isn't installed where the
 *  project is says so, as far as that is known, and its session offers to install it. */
function newMenu(p: Project): MenuItem[] {
  const root = p.roots[0]
  const note = (kind: Agent) => (lacking(kind, root?.host) ? tr('Not installed') : undefined)
  return [
    { label: tr('New Claude'), note: note('claude'), mark: 'agent', key: keyLabel('newClaude'), run: () => newSession('claude', { rootId: root?.id }) },
    { label: tr('New Codex'), note: note('codex'), mark: 'codex', key: keyLabel('newCodex'), run: () => newSession('codex', { rootId: root?.id }) },
    { label: tr('New Antigravity'), note: note('agy'), mark: 'agy', key: keyLabel('newAgy'), run: () => newSession('agy', { rootId: root?.id }) },
    { label: tr('New Shell'), mark: 'shell', key: keyLabel('newShell'), run: () => newSession('shell', { rootId: root?.id }) },
  ]
}

/** What a computer's + offers. */
const addMenu = (host: string): MenuItem[] => host ? [
  { label: tr('Open Workspace…'), icon: 'folder', run: () => void addProjectHere(host) },
  ...(tells(host) ? [{ sep: true }, { label: tr('New Automation…'), icon: 'clock', run: () => newAutomation('', { host }) }] : []),
] : [
  { label: tr('Open Workspace…'), icon: 'folder', key: keyLabel('openFolder'), run: () => void openFolder() },
  { sep: true },
  { label: tr('New Automation…'), icon: 'clock', key: keyLabel('newAutomation'), run: () => newAutomation() },
  { label: tr('New Connector…'), icon: 'powerplug', key: keyLabel('newConnector'), run: () => newConnector() },
]

/** The automations that work with a workspace, and a new one for it. They are the computer's, so none is shown under it. */
function automating(p: Project): MenuItem[] {
  const at = placeOf(p)
  if (!at) return []
  const add: MenuItem = { label: tr('Automate This Workspace…'), icon: 'clock', run: () => newAutomation('', { host: at.host, workspaces: [{ workspace: at.id, change: false }] }) }
  const all = (at.host ? farAutos(at.host) : automations()).filter(a => a.about?.workspaces.some(w => w.workspace === at.id || w.workspace === p.name))
  return [all.length ? { label: tr('Automations'), icon: 'clock', sub: [...all.map(a => ({ label: a.about?.icon ? `${a.about.icon} ${a.project.name}` : a.project.name, run: () => openAuto(a) })), { sep: true }, add] } : add, { sep: true }]
}

/** A computer over its projects: its name, how many sessions show under it, and how it stands, in the color of its icon
 *  and its light (`deviceState`). A click folds it. */
function deviceRow(d: Device, n: number): HTMLElement {
  const st = deviceState(d.host), open = !ws.sidebar.folded?.includes(d.host)
  const row = h('div', { class: 'row dev' + (open ? ' open' : '') + (st ? ' ' + st : '') + (d.projects.length ? '' : ' bare') + (cardOpen(d.host) ? ' held' : ''), 'data-dev': d.host, title: deviceSays(d.host) },
    h('span', { class: 'glyph', title: open ? tr('Fold') : tr('Unfold') }, icon('chev', 'chev')),
    compIcon(d.host),
    h('span', { class: 'name' }, d.host ? ws.hosts?.[d.host]?.name || tr('On a server') : hereName() || tr('This {computer}')),
    n ? h('span', { class: 'badge' }, n) : null,
    // Its + starts what belongs to a computer: a workspace, an automation, a connector (the user's design). The
    // i opens its card, as a right click on the row does, and always shows (the user's wish).
    h('span', { class: 'acts' }, (d.host ? isAdmin(d.host) && isOnline(d.host) : !boot.web) ? ibtn('plus', tr('Add'), e => void menuAt(e.currentTarget as Element, addMenu(d.host)), 'dev-add') : null,
      ibtn('info', tr('Details'), () => showComputer(d.host, row), 'dev-info')),
    h('span', { class: 'dev-light', title: standing(d.host) }))
  row.addEventListener('click', () => {
    const was = ws.sidebar.folded ?? []
    ws.sidebar.folded = was.includes(d.host) ? was.filter(x => x !== d.host) : [...was, d.host]
    save()
    fold()
  })
  row.addEventListener('contextmenu', e => { e.preventDefault(); showComputer(d.host, row) })
  return row
}

/** Where a shared project is, for its menu and its mark. */
function sharedFrom(p: Project): string {
  const host = p.shared!.host, name = ws.hosts?.[host]?.name
  return [p.own ? tr('Shared from this computer') : name ? tr('On {name}', { name }) : tr('On a server'), isOnline(host) ? '' : tr('not connected'), p.paused ? tr('paused for others') : ''].filter(Boolean).join(' · ')
}

/** Who a shared project is shared with: where it is, who is here, and who is in it. */
function sharingMenu(p: Project): MenuItem[] {
  const { host, id } = p.shared!
  const people = present(p).map(who => person(host, who))
  const admin = isAdmin(host)
  return [
    { header: true, label: sharedFrom(p) },
    ...(people.length ? [{ header: true, label: tr('Here now: {names}', { names: people.join(', ') }) }] : []),
    { label: tr('Activity…'), icon: 'clock.arrow.circlepath', run: () => { narrowActivity(host, id); openSettings('activity') } },
    ...(invites(host) ? [{ label: tr('Invite Someone…'), icon: 'person.2', run: () => void invite(host) }] : []),
    ...(admin && isOnline(host) ? [{ label: tr('Pause for Others'), icon: 'pause', checked: !!p.paused, run: () => void pauseProject(p) }] : []),
    ...(admin ? peopleOf(host) : []),
  ]
}

function projectMenu(p: Project): MenuItem[] {
  const root = p.roots[0]
  // One on a server: its folder is there, and it isn't yours alone to rename or remove.
  if (p.shared && !p.own) {
    const sh = p.shared
    return [
      ...newMenu(p), { sep: true },
      ...automating(p),
      ...sharingMenu(p),
      ...(isAdmin(sh.host) ? [{ sep: true }, { label: tr('Rename'), icon: 'pencil', run: () => beginProjectRename(p.id) },
        { label: tr('Stop Sharing…'), run: () => void stopSharing(sh.host, sh.id, p.name) }] : []),
    ]
  }
  return [
    ...newMenu(p), { sep: true },
    ...(p.shared ? [...sharingMenu(p), { sep: true }] : cloudHere() ? [{ label: tr('Share Through Still Cloud'), icon: 'cloud', run: () => void shareHere(p) }, { sep: true }] : []),
    ...automating(p),
    { label: tr('Rename'), icon: 'pencil', run: () => beginProjectRename(p.id) },
    { label: tr('Reveal in {fileManager}'), icon: 'folder', run: () => root && rpc('reveal', { path: root.path }) },
    { label: tr('Open in Terminal'), icon: 'terminal', run: () => root && rpc('open.file', { path: root.path, app: 'com.apple.Terminal' }) },
    { label: tr('Change Workspace…'), icon: 'folder.badge.gearshape', run: () => root && void changeFolder(root.id) },
    { sep: true },
    { label: tr('Remove'), icon: 'trash', run: () => removeProject(p) },
  ]
}

async function removeProject(p: Project): Promise<void> {
  const live = p.sessions.filter(id => isLive(id) && !sess(id)?.host) // a teammate's are the server's to stop
  const n = live.length, sh = p.own ? p.shared : undefined
  const unshares = sh ? tr('It stops being shared: others lose it, and what they started in it is stopped.') : ''
  const r = n
    ? await alert(tr('Stop {n} running {n#session|sessions} and remove “{name}”?', { n, name: p.name }), sentences(tr('The running sessions are stopped first, which cuts off their work. All its sessions are gone for good, with their terminal history. Your files stay as they are.'), unshares), [tr('Stop and Remove'), tr('Cancel')], 0)
    : await alert(tr('Remove “{name}” from Still?', { name: p.name }), sentences(tr('Its sessions are gone for good, with their terminal history. Your files stay as they are.'), unshares), [tr('Remove'), tr('Cancel')], 0)
  if (r !== 0) return
  // Left shared, it would come back from the server with the next change.
  if (sh) {
    try { await rpc('project.remove', { host: sh.host, id: sh.id }) } catch (e) {
      // With the server gone for good this would be the only way to be rid of it.
      if (await alert(tr('Still couldn’t stop sharing “{name}”', { name: p.name }), sentences((e as Error).message, tr('You can still remove it here. It comes back if that server runs again, unless you forget the server in Settings › Connect.')), [tr('Remove Anyway'), tr('Cancel')], 0) !== 0) return
    }
  }
  await Promise.all(live.map(sid => stop(sid)))
  for (let i = 0; i < 30 && live.some(isLive); i++) await new Promise(done => setTimeout(done, 100))
  await Promise.all(live.filter(isLive).map(sid => stop(sid, true)))
  const runs = p.sessions.map(sess).flatMap(s => s && !s.host ? s.runs.map(r => r.id) : [])
  dropProject(p)
  await rpc('run.delete', { ids: runs }).catch(() => {})
}

/** The list as it stands, for `glide`: each row by its key, a block's rows measured against the block. */
function places(): Spot[] | null {
  if (!sessionsEl.offsetParent) return null
  const out: Spot[] = [], cards = sessionsEl.classList.contains('cards')
  const walk = (box: HTMLElement, within?: string) => {
    let head = '' // a block belongs to the row before it
    for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
      const d = el.dataset, c = el.classList, block = c.contains('kids') || c.contains('tasks')
      const key = block ? head + '/' : d.sid ? 's' + d.sid : d.p ? 'p' + d.p : c.contains('dev') ? 'd' + (d.dev ?? '') : c.contains('hist') ? 'h' + within
        : c.contains('dev-none') ? 'n' + head : c.contains('arch') ? 'a' : d.canvas ? 'c' + d.canvas : ''
      if (!key) continue
      // What folds: a row with an arrow of its own, or the count of a session's background tasks.
      const folds = c.contains('tasked') ? el.querySelector('.tchip') : c.contains('proj') || c.contains('dev') || c.contains('hist') || c.contains('arch') ? el : null
      out.push({
        key, el, x: 0, y: el.offsetTop - (el.offsetParent === box ? 0 : box.offsetTop), h: el.offsetHeight, in: within, block,
        round: block && cards && !within ? '0 0 10px 10px' : undefined, // a card's foot keeps its corners while it is uncovered
        open: folds?.classList.contains('open'), arrow: folds?.querySelector('.i-chev'),
        state: d.sid ? el.querySelector(':scope > .meta > *')?.className ?? '' : undefined,
      })
      if (c.contains('kids')) walk(el, key)
      if (!block) head = key
    }
  }
  walk(sessionsEl)
  return out
}

// What one of the list's own arrows folds or unfolds is uncovered from its top; what comes otherwise fades in.
let folding = false
function fold(): void { folding = true; renderSessions() }

/** Rows glide to where they stand now, and the status that has just changed shows it: the dot of an agent that
 *  finished pops in where its ring was, and the words of one that asks fade in. */
function moveSessions(): void {
  for (const s of glide('sessions', places(), folding)) {
    const st = s.el.querySelector(':scope > .meta > .st')
    if (s.state === 'st unseen') pop(st?.firstElementChild)
    else if (s.state === 'st input') fade(st)
  }
  folding = false
}

/** Automations and connectors are renamed in the list as sessions are, by a double-click. */
let renamingOwn: string | null = null
function renameOwn(key: string): void {
  renamingOwn = key
  renderSessions()
}
function nameable(els: HTMLElement[]): HTMLElement[] {
  for (const row of els.flatMap(el => [...el.querySelectorAll<HTMLElement>('.row.conn')])) {
    const key = row.dataset.sid!, c = connectors().find(c => keyOf(c) === key), a = c ? undefined : automation(key.slice(5))
    if (!c && !a?.about) continue
    row.addEventListener('dblclick', () => renameOwn(key))
    if (renamingOwn === key) row.querySelector('.name')!.replaceWith(nameField((c ?? a)!.project.name, v => {
      renamingOwn = null
      if (v?.trim()) { if (c) callConnector(c, v); else callIt(a!, v) }
      renderSessions()
    }))
  }
  return els
}

/** The conversations of a connector or an automation, under its row: the one with its agent, the last, while it runs or is
 *  open somewhere, since a button leads to it, and any other always, since nothing else does. */
const talksOf = (sel: string | undefined) => (ids: (string | undefined)[]): HTMLElement[] =>
  ids.map(id => (id ? sess(id) : undefined)).filter((s): s is Session => !!s).filter((s, i, all) => i < all.length - 1 || isLive(s.id) || !!rt(s.id).attn || onCanvasAnywhere(s.id)).map(s => sessionRow(s, sel, true))
/** The connectors, under the workspaces: each with how it stands, and its conversations under it. */
function connectorRows(sel: string | undefined): HTMLElement[] {
  const all = connectors(), own = chats()
  if (!all.length && !own?.sessions.length) return []
  lookAgain()
  const key = '#connectors', open = !ws.sidebar.folded?.includes(key)
  const head = h('div', { class: 'row proj conn-head bare' + (open ? ' open' : ''), 'data-p': key, onclick: () => {
    const was = ws.sidebar.folded ?? []
    ws.sidebar.folded = open ? [...was, key] : was.filter(x => x !== key)
    save()
    fold()
  } },
    h('span', { class: 'glyph', title: open ? tr('Fold') : tr('Unfold') }, icon('chev', 'chev')), h('span', { class: 'name' }, tr('Connectors')),
    h('span', { class: 'acts' }, ibtn('plus', tr('New Connector or Session'), e => void menuAt(e.currentTarget as Element, besideConnectors()))))
  head.addEventListener('pointerenter', () => void envInfo().catch(() => {})) // its menu says what is installed
  if (!open) return [head]
  const kids = h('div', { class: 'kids' })
  for (const c of all) {
    const here = ws.active === c.project.canvas && !sel, how = standsAs(c)
    const says = how === 'ready' ? tr('Connected') : how === 'locked' ? tr('Needs a password') : tr('Not finished')
    const row = h('div', { class: 'row sess conn' + (here ? ' sel' : ''), role: 'option', 'data-sid': keyOf(c), 'aria-selected': String(here),
      title: `${c.project.name} · ${says}` },
      h('span', { class: 'conn-icon' }, c.icon || icon('plug')), h('span', { class: 'name' }, c.project.name),
      h('span', { class: 'meta' }, how !== 'ready' ? h('span', { class: 'st dead' }, says) : null))
    const now = () => connectors().find(x => x.project === c.project) ?? c // a row that looks the same is kept
    row.addEventListener('click', () => openConnector(now()))
    row.addEventListener('contextmenu', e => { e.preventDefault(); void popup(connectorMenu(now()), e.clientX, e.clientY) })
    kids.append(row, ...talksOf(sel)(c.project.sessions))
  }
  if (own?.sessions.length) kids.append(...sharedRows(own, sel))
  return [head, kids]
}
/** The sessions that use the connectors, whichever: under all of them, since they belong to none. */
function sharedRows(p: Project, sel: string | undefined): HTMLElement[] {
  const all = p.sessions.map(sess).filter((s): s is Session => !!s), open = all.filter(s => isLive(s.id) || !!rt(s.id).attn || onCanvasAnywhere(s.id) || s.pinned || !lastRun(s))
  const old = all.filter(s => !open.includes(s)).sort((a, b) => (lastRun(b)?.ended ?? 0) - (lastRun(a)?.ended ?? 0))
  const head = (name: string, on: boolean, turn: () => void, n: number, more = '') => h('div', { class: 'row sess off hist' + more + (on ? ' open' : ''), onclick: () => { turn(); save(); fold() } },
    h('span', { class: 'glyph' }, icon('chev')), h('span', { class: 'name' }, name), on && !more ? null : h('span', { class: 'meta' }, n))
  const row = (s: Session) => { const el = sessionRow(s, sel, true); el.classList.add('shared'); return el }
  return [head(tr('Sessions'), p.open, () => { p.open = !p.open }, all.length), ...(!p.open ? [] : [...open.map(row),
    ...(old.length ? [head(tr('History'), !!p.historyOpen, () => { p.historyOpen = !p.historyOpen }, old.length, ' shared'), ...(p.historyOpen ? old.map(row) : [])] : [])])]
}
/** What the + beside Connectors offers: another one, or an agent that uses those there are. */
const besideConnectors = (): MenuItem[] => [
  { label: tr('New Connector…'), icon: 'powerplug', key: keyLabel('newConnector'), run: () => newConnector() },
  ...(connectors().some(c => standsAs(c) === 'ready') ? [{ sep: true }, ...(['claude', 'codex', 'agy'] as const).map(kind => ({
    label: tr(({ claude: 'New Claude', codex: 'New Codex', agy: 'New Antigravity' } as const)[kind]), mark: kindIcon(kind), note: lacking(kind) ? tr('Not installed') : undefined, run: () => void startWith(kind).catch(e => toast(String((e as Error)?.message ?? e), true)) }))] : []),
]

function renderSessions(): void {
  if (ws.sidebar.mode !== 'sessions' || !sessionsEl || editing?.isConnected) return
  const sel = selectedSid()
  const out: HTMLElement[] = []

  const mixed = Object.values(ws.canvases).filter(c => !c.project)
  if (mixed.length) {
    out.push(h('div', { class: 'sec' }, h('span', { class: 'grow' }, tr('Canvases')), ibtn('plus', tr('New Canvas'), () => promptCanvas())))
    for (const c of mixed) {
      const row = h('div', { class: 'row' + (ws.active === c.id ? ' sel' : ''), 'data-canvas': c.id, onclick: () => activate(c.id) },
        h('span', { class: 'glyph' }, icon('canvas')), h('span', { class: 'name' }, c.name))
      row.addEventListener('contextmenu', e => {
        e.preventDefault()
        void popup([
          { label: tr('Rename…'), run: async () => { const v = await prompt(tr('Rename canvas'), '', [{ value: c.name }], tr('Rename')); if (v?.[0].trim()) { c.name = v[0].trim(); save(); invalidate('sidebar', 'toolbar') } } },
          { label: tr('Delete Canvas'), run: () => { dropDocs(c); delete ws.canvases[c.id]; if (ws.active === c.id) ws.active = visibleProjects()[0]?.canvas ?? null; save(); invalidate('sidebar', 'canvas', 'toolbar') } },
        ], e.clientX, e.clientY)
      })
      out.push(row)
    }
  }

  sessionsEl.classList.toggle('icons', shown('session.icons'))
  const cards = ws.settings.projects === 'cards'
  if (cards !== sessionsEl.classList.contains('cards')) forget('sessions') // another layout is another picture
  sessionsEl.classList.toggle('cards', cards)
  // Each computer is a row over its projects, this one also when it is alone: what there is to look after of it is
  // there, linking it included, and its + is where a workspace is opened, on a server's own page too.
  const devs = devices()
  // What to do about it is on the canvas, with a button.
  const none = () => mayAdd() || devs.length > 1 ? h('div', { class: 'dev-none' }, tr('No workspaces yet.'))
    : h('div', { class: 'empty-side' }, h('b', null, `${tr('No workspaces yet.')} `), tr('The owner can let you into one. It shows up here as soon as they do.'))
  if (!devs.length) out.push(none())

  // Uncommitted files beside each project: the checkouts not read yet are read now.
  const marks = shown('git.changes')
  if (marks) void scanChanges()
  // A project's sessions: those that show, and those under History.
  const list = (p: Project) => p.sessions.map(id => ws.sessions[id]).filter((s): s is Session => !!s)
  const parts = (p: Project) => {
    const all = list(p), active = all.filter(s => isLive(s.id) || onCanvasAnywhere(s.id) || s.pinned || !lastRun(s))
    return { active, history: all.filter(s => !active.includes(s)) }
  }
  for (const d of devs) {
   out.push(deviceRow(d, d.projects.reduce((n, p) => n + parts(p).active.length, 0)))
   if (ws.sidebar.folded?.includes(d.host)) continue
   if (!d.projects.length) out.push(none())
   for (const p of d.projects) {
    const root = p.roots[0]
    const loose = marks && root?.git ? uncommitted(root.id) : 0
    const { active, history } = parts(p)
    // Everyone is one bubble, where they are: on the row of the session they have in front, and here on the heading
    // when no row below is theirs (they read a file, their session is under History, or the project is folded).
    const onRow = new Set(!p.open ? [] : [...active, ...(p.historyOpen ? history : [])].map(s => s.id))
    const elsewhere = p.shared ? whereabouts(p).filter(w => !w.sid || !onRow.has(w.sid)) : []
    const at = self(), own = at.p === p && !onRow.has(at.sid) ? ownFace(p) : null
    // The arrow that folds it, a folder and its name, as in a file list (the user's wish). Its + shows under the
    // pointer, and stays on a project with nothing in it, which has no other way to begin.
    const head = h('div', { class: 'row proj' + (p.open ? ' open' : '') + (active.length ? '' : ' bare'), title: root ? tildify(root.path) : '', 'data-dev': d.host, 'data-p': p.id },
      h('span', { class: 'glyph', title: p.open ? tr('Fold') : tr('Unfold'), onclick: (e: MouseEvent) => { e.stopPropagation(); p.open = !p.open; save(); fold() } }, icon('chev', 'chev')),
      icon('folder'),
      renamingProject === p.id
        ? nameField(p.name, v => { renamingProject = null; if (v != null) renameProject(p, v); renderSessions() })
        : h('span', { class: 'name' }, p.name),
      p.shared && (p.own || p.paused) ? h('span', { class: 'proj-shared' + (isOnline(p.shared.host) ? '' : ' off'), title: sharedFrom(p) }, icon('people')) : null,
      // A click on one goes where they are. Where that is shows in the bubble, since a row that looks the same keeps its handlers.
      stack([own, ...elsewhere.slice(0, 4).map(w => {
        const f = placed(p.shared!.host, w.id, tr('{name} is {what}', { name: w.name, what: w.what }), true)
        f.dataset.go = w.sid ?? ''
        f.onclick = () => { if (w.sid) openView({ t: 's', sid: w.sid }) }
        return f
      })], elsewhere.slice(4).map(w => tr('{name} is {what}', { name: w.name, what: w.what })), p.id),
      p.open ? null : talkMark(list(p)),
      loose ? h('span', { class: 'proj-changes', title: `${tr('{n} uncommitted {n#file|files}', { n: loose })}\n${tr('Click to show Changes')}`,
        onclick: (e: MouseEvent) => { e.stopPropagation(); activate(p.canvas); setMode('changes') } }, loose > 999 ? '999+' : String(loose)) : null,
      h('span', { class: 'acts' }, ibtn('plus', tr('New session'), e => void menuAt(e.currentTarget as Element, newMenu(p)))))
    head.addEventListener('pointerdown', e => dragProject(e, p, head))
    head.addEventListener('pointerenter', () => void envInfo(p.roots[0]?.host).catch(() => {})) // its menu says what is installed there
    head.addEventListener('click', () => { if (renamingProject !== p.id) { activate(p.canvas); p.open = true; fold() } })
    head.addEventListener('dblclick', e => { if (!(e.target as HTMLElement).closest('.acts, .glyph, .proj-changes, .faces, .tmark')) beginProjectRename(p.id) })
    head.addEventListener('contextmenu', e => { e.preventDefault(); void popup(projectMenu(p), e.clientX, e.clientY) })
    out.push(head)
    if (!p.open) continue
    const kids = h('div', { class: 'kids' })
    for (const [s, deep] of nested(active)) {
      const row = sessionRow(s, sel, deep > 0), tasks = taskRows(s)
      if (deep) for (const el of [row, tasks]) { el?.classList.add('crew'); el?.style.setProperty('--deep', String(deep)) }
      kids.append(row, tasks ?? '')
    }
    if (history.length) {
      // In a card it is the card's foot, and says how many there are.
      kids.append(h('div', { class: 'row sess off hist' + (p.historyOpen ? ' open' : ''), onclick: () => { p.historyOpen = !p.historyOpen; save(); fold() } },
        h('span', { class: 'glyph' }, icon('chev')), ...(cards ? [h('span', { class: 'name' }, tr('{n} in history', { n: history.length })), p.historyOpen ? null : talkMark(history)]
          : [h('span', { class: 'name' }, tr('History')), p.historyOpen ? null : talkMark(history), h('span', { class: 'meta' }, history.length)])))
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
   out.push(...nameable([...autoRows(sel, d.host, talksOf(sel)), ...(d.host ? [] : connectorRows(sel))])) // they run on that computer, with its agents and passwords
  }

  const scroll = bodyEl.scrollTop
  setKids(sessionsEl, out, n => n.classList.contains('kids'))
  bodyEl.scrollTop = scroll
  afterRender(moveSessions)
}

async function promptCanvas(): Promise<void> {
  const v = await prompt(tr('New canvas'), tr('A canvas arranges sessions from any workspace. Each stays in its own.'), [{ placeholder: tr('Checkout') }], tr('Create'))
  if (v?.[0].trim()) newCanvas(v[0].trim())
}

let footEl: HTMLElement
/** At the foot, beside the account of Still Cloud: yours on a server whose own page this is, and Settings. */
function renderFoot(): void {
  if (!footEl) return
  const host = boot.web ? accountHost() : undefined
  const at = host ? ws.hosts?.[host] : undefined, me = at?.cloud ? undefined : at, mine_ = me?.people?.[me.person]
  setKids(footEl, [
    ...(me ? [accountButton(h('span', { class: 'acct-pic you' }, bubble(mine_?.name ?? '', me.person, mine_?.avatar, '', 'big')), mine_?.name || tr('Account'), tr('Your account'), () => openSettings('account'))] : []),
    // On a phone or a tablet, by choice: the way back to the page that is made for one (web/src/browser.ts).
    ...(boot.web && matchMedia('(pointer: coarse)').matches ? [ibtn('phone', tr('Phone Layout'), () => void rpc('web.view', { to: 'phone' }))] : []),
    ibtn('gear', tr('Settings'), () => openSettings()),
  ])
}

on('sidebar', () => { renderModes(); renderFoot(); renderCloud(); if (ws.sidebar.mode === 'sessions') renderSessions() })
on('presence', () => { if (ws.sidebar.mode === 'files') explorer.repaint(); else if (ws.sidebar.mode === 'changes') changes.repaint() })
on('explorer', () => { if (ws.sidebar.mode === 'files') explorer.update() })
on('changes', () => { if (ws.sidebar.mode === 'changes') changes.update(false); else if (listShown()) void scanChanges() })
// A commit made in a shell or another app shows when Still comes to the front, or within half a minute while it stays there.
const listShown = () => ws.sidebar.mode === 'sessions' && sidebarShows()
window.addEventListener('focus', () => { if (listShown()) void scanChanges(5000) })
setInterval(() => { if (document.hasFocus() && listShown()) void scanChanges(20_000) }, 30_000)

export { renderModes }
