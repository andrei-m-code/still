// Command palette. ⌘K searches everything: sessions, projects, files in the current project, settings,
// usage and commands. ⇧⌘P (or ">") runs a command, ⌘P opens a file.

import { activate, openView, wake } from './actions'
import { boot, rpc } from './bridge'
import { runCommand } from './commands'
import { openPreview, resolveRoot } from './explorer'
import { commands, keyLabel } from './keymap'
import { basename, dirname, hostOf, isLive, proj, rootById, rt, visibleProjects, ws } from './store'
import { openSettings, setTheme, settingSections, settingsIndex, themeChoices } from './settings'
import { showUsage } from './sidebar'
import { h, icon, kindIcon } from './ui'
import { tr } from './words'

type Mode = 'sessions' | 'commands' | 'files'
const CAP: Record<string, number> = { Sessions: 10, Projects: 5, Canvases: 5, Files: 8, Settings: 6, Themes: 12, Usage: 1, Commands: 6 }
interface Item { glyph: string; title: string; sub?: string; kbd?: string; score: number; idx: number[]; run: () => void; group?: string }

function fuzzy(q: string, s: string): { score: number; idx: number[] } | null {
  q = q.trim().toLowerCase()
  if (!q) return { score: 0, idx: [] }
  const sl = s.toLowerCase()
  const idx: number[] = []
  let si = 0, score = 0, prev = -2
  for (const ch of q) {
    if (ch === ' ') continue
    const j = sl.indexOf(ch, si)
    if (j < 0) return null
    idx.push(j)
    score += (j === prev + 1 ? 6 : 0) + (j === 0 || /[\s/._-]/.test(s[j - 1]) ? 4 : 0) - Math.min(4, j - si) * 0.3
    prev = j
    si = j + 1
  }
  return { score: score - s.length * 0.02, idx }
}

function marked(s: string, idx: number[]): (string | HTMLElement)[] {
  if (!idx.length) return [s]
  const set = new Set(idx)
  const out: (string | HTMLElement)[] = []
  let buf = '', on = false
  for (let i = 0; i < s.length; i++) {
    const m = set.has(i)
    if (m !== on) { if (buf) out.push(on ? h('mark', null, buf) : buf); buf = ''; on = m }
    buf += s[i]
  }
  if (buf) out.push(on ? h('mark', null, buf) : buf)
  return out
}

// The files of the folder last searched, for half a minute: one list, not one for every folder ever searched.
let fileCache: { root: string; at: number; files: string[] } | undefined

