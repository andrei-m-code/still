// Pure operations on a canvas's split tree.

import { type Canvas, type Group, type Node, type Side, type Split, type View, uid } from './store'

export const vkey = (v: View): string =>
  v.t === 's' ? 's:' + v.sid : v.t === 'f' ? (v.auto ? 'a:' + v.auto : `f:${v.root}:${v.path}`) : `d:${v.root}:${v.kind}:${v.path}`

export const newGroup = (tabs: View[] = []): Group => ({ t: 'g', id: uid(8), tabs, active: 0 })

export function groups(n: Node, out: Group[] = []): Group[] {
  if (n.t === 'g') out.push(n)
  else for (const k of n.kids) groups(k, out)
  return out
}

export const findGroup = (c: Canvas, id: string): Group | undefined => groups(c.tree).find(g => g.id === id)

export function locate(c: Canvas, key: string): { g: Group; i: number } | undefined {
  for (const g of groups(c.tree)) {
    const i = g.tabs.findIndex(v => vkey(v) === key)
    if (i >= 0) return { g, i }
  }
}

function parentOf(n: Node, target: Node): { p: Split; i: number } | undefined {
  if (n.t === 'g') return
  for (let i = 0; i < n.kids.length; i++) {
    if (n.kids[i] === target) return { p: n, i }
    const r = parentOf(n.kids[i], target)
    if (r) return r
  }
}

function replace(c: Canvas, target: Node, by: Node): void {
  if (c.tree === target) { c.tree = by; return }
  const r = parentOf(c.tree, target)
  if (r) r.p.kids[r.i] = by
}

export function focusedGroup(c: Canvas): Group {
  const all = groups(c.tree)
  return all.find(g => g.id === c.focus) ?? all[0]
}

export function activeView(g: Group | undefined): View | undefined {
  return g?.tabs[Math.min(g.active, g.tabs.length - 1)]
}

/** The view the keyboard is on: the focused pane's, or in the tiles view the selected window's. */
export function currentView(c: Canvas): View | undefined {
  if (!c.grid) return activeView(focusedGroup(c))
  const k = c.gridFocus
  return k ? c.gridViews?.find(v => vkey(v) === k) ?? { t: 's', sid: k } : undefined
}

/** Removes a view. An emptied group collapses and gives its area to its sibling. */
export function removeKey(c: Canvas, key: string, collapse = true): boolean {
  const at = locate(c, key)
  if (!at) return false
  const { g, i } = at
  g.tabs.splice(i, 1)
  if (i < g.active || g.active >= g.tabs.length) g.active = Math.max(0, g.active - 1)
  if (!g.tabs.length && collapse && groups(c.tree).length > 1) {
    const r = parentOf(c.tree, g)
    if (r) {
      const size = r.p.sizes[r.i]
      r.p.kids.splice(r.i, 1)
      r.p.sizes.splice(r.i, 1)
      const near = Math.min(r.i, r.p.kids.length - 1)
      r.p.sizes[near] += size
      if (c.focus === g.id) c.focus = groups(r.p.kids[near])[0].id
    }
    normalize(c)
  }
  return true
}

export function insert(c: Canvas, gid: string, v: View, index?: number): void {
  const key = vkey(v)
  const was = locate(c, key)
  const target = findGroup(c, gid) ?? focusedGroup(c)
  if (was && was.g === target) {
    // reorder within the same group
    const [moved] = target.tabs.splice(was.i, 1)
    let at = index ?? target.tabs.length
    if (index != null && was.i < index) at--
    target.tabs.splice(Math.max(0, Math.min(at, target.tabs.length)), 0, moved)
    target.active = target.tabs.indexOf(moved)
    c.focus = target.id
    return
  }
  if (was) removeKey(c, key)
  const g = findGroup(c, target.id) ?? focusedGroup(c)
  const at = index ?? (g.tabs.length ? g.active + 1 : 0)
  g.tabs.splice(Math.max(0, Math.min(at, g.tabs.length)), 0, v)
  g.active = g.tabs.indexOf(v)
  c.focus = g.id
}

