// The tiled canvas: split tree, tab groups, dividers, drag and drop.

import {
  acknowledge, cancelRemove, ensureHistory, focusActive, hideView, newSession, openFolder, openView, REMOVE_MS, removingSince, renderEnd, resume,
  effortName, effortNow, modelNow, muteItem, sessionLaunch, sessionTheme, spin, stop, stopAndRemove, unwake, wake, windowSessions,
} from './actions'
import { accountHost, mayAdd } from './account'
import { hereName } from './connect'
import { readerFaces } from './explorer'
import { lookers, whose } from './faces'
import { slim } from './fit'
import { activeView, checkpoint, findGroup, focusedGroup, groups, insert, locate, neighbor, normalize, splitWith, vkey } from './layout'
import { keyLabel } from './keymap'
import {
  isWorkspace,
  type Canvas, type Group, type Kind, type Node, type Session, type Side, type Split, type View,
  afterRender, basename, canRun, cv, invalidate, isAgent, isLive, isWorking, on, proj, rootById, rt, save, sess, tildify, ws, local,
} from './store'
import { showSession } from './reader'
import { terms } from './term'
import { type MenuItem, h, ibtn, icon, kindIcon, menuAt, midTrunc, popup, setKids, xbtn } from './ui'
import { absPath, copyPath, docFor, dropDoc, mayClose } from './views'
import { sessionMenu } from './sidebar'
import { boot, rpc } from './bridge'
import { tr } from './words'

const mounted = new Map<string, { unmount(): void }>()

export interface Drag { view: View; label: string; icon: string }

// ------------------------------------------------------------ labels

export function viewLabel(v: View): { label: string; glyph: string; title: string } {
  if (v.t === 's') {
    const s = sess(v.sid)
    return { label: s?.name ?? tr('Missing session'), glyph: s ? kindIcon(s.kind) : 'warn', title: s ? `${s.name} · ${tildify(s.cwd)}` : tr('This session was removed') }
  }
  const r = rootById(v.root)?.root
  const rel = v.path
  const title = `${rel}${r ? ' · ' + r.name : ''}`
  if (v.t === 'f' && v.auto) return { label: (v.auto.includes('/') ? '' : rootById(v.root)?.project.name) || (v.name ?? ''), glyph: v.auto.startsWith('connector:') ? 'plug' : 'clock', title: v.auto.startsWith('connector:') ? tr('Connector') : tr('Automation') }
  if (v.t === 'f' && v.name) return { label: v.name, glyph: v.chat ? kindIcon(typeof v.chat === 'string' ? v.chat : (v.of && sess(v.of)?.kind) || 'claude') : 'shell', title: typeof v.chat === 'string' ? v.name : '/' + rel }
  if (v.t === 'f') return { label: basename(rel), glyph: 'file', title }
  return { label: basename(rel), glyph: 'diff', title: `${title} · ${/^[0-9a-f]{12,}$/.test(v.kind) ? v.kind.slice(0, 7) : v.kind}` }
}

function statusMark(sid: string): HTMLElement | null {
  const r = rt(sid)
  const s = sess(sid)
  if (!s) return null
  if (r.attn && !r.attn.acked && !(s.muted && r.attn.kind !== 'failed')) {
    const cls = r.attn.kind === 'failed' ? 'failed' : 'input'
    return h('span', { class: 'st ' + cls, title: r.attn.msg }, h('i'))
  }
  if (r.state === 'starting') return h('span', { class: 'st starting', title: tr('Starting') }, h('i'))
  if (!isLive(sid)) return null
  if (isAgent(s.kind)) {
    if (r.agent === 'working') return null // the spark turns instead
    if (r.unseen) return h('span', { class: 'st unseen', title: tr('Finished while you were away') }, h('i'))
  }
  return null
}

/** The session asks for an approval or an answer that hasn't been given or seen to yet. */
function needsYou(sid: string): boolean {
  const a = rt(sid).attn
  return !!a && !a.acked && a.kind !== 'failed' && !sess(sid)?.muted
}

/** The agent finished its work and the window hasn't been selected since. */
function doneUnseen(sid: string): boolean {
  return !!rt(sid).unseen && isLive(sid) && rt(sid).agent !== 'working'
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
  if (moving) { missed = true; return } // a window or a divider is being dragged: it redraws when it lands
  missed = false
  const root = document.getElementById('canvas')!
  const c = cv()
  const visible = new Set<string>()
  // A terminal or an editor that moves into the new tree loses the keyboard on the way: it gets it back.
  const had = document.activeElement
  const held = had instanceof HTMLElement && root.contains(had) ? had : undefined
  const readers = [...root.querySelectorAll('.reader')] // before the new tree takes them
  folded = !!c && !c.grid && folds(c, root)
  if (stays(c, root)) return
  let content: HTMLElement
  boardSize?.disconnect() // the board it watched goes with this redraw
  boardSize = undefined
  // Every redraw makes a new board: the same workspace's stays scrolled to where it was.
  const was = root.querySelector<HTMLElement>('.board'), top = was && was.dataset.c === c?.id ? was.scrollTop : 0
  if (!c) content = startScreen()
  else if (c.grid && c.project && !(slim() && !windowSessions(c.project).length && !c.gridViews?.length)) content = renderWindows(c, visible, root)
  else content = renderNode(c, folded ? focusedGroup(c) : c.tree, visible)
  root.replaceChildren(content)
  drawn = c && !c.grid ? { c, content, nodes: nodesOf(c.tree), panes: panes(c) } : undefined
  // What is taken out and put in again plays its entrance anew: a conversation that stays has had it.
  for (const r of readers) if (r.isConnected) for (const a of r.getAnimations({ subtree: true })) if (Number(a.effect?.getComputedTiming().endTime) < Infinity) a.finish()
  if (top) content.querySelector('.board')?.scrollTo({ top }) // none, when it has just left the tiles view
  for (const [k, inst] of mounted) if (!visible.has(k)) { inst.unmount(); mounted.delete(k) }
  if (held?.isConnected && document.activeElement !== held) held.focus({ preventScroll: true })
  afterRender(showTabs)
}

/** The panes as they were last put into the page, and what each shows. */
let drawn: { c: Canvas; content: HTMLElement; nodes: Node[]; panes: string } | undefined
const nodesOf = (n: Node): Node[] => n.t === 'g' ? [n] : [n, ...n.kids.flatMap(nodesOf)]
const shownGroups = (c: Canvas): Group[] => folded ? [focusedGroup(c)] : groups(c.tree)
const panes = (c: Canvas): string => JSON.stringify([folded, shownGroups(c).map(g => { const v = activeView(g); return [g.id, v && vkey(v)] }), nodesOf(c.tree).map(n => n.t === 'g' ? 0 : n.dir)])

