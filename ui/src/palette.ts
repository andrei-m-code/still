// Command palette: sessions (⌘K), commands (⇧⌘P, or ">"), files (⌘P).

import { activate, openView } from './actions'
import { rpc } from './bridge'
import { runCommand } from './commands'
import { openPreview, resolveRoot } from './explorer'
import { commands, keyLabel } from './keymap'
import { basename, dirname, isLive, proj, rootById, rt, ws } from './store'
import { h, icon, kindIcon } from './ui'

type Mode = 'sessions' | 'commands' | 'files'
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

const fileCache = new Map<string, { at: number; files: string[] }>()

export function openPalette(mode: Mode = 'sessions'): void {
  const overlay = document.getElementById('overlay')!
  const prevFocus = document.activeElement as HTMLElement | null
  const input = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Search' }) as HTMLInputElement
  const list = h('div', { class: 'list', role: 'listbox' })
  let items: Item[] = []
  let sel = 0
  let files: string[] | null = null
  const root = resolveRoot().rootId
  input.placeholder = mode === 'commands' ? 'Run a command…' : mode === 'files' ? `Open a file in ${root ? rootById(root)?.root.name ?? '' : 'the workspace'}…` : 'Find a session, project or canvas…'
  if (mode === 'commands') input.value = '>'

  const close = (refocus = true) => {
    overlay.replaceChildren()
    if (refocus) prevFocus?.focus?.()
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
        const state = r.attn && !r.attn.acked ? (r.attn.kind === 'failed' ? 'Failed' : 'Needs input') : isLive(s.id) ? (r.agent === 'working' ? 'Working' : 'Running') : s.archived ? 'Archived' : 'Stopped'
        out.push({ glyph: kindIcon(s.kind), title: s.name, sub: `${p?.name ?? ''} · ${state}`, ...f, idx: f.idx.filter(i => i < s.name.length), score: f.score + (isLive(s.id) ? 2 : 0) + (r.attn ? 3 : 0), run: () => openView({ t: 's', sid: s.id }), group: 'Sessions' })
      }
      for (const p of ws.projects) {
        const f = fuzzy(q, p.name)
        if (f) out.push({ glyph: 'folder', title: p.name, sub: 'Project', ...f, score: f.score - 1, run: () => activate(p.canvas), group: 'Projects' })
      }
      for (const c of Object.values(ws.canvases)) {
        if (c.project) continue
        const f = fuzzy(q, c.name)
        if (f) out.push({ glyph: 'canvas', title: c.name, sub: 'Canvas', ...f, score: f.score - 1, run: () => activate(c.id), group: 'Canvases' })
      }
    }
    if (input.value.replace(/^>/, '').trim()) out.sort((a, b) => b.score - a.score)
    return out.slice(0, 200)
  }

  const render = () => {
    items = compute()
    sel = Math.min(sel, Math.max(0, items.length - 1))
    list.replaceChildren(...items.map((it, i) => {
      const el = h('div', { class: 'it' + (i === sel ? ' on' : ''), role: 'option', 'aria-selected': String(i === sel) },
        h('span', { class: 'glyph' }, icon(it.glyph)),
        h('span', { class: 't' }, ...marked(it.title, it.idx)),
        it.sub ? h('span', { class: 's' }, it.sub) : null,
        it.kbd ? h('kbd', null, it.kbd) : null)
      el.addEventListener('mousemove', () => { if (sel !== i) { sel = i; paint() } })
      el.addEventListener('click', () => { close(false); it.run() })
      return el
    }))
    if (!items.length && (input.value.replace(/^>/, '').trim() || mode === 'files')) list.replaceChildren(h('div', { class: 'none' }, files === null && mode === 'files' ? 'Loading files…' : 'No matches'))
  }
  const paint = () => {
    list.querySelectorAll('.it').forEach((el, i) => el.classList.toggle('on', i === sel))
    ;(list.children[sel] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' })
  }

  input.addEventListener('input', () => { sel = 0; render() })
  input.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); paint() }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); sel = Math.max(0, sel - 1); paint() }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[sel]; close(false); it?.run() }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
  })

  overlay.replaceChildren(h('div', { class: 'scrim', onclick: () => close() }), h('div', { class: 'palette', role: 'dialog', 'aria-label': 'Command palette' }, h('div', { class: 'field' }, icon(mode === 'commands' ? 'chev' : 'search'), input), list))
  input.focus()
  render()

  if (mode === 'files' && root) {
    const path = root === '~' ? null : rootById(root)?.root.path
    const cached = fileCache.get(root)
    if (cached && Date.now() - cached.at < 30000) { files = cached.files; render() }
    else if (path) rpc<string[]>('fs.walk', { path }).then(f => { files = f; fileCache.set(root, { at: Date.now(), files: f }); if (input.isConnected) render() }).catch(() => { files = []; render() })
    else { files = []; render() }
  }
}
