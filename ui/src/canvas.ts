// The tiled canvas: split tree, tab groups, dividers, drag and drop.

import {
  acknowledge, ensureHistory, focusActive, hideView, newSession, openFolder, openView, renderEnd, restart, resume, stop,
} from './actions'
import { activeView, checkpoint, findGroup, focusedGroup, groups, insert, locate, neighbor, normalize, splitWith, vkey } from './layout'
import { keyLabel } from './keymap'
import {
  type Canvas, type Group, type Node, type Side, type Split, type View,
  basename, cv, invalidate, isLive, on, rootById, rt, save, sess, tildify, ws,
} from './store'
import { terms, termFor } from './term'
import { type MenuItem, h, ibtn, icon, kindIcon, menuAt, midTrunc, popup } from './ui'
import { absPath, copyPath, docFor, dropDoc } from './views'
import { rpc } from './bridge'

const mounted = new Map<string, { unmount(): void }>()

export interface Drag { view: View; label: string; icon: string }

// ------------------------------------------------------------ labels

export function viewLabel(v: View): { label: string; glyph: string; title: string } {
  if (v.t === 's') {
    const s = sess(v.sid)
    return { label: s?.name ?? 'Missing session', glyph: s ? kindIcon(s.kind) : 'warn', title: s ? `${s.name} · ${tildify(s.cwd)}` : 'This session was removed' }
  }
  const r = rootById(v.root)?.root
  const rel = v.path
  const title = `${rel}${r ? ' · ' + r.name : ''}`
  if (v.t === 'f' && v.name) return { label: v.name, glyph: 'shell', title: '/' + rel }
  if (v.t === 'f') return { label: basename(rel), glyph: 'file', title }
  return { label: basename(rel), glyph: 'diff', title: `${title} · ${v.kind}` }
}

export function statusMark(sid: string): HTMLElement | null {
  const r = rt(sid)
  const s = sess(sid)
  if (!s) return null
  if (r.attn && !r.attn.acked) {
    const cls = r.attn.kind === 'failed' ? 'failed' : 'input'
    return h('span', { class: 'st ' + cls, title: r.attn.msg }, h('i'))
  }
  if (r.state === 'starting') return h('span', { class: 'st starting', title: 'Starting' }, h('i'))
  if (!isLive(sid)) return null
  if (s.kind === 'claude') {
    if (r.agent === 'working') return h('span', { class: 'st working', title: 'Working' }, h('i'))
    if (r.unseen) return h('span', { class: 'st unseen', title: 'Finished while you were away' }, h('i'))
  }
  return null
}

function whereLabel(v: View | undefined): string {
  if (!v) return ''
  if (v.t === 's') {
    const s = sess(v.sid)
    if (!s) return ''
    const r = rootById(s.root)?.root
    const branch = r?.git?.branch ? ` · ${r.git.branch}` : ''
    return `${r?.name ?? basename(s.cwd)}${branch}`
  }
  const r = rootById(v.root)?.root
  return `${r?.name ?? ''}${r?.git?.worktree && r.git.branch ? ' · ' + r.git.branch : ''}`
}

// ------------------------------------------------------------ rendering

export function renderCanvas(): void {
  const root = document.getElementById('canvas')!
  const c = cv()
  const visible = new Set<string>()
  let content: HTMLElement
  if (!c) content = welcome()
  else {
    const zg = c.zoom ? findGroup(c, c.zoom) : undefined
    if (c.zoom && !zg) c.zoom = null
    content = zg ? renderGroup(c, zg, visible, true) : renderNode(c, c.tree, visible)
  }
  root.replaceChildren(content)
  for (const [k, inst] of mounted) if (!visible.has(k)) { inst.unmount(); mounted.delete(k) }
}

function renderNode(c: Canvas, n: Node, visible: Set<string>): HTMLElement {
  if (n.t === 'g') return renderGroup(c, n, visible, false)
  const el = h('div', { class: 'split ' + (n.dir === 'row' ? 'sx' : 'sy') })
  const kids: HTMLElement[] = []
  n.kids.forEach((k, i) => {
    if (i) el.append(divider(c, n, i, kids))
    const ke = renderNode(c, k, visible)
    ke.style.flex = `${n.sizes[i]} 1 0px`
    kids.push(ke)
    el.append(ke)
  })
  return el
}