/** Most redraws change no pane: a computer came on or went off, a session was renamed. Then each stays where it is, and
 *  only what it says is looked at again: taken out and put in again, it would lose what is under the pointer. */
function stays(c: Canvas | undefined, root: HTMLElement): boolean {
  if (!c || c.grid || drawn?.c !== c || root.firstElementChild !== drawn.content || root.childElementCount > 1) return false
  const nodes = nodesOf(c.tree), els = new Map([...root.querySelectorAll<HTMLElement>('.group')].map(e => [e.dataset.g!, e]))
  if (nodes.length !== drawn.nodes.length || nodes.some((n, i) => n !== drawn!.nodes[i]) || panes(c) !== drawn.panes) return false
  const shown = shownGroups(c).map(g => ({ g, el: els.get(g.id), v: activeView(g) }))
  // An empty pane, or one whose session was removed, is drawn anew.
  if (!shown.every(({ el, v }) => el && v && mounted.has(vkey(v)) && (v.t !== 's' || sess(v.sid)))) return false
  for (const { g, el, v } of shown) {
    const body = el!.querySelector<HTMLElement>(':scope > .gbody')!
    el!.classList.toggle('focused', g.id === c.focus)
    if (v!.t === 's') { mounted.set(vkey(v!), showSession(v!.sid, body)); ensureHistory(v!.sid) }
    else docFor(v!).mount(body)
  }
  refreshHeaders()
  // The sizes of a split, which a command may have evened out.
  const size = (n: Node, el: Element): void => {
    if (n.t === 'g') return
    ;[...el.children].filter(k => k.matches('.group, .split')).forEach((k, i) => { (k as HTMLElement).style.flex = `${n.sizes[i]} 1 0px`; size(n.kids[i], k) })
  }
  if (!folded) size(c.tree, drawn.content)
  afterRender(showTabs)
  return true
}

// ------------------------------------------------------------ panes in a narrow canvas

// Panes side by side need room. With less than this for each, the pane in front has the whole canvas and its strip
// has the tabs of them all, each of which brings its own pane forward. The split stays as it is, for a wider window.
const PANE_W = 280, PANE_H = 160
let folded = false
const need = (n: Node): [number, number] => n.t === 'g' ? [PANE_W, PANE_H]
  : n.kids.map(need).reduce(([w, t], [kw, kt]) => (n.dir === 'row' ? [w + kw, Math.max(t, kt)] : [Math.max(w, kw), t + kt]), [0, 0])
function folds(c: Canvas, el: HTMLElement): boolean {
  if (c.tree.t === 'g' || !el.clientWidth) return false
  const [w, t] = need(c.tree)
  return w > el.clientWidth || t > el.clientHeight
}
/** Draws the canvas again when its panes begin to fit, or no longer do. */
export function watchCanvas(): void {
  const el = document.getElementById('canvas')!
  new ResizeObserver(() => { const c = cv(); if (c && !c.grid && folds(c, el) !== folded) invalidate('canvas') }).observe(el)
}
/** Every tab the strip of a pane shows. */
const stripOf = (c: Canvas, g: Group): { g: Group; v: View; i: number }[] => (folded ? groups(c.tree) : [g]).flatMap(own => own.tabs.map((v, i) => ({ g: own, v, i })))

/** A strip with more tabs than fit is drawn from its start: the tab in front is brought back into sight. Once
 *  everything is drawn, so that measuring it lays the page out no more than the frame would have. */
