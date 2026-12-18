// Changes: Git status of the selected checkout, scoped like Files.

import { rpc } from './bridge'
import { dragFrom } from './canvas'
import { openPreview, resolveRoot } from './explorer'
import { basename, dirname, invalidate, rootById, tildify } from './store'
import { type MenuItem, h, ibtn, icon, popup } from './ui'
import { absPath, copyPath, refreshDocs } from './views'

interface Item { path: string; orig?: string; x: string; y: string; kind: 'staged' | 'unstaged' | 'untracked' | 'conflict' }
interface Status { branch: string; ahead: number; behind: number; items: Item[]; error?: string; at: number }

const byRoot = new Map<string, Status>()

/** Status letter per changed file, for decorating the tree. */
export function gitMarks(rootId: string): Map<string, string> {
  const m = new Map<string, string>()
  const st = byRoot.get(rootId)
  if (!st) return m
  for (const it of st.items) {
    const letter = it.kind === 'untracked' ? 'U?' : it.kind === 'conflict' ? 'C' : (it.y !== '.' ? it.y : it.x)
    if (!m.has(it.path) || it.kind === 'unstaged') m.set(it.path, letter === 'U?' ? 'U?' : letter)
  }
  for (const [k, v] of m) if (v === 'U?') m.set(k, 'U?')
  return m
}

function parse(raw: string): Omit<Status, 'at'> {
  const out: Omit<Status, 'at'> = { branch: '', ahead: 0, behind: 0, items: [] }
  const f = raw.split('\0')
  for (let i = 0; i < f.length; i++) {
    const e = f[i]
    if (!e) continue
    if (e.startsWith('# branch.head ')) out.branch = e.slice(14)
    else if (e.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(e); if (m) { out.ahead = +m[1]; out.behind = +m[2] } }
    else if (e[0] === '1' || e[0] === '2') {
      const parts = e.split(' ')
      const xy = parts[1]
      const path = parts.slice(e[0] === '1' ? 8 : 9).join(' ')
      const orig = e[0] === '2' ? f[++i] : undefined
      if (xy[0] !== '.') out.items.push({ path, orig, x: xy[0], y: xy[1], kind: 'staged' })
      if (xy[1] !== '.') out.items.push({ path, orig, x: xy[0], y: xy[1], kind: 'unstaged' })
    } else if (e[0] === 'u') {
      const parts = e.split(' ')
      out.items.push({ path: parts.slice(10).join(' '), x: 'U', y: 'U', kind: 'conflict' })
    } else if (e[0] === '?') out.items.push({ path: e.slice(2), x: '?', y: '?', kind: 'untracked' })
  }
  return out
}

class Changes {
  el = h('div', { class: 'changes' })
  private shown: string | null = null
  private gen = 0
  private timer = 0
  private collapsed = new Set<string>()

  async update(force: boolean): Promise<void> {
    const { rootId, pinned } = resolveRoot()
    const changedRoot = rootId !== this.shown
    this.shown = rootId
    clearTimeout(this.timer)
    if (changedRoot) this.render()
    const fresh = rootId && byRoot.get(rootId)
    if (rootId && (force || changedRoot || !fresh || Date.now() - fresh.at > 2500)) await this.fetch(rootId)
    this.render(pinned)
    if (document.hasFocus()) this.timer = window.setTimeout(() => { if (this.el.isConnected) void this.update(false) }, 4000)
  }

  private async fetch(rootId: string): Promise<void> {
    const r = rootById(rootId)?.root
    if (!r) return
    const g = ++this.gen
    const res = await rpc<any>('git.status', { path: r.path }).catch((e: Error) => ({ error: e.message }))
    if (g !== this.gen) return
    const before = JSON.stringify(byRoot.get(rootId)?.items ?? [])
    const st: Status = res.error ? { branch: '', ahead: 0, behind: 0, items: [], error: res.error, at: Date.now() } : { ...parse(res.raw), at: Date.now() }
    byRoot.set(rootId, st)
    if (st.branch && r.git && r.git.branch !== st.branch && st.branch !== '(detached)') { r.git.branch = st.branch; invalidate('sidebar', 'toolbar', 'headers') }
    if (JSON.stringify(st.items) !== before) { invalidate('explorer'); refreshDocs() }
  }