function renderGroup(c: Canvas, g: Group, visible: Set<string>, zoomed: boolean): HTMLElement {
  const focused = g.id === c.focus
  const body = h('div', { class: 'gbody' })
  const v = activeView(g)
  const el = h('div', { class: 'group' + (focused ? ' focused' : '') + (zoomed ? ' zoomed' : ''), 'data-g': g.id },
    h('div', { class: 'ghead' }, tabStrip(c, g), groupMeta(c, g, v)), body)
  el.addEventListener('pointerdown', () => setFocus(g.id), true)
  if (!v) {
    body.append(emptyGroup(c, g))
    return el
  }
  const key = vkey(v)
  visible.add(key)
  if (v.t === 's') {
    if (!sess(v.sid)) {
      body.append(h('div', { class: 'empty' }, h('div', { class: 'card' }, h('h2', null, 'This session was removed'),
        h('p', null, 'Its view stayed on this canvas.'), h('button', { class: 'btn', onclick: () => hideView(key, c) }, 'Remove Placeholder'))))
      return el
    }
    const t = termFor(v.sid)
    t.mount(body)
    mounted.set(key, t)
    ensureHistory(v.sid)
    renderEnd(v.sid)
  } else {
    const d = docFor(v)
    d.mount(body)
    mounted.set(key, d)
  }
  return el
}

function tabStrip(c: Canvas, g: Group): HTMLElement {
  const strip = h('div', { class: 'tabs', role: 'tablist' })
  g.tabs.forEach((v, i) => {
    const key = vkey(v)
    const { label, glyph, title } = viewLabel(v)
    const pre = v.t !== 's' && v.pre
    const tab = h('div', { class: 'tab' + (i === g.active ? ' on' : ''), role: 'tab', 'aria-selected': String(i === g.active), title, 'data-k': key },
      h('span', { class: 'glyph' }, icon(glyph)),
      h('span', { class: 'lbl' + (pre ? ' pre' : '') }, label),
      v.t === 's' ? statusMark(v.sid) : null,
      h('button', { class: 'x', title: v.t === 's' ? 'Hide (keeps running)' : 'Close', 'aria-label': 'Close tab', onclick: (e: MouseEvent) => { e.stopPropagation(); closeTab(c, key) } }, icon('close')))
    tab.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.x')) return
      dragFrom(e, () => ({ view: v, label, icon: glyph }), () => {
        g.active = i
        c.focus = g.id
        if (v.t === 's') rt(v.sid).unseen = false
        save()
        invalidate('canvas', 'toolbar', 'explorer', 'sidebar')
      })
    })
    tab.addEventListener('dblclick', e => { if (!(e.target as HTMLElement).closest('.x')) toggleZoom(g.id) })
    tab.addEventListener('auxclick', e => { if (e.button === 1) closeTab(c, key) })
    tab.addEventListener('contextmenu', e => { e.preventDefault(); void popup(tabMenu(c, g, v), e.clientX, e.clientY) })
    strip.append(tab)
  })
  const fill = h('div', { class: 'tabfill', 'data-drag': isTopEdge(c, g) ? '1' : null })
  fill.addEventListener('dblclick', () => toggleZoom(g.id))
  return h('div', { class: 'grow', style: { display: 'flex', minWidth: '0' } }, strip, fill)
}

function isTopEdge(c: Canvas, g: Group): boolean {
  const walk = (n: Node): boolean => n.t === 'g' ? n === g : n.dir === 'row' ? n.kids.some(walk) : walk(n.kids[0])
  return walk(c.tree)
}

function groupMeta(c: Canvas, g: Group, v: View | undefined): HTMLElement {
  const rid = v ? (v.t === 's' ? sess(v.sid)?.root : v.root) : undefined
  const home = c.project ? rootById(rid)?.project.id === c.project && rootById(rid)?.project.roots[0]?.id === rid : false
  const where = home ? '' : whereLabel(v)
  const acts = h('div', { class: 'acts' })
  if (v && v.t !== 's') {
    acts.append(ibtn('open', 'Open in Editor', () => rpc('open.file', { path: absPath(v.root, v.path), app: ws.settings.editor })))
  }
  acts.append(
    ibtn('split', 'Split', e => menuAt(e.currentTarget as Element, [
      { label: 'New Claude to the Right', run: () => newSession('claude', { place: 'right', gid: g.id }) },
      { label: 'New Shell to the Right', run: () => newSession('shell', { place: 'right', gid: g.id }) },
      { sep: true },
      { label: 'New Claude Below', run: () => newSession('claude', { place: 'bottom', gid: g.id }) },
      { label: 'New Shell Below', run: () => newSession('shell', { place: 'bottom', gid: g.id }) },
    ])),
    ibtn('more', 'More', e => { if (v) menuAt(e.currentTarget as Element, tabMenu(c, g, v)) }),
  )
  return h('div', { class: 'gmeta' }, where ? h('span', { class: 'where', title: where }, midTrunc(where, 48)) : null, acts)
}