function showTabs(): void {
  for (const on of document.querySelectorAll<HTMLElement>('#canvas .tab.on')) {
    const strip = on.parentElement!
    if (strip.scrollWidth <= strip.clientWidth) continue
    const left = on.offsetLeft - strip.offsetLeft
    if (left < strip.scrollLeft || left + on.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left - 24
  }
}

// ------------------------------------------------------------ tiles view

// The project's sessions as windows on a dotted board. A size picks a window width; the columns
// share the board's width, windows keep a landscape shape, and the board scrolls past what fits.
// Dragging a window's edge or corner starts the custom layout: the board becomes a fine grid of COLS columns
// and ROWS rows to its height, and each window has a place and a span on it: its edges resize it, and its
// title bar moves it anywhere. Places and spans are shares of the board, so they follow its size.
// The room around each window. With Gaps set to Glued in Settings (`glued`) there is none, and windows meet on the dots.
let GAP = 14, TOP = 14
const NARROWEST = 200
const WIDTH = { s: 470, m: 680, l: 860 } as const
const ASPECT = { s: 1.7, m: 1.5, l: 1.6 } as const
// How fine the grid is comes from Settings (`snap`): 60 by 40, 48 by 32 or 36 by 24.
let COLS = 48, ROWS = 32
const WIN_MIN_W = 260, WIN_MIN_H = 150
function readSnap(): void {
  COLS = ws.settings.snap === 'fine' ? 60 : ws.settings.snap === 'coarse' ? 36 : 48
  ROWS = COLS / 1.5
  GAP = TOP = ws.settings.glued ? 0 : 14
}
/** What a window is resized by, named as on a compass. The corners come last and so lie over the edges' ends. */
const EDGES = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const
const SIZE_NAMES = { s: 'Small tiles', m: 'Medium tiles', l: 'Large tiles' } as const
type Size = keyof typeof WIDTH
let boardSize: ResizeObserver | undefined
// A drag is on, and whether a redraw was asked for meanwhile.
let moving = false, missed = false

/** `quiet` leaves the toolbar as it is: its slider is being dragged, and already shows the size. */
function setGridSize(c: Canvas, size: Size, quiet = false): void {
  c.gridSize = size === 'm' ? undefined : size
  c.gridCustom = undefined // choosing a size leaves the custom layout
  save()
  if (quiet) invalidate('canvas')
  else invalidate('canvas', 'toolbar')
  afterRender(() => document.querySelector('.win.focused')?.scrollIntoView({ block: 'nearest' }))
}
export function stepGridSize(c: Canvas, by: 1 | -1): void {
  const order: Size[] = ['s', 'm', 'l']
  const i = order.indexOf(c.gridSize ?? 'm') + by
  if (i >= 0 && i < order.length) setGridSize(c, order[i])
}

function renderWindows(c: Canvas, visible: Set<string>, root: HTMLElement): HTMLElement {
  readSnap()
  const rank = (id: string) => { const i = c.gridOrder?.indexOf(id) ?? -1; return i < 0 ? Infinity : i }
  type Win = { id: string; s?: Session; v?: Exclude<View, { t: 's' }> }
  const all: Win[] = [...windowSessions(c.project).map(s => ({ id: s.id, s })), ...(c.gridViews ?? []).map(v => ({ id: vkey(v), v }))]
  const sorted = all.map((w, i) => ({ w, i })).sort((a, b) => (rank(a.w.id) - rank(b.w.id)) || a.i - b.i).map(x => x.w)
  // A phone's width has no room for windows: the selected one is the canvas, and the sidebar leads to the others.
  const one = slim(), list = one ? [sorted.find(w => w.id === c.gridFocus) ?? sorted[0]].filter(Boolean) : sorted
  const size: Size = c.gridSize ?? 'm'
  const board = h('div', { class: one ? 'board one' : ws.settings.glued ? 'board glued' : 'board', 'data-c': c.id })
  list.forEach(({ id, s, v }, i) => {
    const key = s ? vkey({ t: 's', sid: s.id }) : id
    visible.add(key)
    const body = h('div', { class: s ? 'win-body' : 'win-body gbody' })
    const bar = h('div', { class: 'win-bar' })
    if (s) {
      fillBar(bar, s)
      bar.addEventListener('contextmenu', async e => { e.preventDefault(); void popup(await sessionMenu(s), e.clientX, e.clientY) })
    } else fillDocBar(bar, c, v!)
    const win = h('div', { class: 'win' + (c.gridFocus === id ? ' focused' : '') + (s && needsYou(id) ? ' needs' : s && doneUnseen(id) ? ' done' : ''), 'data-sid': id, style: { order: String(i) } }, bar, body,
      one ? null : EDGES.map(d => h('div', { class: 'win-size ' + d, onpointerdown: (e: PointerEvent) => sizeWindow(e, c, board, win, d) })))
    win.addEventListener('pointerdown', () => {
      if (s && rt(id).unseen) { rt(id).unseen = false; invalidate('headers', 'sidebar') } // looked at now
      if (c.gridFocus === id) { raise(c, board, id); return }
      c.gridFocus = id
      raise(c, board, id)
      save()
      board.querySelectorAll('.win.focused').forEach(w => w.classList.remove('focused'))
      win.classList.add('focused')
      invalidate('sidebar', 'explorer')
    }, true)
    if (!one) {
      bar.addEventListener('pointerdown', e => grabWindow(e, c, board, win))
      bar.addEventListener('dblclick', () => { c.grid = undefined; openView(s ? { t: 's', sid: id } : v!) })
    }
    board.append(win)
    if (!s) {
      const d = docFor(v!)
      d.mount(body)
      mounted.set(key, d)
      return
    }
    mounted.set(key, showSession(id, body))
    ensureHistory(id)
    renderEnd(id)
  })
  if (!list.length) return h('div', { class: 'board-wrap' }, startScreen())
  if (one) return h('div', { class: 'board-wrap' }, board)
  const n = Math.max(1, list.length)
  const lay = (w: number, hgt: number) => {
    // The dots in the background are the custom layout's grid: a window's corner snaps to one of them.
    board.style.setProperty('--cw', `${(w - GAP) / COLS}px`)
    board.style.setProperty('--rh', `${rowUnit(hgt)}px`)
    tile(board, n, w, hgt, size)
    if (c.gridCustom) custom(board, c, hgt)
  }
  lay(root.clientWidth, root.clientHeight)
  // The board keeps room for its scrollbar (scrollbar-gutter), so one coming and going can't retile it back and forth.
  boardSize = new ResizeObserver(() => lay(board.clientWidth, board.clientHeight))
  boardSize.observe(board)
  return h('div', { class: 'board-wrap' }, board)
}

/** The tiles view's controls, for the toolbar: the three sizes, or Reset Layout in a custom layout. */
export function boardControls(c: Canvas): HTMLElement {
  if (c.gridCustom) return h('button', { class: 'btn board-reset', title: tr('Back to tiles of one size'), onclick: () => setGridSize(c, c.gridSize ?? 'm') }, tr('Reset Layout'))
  // A slider with three stops, as in Finder: a small window on its left, a large one on its right.
  const order: Size[] = ['s', 'm', 'l']
  const range = h('input', { type: 'range', min: '0', max: '2', step: '1', 'aria-label': tr('Tile size') }) as HTMLInputElement
  const show = () => { range.title = `${tr(SIZE_NAMES[order[+range.value]])}  ${keyLabel('windowsSmaller')} ${keyLabel('windowsLarger')}` }
  range.value = String(order.indexOf(c.gridSize ?? 'm'))
  show()
  range.addEventListener('input', () => { show(); setGridSize(c, order[+range.value], true) })
  const end = (by: 1 | -1) => h('button', { class: 'bs-end ' + (by < 0 ? 'small' : 'large'), 'aria-label': by < 0 ? tr('Smaller tiles') : tr('Larger tiles'), onclick: () => stepGridSize(c, by) }, h('i'))
  return h('div', { class: 'board-size' }, end(-1), range, end(1))
}

/** Lays the project's windows out as asked: each with its share of the board, as [x, y, width, height] from 0 to 1. The
 *  others follow under them, three to a row. */
export function layOut(c: Canvas, at: Map<string, number[]>): void {
  readSnap()
  const by: Record<string, number[]> = {}, cell = (v: number, of: number) => Math.round(v * of)
  for (const [id, [x, y, w, t]] of at) {
    const l = cell(x, COLS), top = cell(y, ROWS)
    by[id] = [Math.max(1, cell(x + w, COLS) - l), Math.max(1, cell(y + t, ROWS) - top), l + 1, top + 1]
  }
  const def = [COLS / 3, ROWS / 2]
  const rest = [...windowSessions(c.project).map(s => s.id), ...(c.gridViews ?? []).map(vkey)].filter(id => !at.has(id))
  rest.forEach((id, i) => { by[id] = [...def, (i % 3) * def[0] + 1, ROWS + Math.floor(i / 3) * def[1] + 1] })
  c.gridCustom = { def, by, n: COLS }
}

/** In the tiles view the wheel scrolls the selected window alone, whatever it shows: over the others, the gaps and
 *  title bars, or with ⌥, the board. Where windows cover the board, each taking the wheel left no way to scroll it.
 *  A terminal under the pointer is found from where the pointer is rather than from the event's target. In panes
 *  this takes over only while the program reads the mouse (Claude full-screen): xterm turns small trackpad
 *  movements into very few steps there. */
const GESTURE = 150 // ms between two wheel events of one movement
let boardAt = -GESTURE // when the wheel last went to the board: the rest of that movement stays with it
function routeWheel(e: WheelEvent): void {
  if (e.ctrlKey) return // pinch zoom
  const over = document.elementFromPoint(e.clientX, e.clientY)
  // Something lies over the canvas there (Settings, the search, a popup): it scrolls, not the terminal under it.
  if (!over?.closest('#canvas')) return
  const board = document.querySelector<HTMLElement>('.board')
  const r = board?.getBoundingClientRect()
  const inBoard = !!r && e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom
  const toBoard = (x = e.deltaX, y = e.deltaY) => {
    e.preventDefault(); e.stopPropagation()
    boardAt = e.timeStamp
    board!.scrollBy({ left: x, top: y })
  }
  if (inBoard) {
    const body = over.closest('.win-body')
    // The selected window passing under the pointer doesn't stop the board halfway.
    const own = !!body?.closest('.win.focused') && e.timeStamp - boardAt > GESTURE
    if (e.altKey) return toBoard(e.deltaX, e.deltaY || e.deltaX)
    if (!body) { boardAt = e.timeStamp; return } // a gap or a title bar: the board, scrolled by the system
    if (!own) return toBoard()
  }
  const el = document.elementsFromPoint(e.clientX, e.clientY).find(x => x.classList.contains('term')) as HTMLElement | undefined
  const t = el?.dataset.sid ? terms.get(el.dataset.sid) : undefined
  if (!t) return // a conversation, a file, and everything that isn't a terminal: native scrolling
  if (inBoard) {
    if (t.wheel(e)) { e.preventDefault(); e.stopPropagation() } else toBoard()
  } else if (t.takesWheel()) {
    e.preventDefault(); e.stopPropagation()
    t.wheel(e)
  }
}
document.addEventListener('wheel', routeWheel, { capture: true, passive: false })

/** A session's one button, the same on its row in the Sessions list and on its window: Stop while it works (an agent at
 *  work, a process that runs), else the X that removes it, and while that counts down, the ring that calls it off. */
export function sessionButton(s: Session): HTMLElement | null {
  const since = removingSince(s.id)
  if (since !== undefined) return removeRing(s.id, since)
  if (isLive(s.id) && (s.kind === 'process' || isWorking(s.id))) return ibtn('stop', tr('Stop'), () => stop(s.id))
  return canRun(s) ? xbtn(tr('Remove'), () => void stopAndRemove(s.id)) : null
}

/** What a window's title bar shows, with its close button on the side that Settings says. */
function barKids(close: HTMLElement | null, kids: (HTMLElement | string | null | undefined | false)[], more: HTMLElement[] = []): HTMLElement[] {
  const left = ws.settings.closeSide === 'left'
  const acts = (cls: string, in_: (HTMLElement | null)[]) => {
    const has = in_.filter((x): x is HTMLElement => !!x)
    if (!has.length) return null
    const el = h('span', { class: cls }, ...has)
    // The buttons aren't part of the bar's drag and double-click.
    el.addEventListener('pointerdown', e => e.stopPropagation())
    el.addEventListener('dblclick', e => e.stopPropagation())
    return el
  }
  return [left ? acts('win-acts left', [close]) : null, ...kids, acts('win-acts', left ? more : [...more, close])].filter((x): x is HTMLElement => !!x)
}

/** A window's title bar: the spark (turning while Claude works), the name, its status, and its button. */
function fillBar(bar: HTMLElement, s: Session): void {
  const sp = spin(s.id)
  bar.className = 'win-bar' + (sp.cls ? ' ' + sp.cls : '')
  if (sp.until) bar.dataset.until = String(sp.until)
  else delete bar.dataset.until
  if (!slim()) bar.title = tr('Drag to move · double-click to open in the panes')
  bar.parentElement?.classList.toggle('removing', removingSince(s.id) !== undefined)
  bar.parentElement?.classList.toggle('needs', needsYou(s.id)) // the window glows while it waits for you,
  bar.parentElement?.classList.toggle('done', !needsYou(s.id) && doneUnseen(s.id)) // and after it finished, until you look
  const model = isAgent(s.kind) ? modelNow(s) : '', effort = isAgent(s.kind) ? effortNow(s) : ''
  setKids(bar, barKids(sessionButton(s), [h('span', { class: 'glyph' }, icon(kindIcon(s.kind))), h('span', { class: 'name', title: whose(s) || null }, s.name),
    ...lookers(s.id),
    model && h('span', { class: 'win-model', title: tr('Model') }, model), effort && h('span', { class: 'win-effort', title: tr('Effort') }, effortName(effort)),
    statusMark(s.id)]))
}

/** Whoever else is reading this file, or looking at these changes. */
const docReaders = (v: Exclude<View, { t: 's' }>): HTMLElement[] => readerFaces(rootById(v.root)?.project, v.path, v.t === 'd')

/** What a file's tab and its window offer: Edit, for a file that can be edited in place, and Open in Editor. */
function docButtons(v: Exclude<View, { t: 's' }>): HTMLElement[] {
  const out: HTMLElement[] = []
  if (v.t === 'f' && !v.chat && !v.auto && v.root !== '/') out.push(ibtn('pencil', `${tr('Edit')}  ${keyLabel('editFile')}`, () => docFor(v).edit?.()))
  if ((local(v.root) && !(v.t === 'f' && v.auto)) || (!boot.web && v.root === '/')) out.push(ibtn('open', `${tr('Open in Editor')}  ${keyLabel('openInEditor')}`, () => rpc('open.file', { path: absPath(v.root, v.path), app: ws.settings.editor })))
  return out
}

/** The title bar of a file's or a diff's window: its name, where it is, and Close. */
function fillDocBar(bar: HTMLElement, c: Canvas, v: Exclude<View, { t: 's' }>): void {
  const l = viewLabel(v), key = vkey(v)
  if (!slim()) bar.title = tr('Drag to move · double-click to open in the panes')
  const close = xbtn(tr('Close'), async () => {
    if (!await mayClose(key)) return
    c.gridViews = c.gridViews?.filter(x => vkey(x) !== key)
    if (c.gridCustom) delete c.gridCustom.by[key]
    if (c.gridFocus === key) c.gridFocus = undefined
    if (!locate(c, key)) dropDoc(key)
    save()
    invalidate('canvas', 'sidebar', 'explorer')
  })
  setKids(bar, barKids(close, [h('span', { class: 'glyph' }, icon(l.glyph)), h('span', { class: 'name' + (v.pre ? ' pre' : ''), title: l.title }, l.label), ...docReaders(v)], docButtons(v)))
}
/** Whether a window with this id is still on the board: a session, or a file opened there. */
const onBoard = (c: Canvas, id: string) => !!sess(id) || !!c.gridViews?.some(v => vkey(v) === id)

/** The countdown before a session is removed: a ring that fills, picking up where it was after a
 *  redraw. Clicking it cancels. */
function removeRing(sid: string, since: number): HTMLElement {
  const ring = h('button', { class: 'ibtn ring', title: tr('Cancel'), 'aria-label': tr('Cancel removing'), onclick: (e: Event) => { e.stopPropagation(); cancelRemove(sid) } })
  ring.innerHTML = '<svg viewBox="0 0 16 16" class="i"><circle class="track" cx="8" cy="8" r="6.5"/>'
    + `<circle class="bar" cx="8" cy="8" r="6.5" transform="rotate(-90 8 8)" style="animation-duration:${REMOVE_MS}ms;animation-delay:-${Date.now() - since}ms"/>`
    + '<path d="M6.1 6.1l3.8 3.8M9.9 6.1l-3.8 3.8"/></svg>'
  return ring
}

/** Large has a column fewer than Medium. Small keeps Medium's width or a little less, never under
 *  WIDTH.s, and is shorter. Windows are no taller than three quarters of the board. */
function tile(board: HTMLElement, n: number, w: number, hgt: number, size: Size): void {
  const innerW = w - 2 * GAP, innerH = hgt - GAP - TOP
  const medium = Math.max(1, Math.round((innerW + GAP) / (WIDTH.m + GAP)))
  let fit = size === 'l' ? Math.max(1, medium - 1)
    : size === 'm' ? medium
    : Math.max(medium, Math.floor((innerW + GAP) / (WIDTH.s + GAP)))
  fit = Math.max(1, Math.min(fit, Math.floor((innerW + GAP) / (NARROWEST + GAP))))
  // A window's edges lie on the dots in this layout too, so the custom one takes over with each where it is.
  const colW = GAP ? (w - GAP) / fit - GAP : Math.floor(COLS / fit) * (w / COLS), rh = rowUnit(hgt)
  const tall = Math.max(140, Math.min(Math.round(innerH * 0.75), Math.round(colW / ASPECT[size])))
  const rowH = Math.max(1, Math.round((tall + GAP) / rh)) * rh - GAP
  const cols = Math.min(n, fit)
  const key = `${cols}:${colW}:${rowH}`
  if (board.dataset.tile === key || board.classList.contains('custom')) { board.dataset.tile = key; return }
  board.dataset.tile = key
  board.style.gridTemplateColumns = `repeat(${cols}, ${colW}px)`
  board.style.gridAutoRows = `${rowH}px`
}

/** The custom layout: the fine grid, and each window's place and span on it. A window with no place of its
 *  own (a new session) takes the first room that fits. */
function custom(board: HTMLElement, c: Canvas, hgt: number): void {
  const g = c.gridCustom!
  regrid(g)
  board.classList.add('custom')
  board.style.gridTemplateColumns = `repeat(${COLS}, 1fr)`
  board.style.gridAutoRows = `${rowUnit(hgt)}px`
  const wins = [...board.querySelectorAll<HTMLElement>('.win')]
  for (const win of wins) place(win, g.by[win.dataset.sid!] ?? g.def)
  // The room a new window found is its place from then on: moving another window never sends it elsewhere.
  const loose = board.isConnected ? wins.filter(win => !g.by[win.dataset.sid!]?.[2]) : []
  if (loose.length) {
    const u = cells(board), found = loose.map(win => u.at(win))
    loose.forEach((win, i) => place(win, spot(g, win, found[i])))
    save()
  }
  stack(c, board)
}
/** A window's span and place in the custom layout, which it gets here if it had none. */
function spot(g: NonNullable<Canvas['gridCustom']>, win: HTMLElement, at: [number, number]): number[] {
  const now = g.by[win.dataset.sid!] ??= [...g.def]
  if (!now[2]) [now[2], now[3]] = at
  return now
}
/** A layout saved on a grid of another fineness (the setting changed) moves to this one. One saved before `n`
 *  was kept had 48 columns. */
function regrid(g: NonNullable<Canvas['gridCustom']>): void {
  const f = COLS / (g.n ?? 48)
  if (f === 1) return
  const span = (v: number, most: number) => Math.max(1, Math.min(most, Math.round(v * f)))
  const cell = (v: number, most: number) => Math.max(1, Math.min(most, Math.round((v - 1) * f) + 1))
  const move = ([cs, rs, col, row]: number[]) => {
    const w = span(cs, COLS), out = [w, span(rs, ROWS * 4)]
    if (col) out.push(cell(col, COLS - w + 1), cell(row ?? 1, ROWS * 8))
    return out
  }
  g.def = move(g.def)
  for (const k in g.by) g.by[k] = move(g.by[k])
  g.n = COLS
  save()
}
/** Overlapping windows lie in the order they were last selected, the selected one on top. */
function stack(c: Canvas, board: HTMLElement): void {
  const z = c.gridCustom?.z ?? []
  for (const win of board.querySelectorAll<HTMLElement>('.win')) win.style.setProperty('--z', String(win.dataset.sid === c.gridFocus ? z.length + 1 : z.indexOf(win.dataset.sid!) + 1))
}
function raise(c: Canvas, board: HTMLElement, sid: string): void {
  const g = c.gridCustom
  if (!g || g.z?.[g.z.length - 1] === sid) return
  g.z = [...(g.z ?? []).filter(id => id !== sid && onBoard(c, id)), sid]
  stack(c, board)
  save()
}
// Glued, the rows fill the board's height to the pixel.
const rowUnit = (hgt: number) => Math.max(8, GAP ? Math.floor((hgt - TOP) / ROWS) : Math.floor(hgt / ROWS * 64) / 64)
function place(win: HTMLElement, [cs, rs, col, row]: number[]): void {
  const w = Math.min(COLS, cs)
  win.style.gridColumn = col ? `${Math.min(col, COLS - w + 1)} / span ${w}` : `span ${w}`
  win.style.gridRow = row ? `${row} / span ${rs}` : `span ${rs}`
}
/** The board's cell size, and the cell a window's top left corner is in (the same in both layouts). */
function cells(board: HTMLElement): { cw: number; rh: number; at(win: HTMLElement, dx?: number, dy?: number): [number, number] } {
  const cw = (board.clientWidth - GAP) / COLS, rh = rowUnit(board.clientHeight)
  return { cw, rh, at: (win, dx = 0, dy = 0) => [Math.max(1, Math.round((win.offsetLeft + dx - GAP) / cw) + 1), Math.max(1, Math.round((win.offsetTop + dy - TOP) / rh) + 1)] }
}
/** Leaves the even tiles for the custom layout, with every window where it is and as large as it is. */
function enterCustom(c: Canvas, board: HTMLElement): void {
  if (c.gridCustom) return
  const u = cells(board), by: Record<string, number[]> = {}
  let def = [16, 16]
  for (const win of board.querySelectorAll<HTMLElement>('.win')) {
    // From one edge to the other: where the columns don't divide by the windows, some are a cell wider.
    const [col, row] = u.at(win), [right, under] = u.at(win, win.offsetWidth + GAP, win.offsetHeight + GAP)
    def = [Math.max(1, right - col), Math.max(1, under - row)]
    by[win.dataset.sid!] = [...def, col, row]
  }
  c.gridCustom = { def, by, n: COLS }
  custom(board, c, board.clientHeight)
}
function leaveDrag(c: Canvas): void {
  const g = c.gridCustom!
  for (const id of Object.keys(g.by)) if (!onBoard(c, id)) delete g.by[id] // windows that are gone
  save()
  moving = false
  invalidate('canvas', 'toolbar') // the toolbar's controls change, and the terminals fit their new sizes
}

// Resizing a window by any edge or corner: the edge across from it stays where it is. As with moving one, the others
// stay as they are and where they are. The first drag turns the board's even tiles into the custom layout.
function sizeWindow(e: PointerEvent, c: Canvas, board: HTMLElement, win: HTMLElement, dir: (typeof EDGES)[number]): void {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const grip = e.currentTarget as HTMLElement
  const x0 = e.clientX, y0 = e.clientY
  let at: number[] | undefined, cs = 0, rs = 0, right = 0, under = 0
  const within = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v))
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - x0, dy = ev.clientY - y0, u = cells(board)
    if (!at) {
      if (Math.hypot(dx, dy) < 3) return
      moving = true
      enterCustom(c, board)
      win.classList.add('sizing')
      at = spot(c.gridCustom!, win, u.at(win)); [cs, rs] = at
      right = at[2] + cs
      under = at[3] + rs
    }
    const nx = Math.round(dx / u.cw), ny = Math.round(dy / u.rh), w = Math.ceil(WIN_MIN_W / u.cw), t = Math.ceil(WIN_MIN_H / u.rh)
    if (dir.includes('e')) at[0] = within(cs + nx, w, COLS + 1 - at[2])
    if (dir.includes('w')) at[2] = right - (at[0] = within(cs - nx, w, right - 1))
    if (dir.includes('s')) at[1] = within(rs + ny, t, ROWS)
    if (dir.includes('n')) at[3] = under - (at[1] = within(rs - ny, t, Math.min(ROWS, under - 1)))
    place(win, at)
  }
  const up = () => {
    grip.removeEventListener('pointermove', move)
    grip.removeEventListener('pointerup', up)
    grip.removeEventListener('pointercancel', up)
    if (!at) return
    win.classList.remove('sizing')
    leaveDrag(c)
  }
  try { grip.setPointerCapture(e.pointerId) } catch { /* moves still reach the grip while over it */ }
  grip.addEventListener('pointermove', move)
  grip.addEventListener('pointerup', up)
  grip.addEventListener('pointercancel', up)
}