  private render(pinned = false): void {
    const rootId = this.shown
    const r = rootId ? rootById(rootId)?.root : undefined
    if (!rootId || !r) { this.el.replaceChildren(h('div', { class: 'empty-side' }, 'Open a folder to see its changes.')); return }
    const st = byRoot.get(rootId)
    const head = h('div', { class: 'ex-head' },
      h('span', { class: 'rootname ell', title: tildify(r.path) }, r.name),
      st?.branch ? h('span', { class: 'branch', title: 'Branch' }, icon('branch'), h('span', null, st.branch === '(detached)' ? 'detached' : st.branch)) : null,
      st && (st.ahead || st.behind) ? h('span', { class: 'badge num', title: 'Ahead / behind upstream' }, `↑${st.ahead} ↓${st.behind}`) : null,
      h('span', { class: 'grow' }),
      ibtn('refresh', 'Refresh', () => this.update(true)))
    const crumb = h('div', { class: 'ex-crumb' }, h('span', { class: 'ell' }, pinned ? `Pinned · ${r.name}` : r.git?.worktree ? 'Worktree checkout' : tildify(r.path)))
    if (!st) { this.el.replaceChildren(head, crumb); return }
    if (st.error) {
      const msg = /not a git repository/i.test(st.error) ? 'This folder is not a Git repository.' : st.error
      this.el.replaceChildren(head, crumb, h('div', { class: 'empty-side' }, msg))
      return
    }
    const groups: [Item['kind'], string][] = [['conflict', 'Conflicts'], ['staged', 'Staged'], ['unstaged', 'Changes'], ['untracked', 'Untracked']]
    const out: HTMLElement[] = [head, crumb]
    if (!st.items.length) out.push(h('div', { class: 'empty-side' }, 'No changes. The working tree matches HEAD.'))
    for (const [kind, label] of groups) {
      const items = st.items.filter(i => i.kind === kind)
      if (!items.length) continue
      const closed = this.collapsed.has(kind)
      out.push(h('div', { class: 'sec', style: { marginTop: '8px' }, onclick: () => { closed ? this.collapsed.delete(kind) : this.collapsed.add(kind); this.render(pinned) } },
        h('span', { class: 'grow' }, label), h('span', { class: 'badge' }, items.length)))
      if (closed) continue
      for (const it of items) out.push(this.row(rootId, it))
    }
    this.el.replaceChildren(...out)
  }

  private row(rootId: string, it: Item): HTMLElement {
    const letter = it.kind === 'untracked' ? 'U' : it.kind === 'conflict' ? '!' : it.kind === 'staged' ? it.x : it.y
    const cls = it.kind === 'untracked' ? 'U?' : it.kind === 'conflict' ? 'C' : letter
    const kind = it.kind === 'conflict' ? 'unstaged' : it.kind
    const dir = dirname(it.path)
    const view = { t: 'd' as const, root: rootId, path: it.path, kind }
    const row = h('div', { class: 'ch-row', title: it.orig ? `${it.orig} → ${it.path}` : it.path },
      h('span', { class: 'gs ' + cls }, letter),
      h('span', { class: 'p' }, basename(it.path), dir ? h('span', { class: 'd' }, '  ' + dir) : null))
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      dragFrom(e, () => ({ view, label: basename(it.path), icon: 'diff' }), () => openPreview(view))
    })
    row.addEventListener('dblclick', () => openPreview(view, true))
    row.addEventListener('contextmenu', e => {
      e.preventDefault()
      const items: MenuItem[] = [
        { label: 'Open Diff', run: () => openPreview(view, true) },
        { label: 'Open File', disabled: it.y === 'D' || it.x === 'D', run: () => openPreview({ t: 'f', root: rootId, path: it.path }, true) },
        { sep: true },
        { label: 'Copy Path', run: () => copyPath(rootId, it.path) },
        { label: 'Copy Relative Path', run: () => copyPath(rootId, it.path, true) },
        { label: 'Reveal in Finder', run: () => rpc('reveal', { path: absPath(rootId, it.path) }) },
      ]
      void popup(items, e.clientX, e.clientY)
    })
    return row
  }
}

export const changes = new Changes()