function emptyGroup(c: Canvas, g: Group): HTMLElement {
  const recent = ws.hiddenRecent.map(id => ws.sessions[id]).filter(s => s && !s.archived && !locate(c, 's:' + s.id)).slice(0, 5)
  const act = (glyph: string, label: string, kb: string, run: () => void) =>
    h('button', { class: 'act', onclick: run }, h('span', { class: 'glyph' }, icon(glyph)), label, kb ? h('kbd', null, kb) : null)
  return h('div', { class: 'empty' }, h('div', { class: 'card' },
    h('h2', null, 'Nothing here yet'),
    h('p', null, 'Start a session or drag one in from the sidebar. Closing a view never stops what runs in it.'),
    act('agent', 'New Claude', keyLabel('newClaude'), () => newSession('claude', { gid: g.id })),
    act('shell', 'New Shell', keyLabel('newShell'), () => newSession('shell', { gid: g.id })),
    act('process', 'Add Process…', '', () => newSession('process', { gid: g.id })),
    recent.length ? h('div', { class: 'sub' }, 'Recently hidden') : null,
    recent.map(s => act(kindIcon(s.kind), s.name, '', () => openView({ t: 's', sid: s.id }, 'here', { gid: g.id }))),
  ))
}

function welcome(): HTMLElement {
  return h('div', { class: 'empty' }, h('div', { class: 'card' },
    h('h2', null, 'Welcome to Still'),
    h('p', null, 'A quiet home for Claude, shells and long-running processes. Everything keeps running when you close a view or quit the app.'),
    h('button', { class: 'act', onclick: () => openFolder() }, h('span', { class: 'glyph' }, icon('folder')), 'Open Folder…'),
  ))
}

// ------------------------------------------------------------ focus, zoom, closing

export function setFocus(gid: string): void {
  const c = cv()
  if (!c || c.focus === gid) return
  c.focus = gid
  document.querySelectorAll('.group').forEach(el => el.classList.toggle('focused', (el as HTMLElement).dataset.g === gid))
  const v = activeView(findGroup(c, gid))
  if (v) {
    if (v.t === 's') { c.lastRoot = sess(v.sid)?.root ?? c.lastRoot; if (rt(v.sid).unseen) { rt(v.sid).unseen = false; invalidate('sidebar') } }
    else c.lastRoot = v.root
  }
  save()
  invalidate('toolbar', 'explorer', 'headers', 'sidebar')
}

export function toggleZoom(gid?: string): void {
  const c = cv()
  if (!c) return
  checkpoint(c)
  c.zoom = c.zoom ? null : gid ?? c.focus
  if (c.zoom) c.focus = c.zoom
  save()
  invalidate('canvas')
  requestAnimationFrame(() => requestAnimationFrame(focusActive))
}

export function closeTab(c: Canvas, key: string): void {
  if (key.startsWith('f:') || key.startsWith('d:')) dropDoc(key)
  hideView(key, c)
}

function tabMenu(c: Canvas, g: Group, v: View): MenuItem[] {
  const key = vkey(v)
  const items: MenuItem[] = []
  if (v.t === 's') {
    const s = sess(v.sid)
    if (s) {
      const live = isLive(s.id)
      if (rt(s.id).attn && !rt(s.id).attn!.acked) items.push({ label: 'Acknowledge', run: () => acknowledge(s.id) }, { sep: true })
      if (live) items.push({ label: s.kind === 'claude' ? 'Stop Claude' : 'Stop', run: () => stop(s.id) })
      else if (s.kind === 'claude') items.push({ label: 'Resume Conversation', run: () => resume(s.id) })
      items.push({ label: 'Restart…', run: () => restart(s.id) })
      items.push({ sep: true })
    }
    items.push({ label: 'Hide', key: keyLabel('hidePane'), run: () => closeTab(c, key) })
  } else {
    if (v.pre) items.push({ label: 'Keep Open', run: () => { v.pre = false; save(); invalidate('canvas') } })
    items.push(
      { label: 'Copy Path', run: () => copyPath(v.root, v.path) },
      { label: 'Copy Relative Path', run: () => copyPath(v.root, v.path, true) },
      { label: 'Reveal in Finder', run: () => rpc('reveal', { path: absPath(v.root, v.path) }) },
      { label: 'Open in Editor', run: () => rpc('open.file', { path: absPath(v.root, v.path), app: ws.settings.editor }) },
      { sep: true },
      { label: 'Close', run: () => closeTab(c, key) },
    )
  }
  items.push(
    { label: c.zoom ? 'Restore Layout' : 'Zoom Pane', run: () => toggleZoom(g.id) },
    { label: 'Close Other Tabs', disabled: g.tabs.length < 2, run: () => { for (const t of [...g.tabs]) if (vkey(t) !== key) closeTab(c, vkey(t)) } },
  )
  return items
}