// Moving a window by its title bar: it goes wherever it is dropped, on the nearest cell. Glued, it goes from cell to
// cell under the pointer already, so its edges meet the others' as it moves. Like resizing, the first move turns the
// even tiles into the custom layout. Windows may overlap; the selected one is on top.
function grabWindow(e: PointerEvent, c: Canvas, board: HTMLElement, win: HTMLElement): void {
  if (e.button !== 0) return
  const bar = e.currentTarget as HTMLElement, sid = win.dataset.sid!
  const x0 = e.clientX, y0 = e.clientY, top0 = board.scrollTop
  let started = false, dx = 0, dy = 0
  /** The cell it is over, all of its width on the board. */
  const over = (u: ReturnType<typeof cells>): [number, number] => {
    const [col, row] = u.at(win, dx, dy)
    return [Math.min(col, COLS - Math.min(COLS, (c.gridCustom!.by[sid] ??= [...c.gridCustom!.def])[0]) + 1), row]
  }
  const move = (ev: PointerEvent) => {
    dx = ev.clientX - x0
    dy = ev.clientY - y0 + board.scrollTop - top0
    if (!started && Math.hypot(dx, dy) < 4) return
    if (!started) { started = moving = true; enterCustom(c, board); win.classList.add('lifted'); document.body.classList.add('dragging') }
    getSelection()?.removeAllRanges() // the pointer passes over the text of the windows behind
    if (!GAP) {
      // Moved by whole cells and not placed on them: the board keeps its height, and so its scroll position.
      const u = cells(board), [col0, row0] = u.at(win), [col, row] = over(u)
      const px = (v: number) => Math.round(v * devicePixelRatio) / devicePixelRatio // where the edges are drawn
      dx = px((col - 1) * u.cw) - px((col0 - 1) * u.cw)
      dy = px((row - 1) * u.rh) - px((row0 - 1) * u.rh)
    }
    win.style.transform = `translate(${dx}px, ${dy}px)`
  }
  const up = () => {
    bar.removeEventListener('pointermove', move)
    bar.removeEventListener('pointerup', up)
    bar.removeEventListener('pointercancel', up)
    afterRender(focusActive) // the bar took the press, and with it the keyboard
    if (!started) return
    document.body.classList.remove('dragging')
    const [col, row] = over(cells(board)), now = c.gridCustom!.by[sid]
    now[2] = col
    now[3] = row
    win.style.transition = 'none'
    win.style.transform = ''
    win.classList.remove('lifted')
    place(win, now)
    leaveDrag(c)
  }
  try { bar.setPointerCapture(e.pointerId) } catch { /* moves still reach the bar while over it */ }
  bar.addEventListener('pointermove', move)
  bar.addEventListener('pointerup', up)
  bar.addEventListener('pointercancel', up)
}