export function openPalette(mode: Mode = 'sessions'): void {
  const overlay = document.getElementById('overlay')!
  const prevFocus = document.activeElement as HTMLElement | null
  const input = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': tr('Search') }) as HTMLInputElement
  const list = h('div', { class: 'list', role: 'listbox' })
  let items: Item[] = []
  let sel = 0
  let files: string[] | null = null
  const root = resolveRoot().rootId
  input.placeholder = mode === 'commands' ? tr('Run a command…') : mode === 'files' ? root ? tr('Open a file in {name}…', { name: rootById(root)?.root.name ?? '' }) : tr('Open a file…') : tr('Search sessions, files, settings and commands…')
  if (mode === 'commands') input.value = '>'

  // The keyboard goes back to where it was, also before a command runs: one that takes it nowhere leaves it there.
  const close = () => {
    overlay.replaceChildren()
    prevFocus?.focus?.()
  }

  const compute = () => {
    let q = input.value
    let m: Mode = mode
    if (q.startsWith('>')) { m = 'commands'; q = q.slice(1) }
    else if (mode === 'commands') m = 'sessions'
    const out: Item[] = []
    if (m === 'commands') {
      for (const c of commands) {
        const f = fuzzy(q, c.label)
        if (f) out.push({ glyph: 'chev', title: c.label, sub: c.group, kbd: keyLabel(c.id), ...f, run: () => runCommand(c.id) })
      }
    } else if (m === 'files') {
      if (!files) return []
      for (const p of files) {
        const f = fuzzy(q, p)
        if (f) out.push({ glyph: 'file', title: basename(p), sub: dirname(p), ...f, idx: [], run: () => root && openPreview({ t: 'f', root, path: p }, true) })
        if (out.length > 4000) break
      }
    } else {
      const archived = /\barchived?\b/i.test(q)
      for (const s of Object.values(ws.sessions)) {
        if (s.archived && !archived) continue
        const p = proj(s.project)
        const f = fuzzy(q.replace(/\barchived?\b/i, ''), s.name) ?? fuzzy(q, `${s.name} ${p?.name ?? ''}`)
        if (!f) continue
        const r = rt(s.id)
        const state = r.attn && !r.attn.acked ? (r.attn.kind === 'failed' ? tr('Failed') : tr('Needs input')) : isLive(s.id) ? (r.agent === 'working' ? tr('Working') : tr('Running')) : s.archived ? tr('Archived~one') : tr('Stopped')
        out.push({ glyph: kindIcon(s.kind), title: s.name, sub: `${p?.name ?? ''} · ${state}`, ...f, idx: f.idx.filter(i => i < s.name.length), score: f.score + (isLive(s.id) ? 2 : 0) + (r.attn ? 3 : 0), run: () => { openView({ t: 's', sid: s.id }); wake(s.id) }, group: tr('Sessions') })
      }
      for (const p of visibleProjects()) {
        const f = fuzzy(q, p.name)
        if (f) out.push({ glyph: 'folder', title: p.name, sub: tr('Project'), ...f, score: f.score - 1, run: () => activate(p.canvas), group: tr('Projects') })
      }
      for (const c of Object.values(ws.canvases)) {
        if (c.project) continue
        const f = fuzzy(q, c.name)
        if (f) out.push({ glyph: 'canvas', title: c.name, sub: tr('Canvas'), ...f, score: f.score - 1, run: () => activate(c.id), group: tr('Canvases') })
      }
      if (q.trim()) everything(q, out)
    }
    if (!input.value.replace(/^>/, '').trim()) return out.slice(0, 200)
    if (m !== 'sessions') return out.sort((a, b) => b.score - a.score).slice(0, 200)
    // Grouped: the strongest group first, each sorted and capped.
    const groups = new Map<string, Item[]>()
    for (const it of out) { const g = it.group ?? ''; if (!groups.has(g)) groups.set(g, []); groups.get(g)!.push(it) }
    const best = (l: Item[]) => Math.max(...l.map(x => x.score))
    return [...groups.entries()].sort((a, b) => best(b[1]) - best(a[1]))
      .flatMap(([g, l]) => l.sort((a, b) => b.score - a.score).slice(0, CAP[g] ?? 8))
  }

  /** The rest of the workspace for a typed query: files in the current project, settings, usage and
   *  commands. Only close matches, so scattered letters in long names don't crowd the list. */
  const everything = (q: string, out: Item[]) => {
    const close = (f: { score: number } | null) => !!f && f.score >= q.replace(/\s/g, '').length * 2.5
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (files) {
      let n = 0
      for (const p of files) {
        const f = fuzzy(q, basename(p)) ?? fuzzy(q, p)
        if (close(f)) out.push({ glyph: 'file', title: basename(p), sub: dirname(p), ...f!, idx: fuzzy(q, basename(p))?.idx ?? [], score: f!.score - 2, run: () => root && openPreview({ t: 'f', root, path: p }, true), group: tr('Files') })
        if (++n > 20000) break
      }
    }
    for (const r of settingsIndex()) {
      const f = fuzzy(q, r.label)
      const inHint = words.every(w => `${r.label} ${r.hint} ${r.sectionLabel}`.toLowerCase().includes(w))
      if (close(f) || inHint) out.push({ glyph: 'gear', title: r.label, sub: tr('Settings · {section}', { section: r.sectionLabel }), score: close(f) ? f!.score : 0, idx: close(f) ? f!.idx : [], run: () => openSettings(r.section, r.label), group: tr('Settings') })
    }
    for (const x of settingSections()) {
      const f = fuzzy(q, x.label)
      if (close(f) || /^settings?|prefer/i.test(q.trim()) || tr('Settings').toLowerCase() === q.trim().toLowerCase()) out.push({ glyph: 'gear', title: x.label, sub: tr('Settings'), score: f?.score ?? 0, idx: close(f) ? f!.idx : [], run: () => openSettings(x.id), group: tr('Settings') })
    }
    for (const t of themeChoices()) {
      const f = fuzzy(q, tr('{label} theme', { label: t.label }))
      if (close(f) || (words.includes('theme') && words.length === 1)) out.push({ glyph: 'appearance', title: tr('{label} theme', { label: t.label }), sub: ws.settings.theme === t.id ? tr('Current') : tr('Switch theme'), score: f?.score ?? 0, idx: close(f) ? f!.idx : [], run: () => setTheme(t.id), group: tr('Themes') })
    }
    const u = ws.usage
    if ((!boot.web || u || ws.codexUsage || ws.agyUsage) && (fuzzy(q, tr('Usage limits')) || words.some(w => /^(usage|limits?|quota|week(ly)?|session|fable|plan|reset)/.test(w)))) {
      const parts = [u?.session ? tr('Session {n}%', { n: Math.round(u.session.pct) }) : '', u?.week ? tr('Week {n}%', { n: Math.round(u.week.pct) }) : ''].filter(Boolean)
      out.push({ glyph: 'gauge', title: tr('Usage limits'), sub: parts.join(' · ') || 'Claude Code', score: 30, idx: [], run: () => showUsage(), group: tr('Usage') })
    }
    for (const c of commands) {
      const f = fuzzy(q, c.label)
      if (close(f)) out.push({ glyph: 'chev', title: c.label, sub: c.group, kbd: keyLabel(c.id), ...f!, score: f!.score - 1, run: () => runCommand(c.id), group: tr('Commands') })
    }
  }

  const render = () => {
    items = compute()
    sel = Math.min(sel, Math.max(0, items.length - 1))
    const grouped = mode !== 'commands' && mode !== 'files' && !input.value.startsWith('>') && !!input.value.trim()
    list.replaceChildren(...items.flatMap((it, i) => {
      const head = grouped && it.group !== items[i - 1]?.group ? [h('div', { class: 'gh' }, it.group ?? '')] : []
      const el = h('div', { class: 'it' + (i === sel ? ' on' : ''), role: 'option', 'aria-selected': String(i === sel) },
        h('span', { class: 'glyph' }, icon(it.glyph)),
        h('span', { class: 't' }, ...marked(it.title, it.idx)),
        it.sub ? h('span', { class: 's' }, it.sub) : null,
        it.kbd ? h('kbd', null, it.kbd) : null)
      el.addEventListener('mousemove', () => { if (sel !== i) { sel = i; paint() } })
      el.addEventListener('click', () => { close(); it.run() })
      return [...head, el]
    }))
    if (!items.length && (input.value.replace(/^>/, '').trim() || mode === 'files')) list.replaceChildren(h('div', { class: 'none' }, files === null && mode === 'files' ? tr('Loading files…') : tr('No matches')))
  }
  const paint = () => {
    list.querySelectorAll('.it').forEach((el, i) => el.classList.toggle('on', i === sel))
    ;(list.querySelectorAll('.it')[sel] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' })
  }

  input.addEventListener('input', () => { sel = 0; render() })
  input.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); paint() }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); sel = Math.max(0, sel - 1); paint() }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[sel]; close(); it?.run() }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
  })

  overlay.replaceChildren(h('div', { class: 'scrim', onclick: () => close() }), h('div', { class: 'palette', role: 'dialog', 'aria-label': tr('Command palette') }, h('div', { class: 'field' }, icon(mode === 'commands' ? 'chev' : 'search'), input), list))
  input.focus()
  render()

  if (root && mode !== 'commands') {
    const path = root === '~' ? null : rootById(root)?.root.path
    if (fileCache?.root === root && Date.now() - fileCache.at < 30000) { files = fileCache.files; render() }
    else if (path) rpc<string[]>('fs.walk', { path, host: hostOf(root) }).then(f => { files = f; fileCache = { root, at: Date.now(), files: f }; if (input.isConnected) render() }).catch(() => { files = []; render() })
    else { files = []; render() }
  }
}