// ------------------------------------------------------------ dividers

function divider(c: Canvas, n: Split, i: number, kids: HTMLElement[]): HTMLElement {
  const d = h('div', { class: 'divider', role: 'separator', 'aria-orientation': n.dir === 'row' ? 'vertical' : 'horizontal' })
  d.addEventListener('dblclick', () => {
    checkpoint(c)
    n.sizes = n.sizes.map(() => 1 / n.sizes.length)
    save()
    invalidate('canvas')
  })
  d.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    e.preventDefault()
    d.setPointerCapture(e.pointerId)
    d.classList.add('on')
    const parent = d.parentElement!
    const horiz = n.dir === 'row'
    const total = horiz ? parent.clientWidth : parent.clientHeight
    const start = horiz ? e.clientX : e.clientY
    const a0 = n.sizes[i - 1], b0 = n.sizes[i]
    const min = 140 / total
    document.body.classList.add(horiz ? 'resizing-x' : 'resizing-y')
    let a = a0, b = b0
    const move = (ev: PointerEvent) => {
      const delta = ((horiz ? ev.clientX : ev.clientY) - start) / total
      a = Math.max(min, Math.min(a0 + b0 - min, a0 + delta))
      b = a0 + b0 - a
      kids[i - 1].style.flex = `${a} 1 0px`
      kids[i].style.flex = `${b} 1 0px`
    }
    const up = () => {
      d.removeEventListener('pointermove', move)
      d.removeEventListener('pointerup', up)
      d.removeEventListener('pointercancel', up)
      d.classList.remove('on')
      document.body.classList.remove('resizing-x', 'resizing-y')
      if (a !== a0) {
        checkpoint(c)
        n.sizes[i - 1] = a
        n.sizes[i] = b
        save()
      }
      for (const t of terms.values()) if (t.mounted) t.scheduleFit(0)
    }
    d.addEventListener('pointermove', move)
    d.addEventListener('pointerup', up)
    d.addEventListener('pointercancel', up)
  })
  return d
}

// ------------------------------------------------------------ drag and drop

type Target = { gid: string; side?: Side; index?: number; tight?: boolean } | null

const MIN_W = 360, MIN_H = 190

/** Starts a drag after a small movement; a press without movement is a click. */
export function dragFrom(e: PointerEvent, get: () => Drag, click?: () => void): void {
  const x0 = e.clientX, y0 = e.clientY
  let dragging = false
  let ghost: HTMLElement | null = null
  let target: Target = null
  const drop = el('drop')
  const caret = el('caret')
  const end = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('keydown', key, true)
    ghost?.remove()
    drop.style.display = 'none'
    caret.style.display = 'none'
    document.body.classList.remove('dragging')
    document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'))
  }
  const move = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
      dragging = true
      const d = get()
      ghost = h('div', { id: 'ghost' }, icon(d.icon), d.label)
      document.body.append(ghost)
      document.body.classList.add('dragging')
    }
    ghost!.style.left = ev.clientX + 12 + 'px'
    ghost!.style.top = ev.clientY + 10 + 'px'
    target = hit(ev.clientX, ev.clientY, drop, caret)
  }
  const up = (ev: PointerEvent) => {
    end()
    if (!dragging) { click?.(); return }
    ev.preventDefault()
    if (target) applyDrop(get().view, target)
  }
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); dragging = false; target = null; end() }
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('keydown', key, true)
}

function el(id: string): HTMLElement {
  let e = document.getElementById(id)
  if (!e) { e = h('div', { id }); if (id === 'drop') e.append(h('span', { class: 'lbl' })); document.body.append(e) }
  return e
}