function renderNode(c: Canvas, n: Node, visible: Set<string>): HTMLElement {
  if (n.t === 'g') return renderGroup(c, n, visible)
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

function renderGroup(c: Canvas, g: Group, visible: Set<string>): HTMLElement {
  const focused = g.id === c.focus
  const body = h('div', { class: 'gbody' })
  const v = activeView(g)
  const el = h('div', { class: 'group' + (focused ? ' focused' : ''), 'data-g': g.id },
    h('div', { class: 'ghead' }, tabStrip(c, g), groupMeta(c, g, v)), body)
  el.addEventListener('pointerdown', () => setFocus(g.id), true)
  if (!v) {
    body.append(startScreen())
    return el
  }
  const key = vkey(v)
  visible.add(key)
  if (v.t === 's') {
    if (!sess(v.sid)) {
      body.append(h('div', { class: 'empty' }, h('div', { class: 'card' }, h('h2', null, tr('This session was removed')),
        h('p', null, tr('Its view stayed on this canvas.')), h('button', { class: 'btn', onclick: () => hideView(key, c) }, tr('Remove Placeholder')))))
      return el
    }
    mounted.set(key, showSession(v.sid, body))
    ensureHistory(v.sid)
    renderEnd(v.sid)
  } else {
    const d = docFor(v)
    d.mount(body)
    mounted.set(key, d)
  }
  return el
}

function tabStrip(c: Canvas, front: Group): HTMLElement {
  const strip = h('div', { class: 'tabs', role: 'tablist' })
  stripOf(c, front).forEach(({ g, v, i }) => {
    const key = vkey(v), on = g === front && i === g.active
    const { label, glyph, title } = viewLabel(v)
    const pre = v.t !== 's' && v.pre
    const sp: ReturnType<typeof spin> = v.t === 's' ? spin(v.sid) : { cls: '' }
    const tab = h('div', { class: 'tab' + (on ? ' on' : '') + (sp.cls ? ' ' + sp.cls : ''), 'data-until': sp.until ? String(sp.until) : null, role: 'tab', 'aria-selected': String(on), title, 'data-k': key },
      h('span', { class: 'glyph' }, icon(glyph)),
      h('span', { class: 'lbl' + (pre ? ' pre' : '') }, label),
      ...(v.t === 's' ? lookers(v.sid) : docReaders(v)),
      v.t === 's' ? statusMark(v.sid) : null,
      h('button', { class: 'x', title: v.t === 's' ? tr('Hide (keeps running)') : tr('Close'), 'aria-label': tr('Close tab'), onclick: (e: MouseEvent) => { e.stopPropagation(); closeTab(c, key) } }, icon('close')))
    tab.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.x')) return
      dragFrom(e, () => ({ view: v, label, icon: glyph }), () => {
        g.active = i
        c.focus = g.id
        if (v.t === 's') { rt(v.sid).unseen = false; wake(v.sid) }
        save()
        invalidate('canvas', 'toolbar', 'explorer', 'sidebar')
        afterRender(focusActive)
      })
    })
    // Double-click keeps a preview tab open, as in VS Code.
    tab.addEventListener('dblclick', e => {
      if ((e.target as HTMLElement).closest('.x') || !pre) return
      ;(v as { pre?: boolean }).pre = false
      save()
      invalidate('canvas')
    })
    tab.addEventListener('auxclick', e => { if (e.button === 1) closeTab(c, key) })
    tab.addEventListener('contextmenu', async e => { e.preventDefault(); void popup(await tabMenu(c, g, v), e.clientX, e.clientY) })
    strip.append(tab)
  })
  const fill = h('div', { class: 'tabfill', 'data-drag': folded || isTopEdge(c, front) ? '1' : null })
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
  if (v && v.t !== 's') acts.append(...docButtons(v))
  acts.append(
    ibtn('more', tr('More'), async e => { const el = e.currentTarget as Element; if (v) void menuAt(el, await tabMenu(c, g, v)) }),
  )
  // Its buttons are about the view in front, which is written on it: it stays in place only for the same one.
  return h('div', { class: 'gmeta', 'data-k': v ? vkey(v) : null }, where ? h('span', { class: 'where', title: where }, midTrunc(where, 48)) : null, acts)
}