export function splitWith(c: Canvas, gid: string, side: Side, v: View): string | undefined {
  const key = vkey(v)
  const target0 = findGroup(c, gid)
  if (!target0) return
  const was = locate(c, key)
  if (was && was.g === target0 && target0.tabs.length === 1) return target0.id
  if (was) removeKey(c, key)
  const target = findGroup(c, gid)
  if (!target) return
  const dir: Split['dir'] = side === 'left' || side === 'right' ? 'row' : 'col'
  const before = side === 'left' || side === 'top'
  const ng = newGroup([v])
  const r = parentOf(c.tree, target)
  if (r && r.p.dir === dir) {
    const s = r.p.sizes[r.i] / 2
    r.p.sizes[r.i] = s
    r.p.kids.splice(before ? r.i : r.i + 1, 0, ng)
    r.p.sizes.splice(before ? r.i : r.i + 1, 0, s)
  } else {
    replace(c, target, { t: 'split', dir, kids: before ? [ng, target] : [target, ng], sizes: [0.5, 0.5] })
  }
  c.focus = ng.id
  normalize(c)
  return ng.id
}

/** Flattens same-direction splits, removes single-child splits and renormalizes sizes. */
export function normalize(c: Canvas): void {
  const norm = (n: Node): Node => {
    if (n.t === 'g') return n
    const kids: Node[] = []
    const sizes: number[] = []
    n.kids.forEach((k, i) => {
      const nk = norm(k)
      const s = n.sizes[i] ?? 1 / n.kids.length
      if (nk.t === 'split' && nk.dir === n.dir) {
        const tot = nk.sizes.reduce((a, b) => a + b, 0) || 1
        nk.kids.forEach((kk, j) => { kids.push(kk); sizes.push((s * nk.sizes[j]) / tot) })
      } else {
        kids.push(nk)
        sizes.push(s)
      }
    })
    if (kids.length === 1) return kids[0]
    const tot = sizes.reduce((a, b) => a + b, 0) || 1
    return { t: 'split', dir: n.dir, kids, sizes: sizes.map(x => x / tot) }
  }
  c.tree = norm(c.tree)
  if (!groups(c.tree).some(g => g.id === c.focus)) c.focus = groups(c.tree)[0].id
}

/** The group next to `gid` in a direction, by screen geometry. */
export function neighbor(_c: Canvas, gid: string, dir: Side, rects: Map<string, DOMRect>): string | undefined {
  const from = rects.get(gid)
  if (!from) return
  let best: string | undefined
  let bestD = Infinity
  const cx = from.left + from.width / 2, cy = from.top + from.height / 2
  for (const [id, r] of rects) {
    if (id === gid) continue
    const ok = dir === 'left' ? r.right <= from.left + 1 : dir === 'right' ? r.left >= from.right - 1 : dir === 'top' ? r.bottom <= from.top + 1 : r.top >= from.bottom - 1
    if (!ok) continue
    const overlap = dir === 'left' || dir === 'right' ? Math.min(r.bottom, from.bottom) - Math.max(r.top, from.top) : Math.min(r.right, from.right) - Math.max(r.left, from.left)
    if (overlap <= 0) continue
    const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy)
    if (d < bestD) { bestD = d; best = id }
  }
  return best
}

// ------------------------------------------------------------ undo

const undo = new Map<string, string[]>()
const redo = new Map<string, string[]>()
const snap = (c: Canvas) => JSON.stringify({ tree: c.tree, focus: c.focus })

export function checkpoint(c: Canvas): void {
  const u = undo.get(c.id) ?? []
  u.push(snap(c))
  if (u.length > 30) u.shift()
  undo.set(c.id, u)
  redo.set(c.id, [])
}
function restore(c: Canvas, s: string): void {
  const o = JSON.parse(s)
  c.tree = o.tree
  c.focus = o.focus
}
export function undoLayout(c: Canvas): boolean {
  const u = undo.get(c.id)
  const s = u?.pop()
  if (!s) return false
  const r = redo.get(c.id) ?? []
  r.push(snap(c))
  redo.set(c.id, r)
  restore(c, s)
  return true
}
export function redoLayout(c: Canvas): boolean {
  const r = redo.get(c.id)
  const s = r?.pop()
  if (!s) return false
  undo.get(c.id)?.push(snap(c))
  restore(c, s)
  return true
}