function hit(x: number, y: number, drop: HTMLElement, caret: HTMLElement): Target {
  const at = document.elementFromPoint(x, y) as HTMLElement | null
  const group = at?.closest('.group') as HTMLElement | null
  drop.style.display = 'none'
  caret.style.display = 'none'
  if (!group) return null
  const gid = group.dataset.g!
  const head = at?.closest('.ghead') as HTMLElement | null
  if (head) {
    const tabs = [...head.querySelectorAll<HTMLElement>('.tab')]
    let index = tabs.length
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].getBoundingClientRect()
      if (x < r.left + r.width / 2) { index = i; break }
    }
    const hr = head.getBoundingClientRect()
    const cx = index < tabs.length ? tabs[index].getBoundingClientRect().left : tabs.length ? tabs[tabs.length - 1].getBoundingClientRect().right : hr.left + 8
    Object.assign(caret.style, { display: 'block', left: cx - 1 + 'px', top: hr.top + 7 + 'px', height: hr.height - 14 + 'px' })
    return { gid, index }
  }
  const body = group.querySelector('.gbody') as HTMLElement
  const r = body.getBoundingClientRect()
  const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height
  let side: Side | undefined
  if (!(fx > 0.25 && fx < 0.75 && fy > 0.25 && fy < 0.75)) {
    const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy }
    side = (Object.keys(d) as Side[]).reduce((a, b) => (d[a] <= d[b] ? a : b))
  }
  let tight = false
  if (side && ((side === 'left' || side === 'right') ? r.width / 2 < MIN_W : r.height / 2 < MIN_H)) { side = undefined; tight = true }
  const rect = { left: r.left, top: r.top, width: r.width, height: r.height }
  if (side === 'left') rect.width /= 2
  if (side === 'right') { rect.left += r.width / 2; rect.width /= 2 }
  if (side === 'top') rect.height /= 2
  if (side === 'bottom') { rect.top += r.height / 2; rect.height /= 2 }
  const inset = 6
  Object.assign(drop.style, {
    display: 'block', left: rect.left + inset + 'px', top: rect.top + inset + 'px',
    width: rect.width - inset * 2 + 'px', height: rect.height - inset * 2 + 'px',
  })
  const lbl = drop.querySelector('.lbl') as HTMLElement
  const sz = side ? (side === 'left' || side === 'right' ? `${Math.round(rect.width)} px wide` : `${Math.round(rect.height)} px tall`) : ''
  lbl.textContent = tight ? 'Add as tab · not enough room to split' : side ? `Split ${side === 'top' ? 'above' : side === 'bottom' ? 'below' : side} · ${sz}` : 'Add as tab'
  return { gid, side, tight }
}

function applyDrop(v: View, t: NonNullable<Target>): void {
  const c = cv()
  if (!c) return
  if (v.t === 's' && !sess(v.sid)) return
  if (v.t !== 's' && v.pre) v.pre = false
  if (t.side) openView(v, 'here', { gid: t.gid, side: t.side })
  else openView(v, 'here', { gid: t.gid, index: t.index })
}

// ------------------------------------------------------------ keyboard placement

export function moveActive(side: Side): void {
  const c = cv()
  if (!c) return
  const g = focusedGroup(c)
  const v = activeView(g)
  if (!v) return
  const rects = groupRects()
  const other = neighbor(c, g.id, side, rects)
  checkpoint(c)
  if (other) insert(c, other, v)
  else if (g.tabs.length > 1) splitWith(c, g.id, side, v)
  else return
  normalize(c)
  save()
  invalidate('canvas', 'toolbar')
  requestAnimationFrame(() => requestAnimationFrame(focusActive))
}

export function focusDir(side: Side): void {
  const c = cv()
  if (!c) return
  const other = neighbor(c, c.focus, side, groupRects())
  if (other) { setFocus(other); focusActive() }
}

export function cycleTab(d: number): void {
  const c = cv()
  if (!c) return
  const g = focusedGroup(c)
  if (g.tabs.length < 2) return
  g.active = (g.active + d + g.tabs.length) % g.tabs.length
  save()
  invalidate('canvas', 'toolbar', 'explorer')
  requestAnimationFrame(() => requestAnimationFrame(focusActive))
}

function groupRects(): Map<string, DOMRect> {
  const m = new Map<string, DOMRect>()
  document.querySelectorAll<HTMLElement>('.group').forEach(g => m.set(g.dataset.g!, g.getBoundingClientRect()))
  return m
}

// ------------------------------------------------------------ header refresh without relayout

function refreshHeaders(): void {
  const c = cv()
  if (!c) return
  for (const gEl of document.querySelectorAll<HTMLElement>('.group')) {
    const g = findGroup(c, gEl.dataset.g!)
    if (!g) continue
    const head = gEl.querySelector('.ghead')
    if (head) head.replaceWith(h('div', { class: 'ghead' }, tabStrip(c, g), groupMeta(c, g, activeView(g))))
  }
  for (const g of groups(c.tree)) { const v = activeView(g); if (v?.t === 's') renderEnd(v.sid) }
}

on('canvas', renderCanvas)
on('headers', refreshHeaders)