/** What an empty canvas says to do next, with the buttons for it: open a workspace, or in one, start a session. */
function startScreen(): HTMLElement {
  const c = cv(), at = c?.project ? proj(c.project) : undefined, p = at && (isWorkspace(at) || at.chats) ? at : undefined
  const screen = (title: string, text: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'empty' }, h('div', { class: 'start' },
    p ? null : h('img', { src: 'icon.png', alt: '', draggable: 'false' }), h('h2', null, title), h('p', null, text), ...kids))
  if (p) {
    const tile = (kind: Kind, name: string, title: string) => h('button', { class: 'start-tile', title, onclick: () => void newSession(kind, { rootId: p.roots[0]?.id }) }, icon(kindIcon(kind)), name)
    return screen(tr('Start a session'), p.sessions.length ? tr('Select one in the list, or start another in {name}.', { name: p.name }) : tr('Choose what to run in {name}.', { name: p.name }),
      h('div', { class: 'start-tiles' }, tile('claude', 'Claude', tr('New Claude')), tile('codex', 'Codex', tr('New Codex')), tile('agy', 'Antigravity', tr('New Antigravity')), p.chats ? null : tile('shell', tr('Shell'), tr('New Shell'))),
      mayAdd() && !p.chats ? h('button', { class: 'btn start-more', onclick: () => void openFolder() }, icon('folder'), tr('Open Workspace…')) : null)
  }
  if (!mayAdd()) return screen(tr('No workspaces yet'), tr('The owner adds them. They show up here as soon as that happens.'))
  const name = boot.web ? ws.hosts?.[accountHost() ?? '']?.name : hereName() || tr('This {computer}')
  return screen(tr('Start from a workspace'), tr('A workspace is a folder, such as a project of yours. Claude, Codex, Antigravity and shells run in it side by side, and are back where they were when you open Still again.'),
    h('button', { class: 'btn primary open', onclick: () => void openFolder() }, tr('Open Workspace…'), boot.web ? null : h('kbd', null, keyLabel('openFolder'))),
    h('div', { class: 'hint' }, boot.web ? null : h('span', null, tr('or drop one onto this window')), name ? h('span', null, tr('Later, the + beside {name} opens another.', { name })) : null))
}

// ------------------------------------------------------------ focus, closing

function setFocus(gid: string): void {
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

async function closeTab(c: Canvas, key: string): Promise<void> {
  if (key.startsWith('f:') || key.startsWith('d:')) {
    if (!await mayClose(key)) return
    dropDoc(key)
  }
  hideView(key, c)
}

/** What a session's tab and its window offer about the session itself: its model, effort, theme and mute. */
async function sessionItems(s: Session): Promise<MenuItem[]> {
  const items: MenuItem[] = []
  if (rt(s.id).attn && !rt(s.id).attn!.acked) items.push({ label: tr('Acknowledge'), run: () => acknowledge(s.id) }, { sep: true })
  if (!isLive(s.id) && isAgent(s.kind) && canRun(s)) items.push({ label: tr('Resume Conversation'), run: () => resume(s.id) }, { sep: true })
  if (isAgent(s.kind) && canRun(s)) items.push(...await sessionLaunch(s), { sep: true })
  items.push(sessionTheme(s), { sep: true }, muteItem(s))
  return items
}

async function tabMenu(c: Canvas, g: Group, v: View): Promise<MenuItem[]> {
  const key = vkey(v)
  const items: MenuItem[] = []
  if (v.t === 's') {
    const s = sess(v.sid)
    if (s) items.push(...await sessionItems(s))
    items.push({ label: tr('Hide'), key: keyLabel('hidePane'), run: () => closeTab(c, key) })
  } else {
    if (v.pre) items.push({ label: tr('Keep Open'), run: () => { v.pre = false; save(); invalidate('canvas') } })
    // The page of an automation or a connector is no file: what there is to do with it is on it, but for its folder.
    if (v.t === 'f' && v.auto) items.push(...(rootById(v.root) && local(v.root) ? [{ label: tr('Reveal in {fileManager}'), run: () => rpc('reveal', { path: absPath(v.root, '') }) }, { sep: true }] : []), { label: tr('Close'), run: () => closeTab(c, key) })
    else items.push(
      { label: tr('Copy Path'), run: () => copyPath(v.root, v.path) },
      { label: tr('Copy Relative Path'), run: () => copyPath(v.root, v.path, true) },
      ...(local(v.root) || (!boot.web && v.root === '/') ? [
        { label: tr('Reveal in {fileManager}'), run: () => rpc('reveal', { path: absPath(v.root, v.path) }) },
        { label: tr('Open in Editor'), run: () => rpc('open.file', { path: absPath(v.root, v.path), app: ws.settings.editor }) }] : []),
      { sep: true },
      { label: tr('Close'), run: () => closeTab(c, key) },
    )
  }
  items.push(
    { label: tr('Close Other Tabs'), disabled: g.tabs.length < 2, run: () => { for (const t of [...g.tabs]) if (vkey(t) !== key) closeTab(c, vkey(t)) } },
  )
  return items
}

// ------------------------------------------------------------ dividers

// However a drag of a divider ends: let go of, called off, or taken from it (another app came to the front).
const ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'] as const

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
    moving = true // a redraw would take the divider away from under the pointer, and the drag with it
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
      for (const ev of ENDS) d.removeEventListener(ev, up)
      d.classList.remove('on')
      document.body.classList.remove('resizing-x', 'resizing-y')
      if (a !== a0) {
        checkpoint(c)
        n.sizes[i - 1] = a
        n.sizes[i] = b
        save()
      }
      moving = false
      if (missed) invalidate('canvas')
      for (const t of terms.values()) if (t.mounted) t.scheduleFit(0)
    }
    d.addEventListener('pointermove', move)
    for (const ev of ENDS) d.addEventListener(ev, up)
  })
  return d
}

// ------------------------------------------------------------ drag and drop

type Target = { gid: string; side?: Side; index?: number; tight?: boolean } | null

const MIN_W = 360, MIN_H = 190

/** Somewhere else a drag can land, outside the panes: `move` says whether the pointer is over it. */
export interface DragSide { move(ev: PointerEvent): boolean; drop(): void; end(): void }

/** Starts a drag after a small movement; a press without movement is a click. */
export function dragFrom(e: PointerEvent, get: () => Drag, click?: () => void, side?: DragSide): void {
  const x0 = e.clientX, y0 = e.clientY
  let dragging = false
  let ghost: HTMLElement | null = null
  let target: Target = null
  let aside = false
  const drop = el('drop')
  const caret = el('caret')
  const end = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('keydown', key, true)
    ghost?.remove()
    side?.end()
    drop.style.display = 'none'
    caret.style.display = 'none'
    document.body.classList.remove('dragging')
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
    getSelection()?.removeAllRanges()
    ghost!.style.left = ev.clientX + 12 + 'px'
    ghost!.style.top = ev.clientY + 10 + 'px'
    aside = !!side?.move(ev)
    target = aside ? null : hit(ev.clientX, ev.clientY, drop, caret)
    if (aside) { drop.style.display = 'none'; caret.style.display = 'none' }
  }
  const up = (ev: PointerEvent) => {
    end()
    if (!dragging) { click?.(); return }
    ev.preventDefault()
    if (aside) side!.drop()
    else if (target) applyDrop(get().view, target)
  }
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); dragging = false; target = null; aside = false; end() }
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
  const head = at?.closest('.ghead') as HTMLElement | null
  // The preview goes only where there is no half of a pane to show: hidden before each measuring, it came back
  // with nowhere to glide from, and jumped from half to half. It takes no pointer events, so it is never in its own way.
  if (!group || head) drop.style.display = 'none'
  caret.style.display = 'none'
  if (!group) return null
  const gid = group.dataset.g!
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
    // In one strip for all panes a place is one in the pane of the tab that is there.
    const c = cv(), to = folded && c ? locate(c, tabs[index]?.dataset.k ?? '') : undefined
    if (folded) return to ? { gid: to.g.id, index: to.i } : { gid }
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
  const sz = side ? (side === 'left' || side === 'right' ? tr('{n} px wide', { n: Math.round(rect.width) }) : tr('{n} px tall', { n: Math.round(rect.height) })) : ''
  lbl.textContent = tight ? tr('Add as tab · not enough room to split') : side ? `${side === 'top' ? tr('Split above') : side === 'bottom' ? tr('Split below') : side === 'left' ? tr('Split left') : tr('Split right')} · ${sz}` : tr('Add as tab')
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
  if (!c || folded) return // nobody would see where to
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
  if (folded) {
    const all = groups(c.tree), to = all[all.indexOf(focusedGroup(c)) + (side === 'left' || side === 'top' ? -1 : 1)]
    if (to) bringForward(c, to)
    return
  }
  const other = neighbor(c, c.focus, side, groupRects())
  if (other) { setFocus(other); focusActive() }
}

export function cycleTab(d: number): void {
  const c = cv()
  if (!c) return
  const front = focusedGroup(c), all = stripOf(c, front)
  if (all.length < 2) return
  const { g, v, i } = all[(all.findIndex(x => x.g === front && x.i === front.active) + d + all.length) % all.length]
  const was = activeView(front)
  if (was?.t === 's') unwake(was.sid) // only passed on the way
  g.active = i
  bringForward(c, g)
  if (v.t === 's') wake(v.sid)
}

function bringForward(c: Canvas, g: Group): void {
  c.focus = g.id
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

// Names, sparks, status marks and the faces of whoever is looking: whatever shows them is filled in again, and
// what says the same stays where it is. A strip of tabs keeps its place when it is scrolled, a tab its hover.
function refreshHeaders(): void {
  const c = cv()
  if (!c) return
  // The strip, and the box around it, are kept and get their own children the same way.
  const kept = (n: Element) => n.classList.contains('tabs') || !!n.firstElementChild?.classList.contains('tabs')
  for (const gEl of document.querySelectorAll<HTMLElement>('.group')) {
    const g = findGroup(c, gEl.dataset.g!)
    const head = gEl.querySelector('.ghead')
    if (g && head) setKids(head, [tabStrip(c, g), groupMeta(c, g, activeView(g))], kept)
  }
  for (const g of groups(c.tree)) { const v = activeView(g); if (v?.t === 's') renderEnd(v.sid) }
  if (c.grid) for (const bar of document.querySelectorAll<HTMLElement>('.win[data-sid] > .win-bar')) {
    const id = bar.parentElement!.dataset.sid!, s = sess(id), v = s ? undefined : c.gridViews?.find(x => vkey(x) === id)
    if (s) fillBar(bar, s)
    else if (v) fillDocBar(bar, c, v)
  }
}

on('canvas', renderCanvas)
on('headers', refreshHeaders)
