// Files: one stable tree that follows deliberate focus.

import { changeFolder, newSession, openView } from './actions'
import { boot, rpc, send } from './bridge'
import { dragFrom, viewLabel } from './canvas'
import { readers, reading } from './connect'
import { ownFace, placed } from './faces'
import { sidebarShows } from './fit'
import { gitMarks } from './changes'
import { currentView, focusedGroup, locate, vkey } from './layout'
import { type ExplorerState, type Project, type View,cv, hostOf, invalidate, local, person, proj, visibleProjects, rootById, save, sess, tildify, ws } from './store'
import { terms } from './term'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup, setKids } from './ui'
import { absPath, copyPath, dropDoc } from './views'
import { tr } from './words'

interface Entry { n: string; d: boolean; l?: boolean; ig?: boolean; out?: boolean }

/** Which root the explorer shows, and why. */
export function resolveRoot(): { rootId: string | null; why: string } {
  const c = cv()
  if (!c) return { rootId: null, why: '' }
  const v = currentView(c)
  if (v) {
    const rid = v.t === 's' ? sess(v.sid)?.root : v.root
    if (rid && rootById(rid)) return { rootId: rid, why: tr('Following {label}', { label: viewLabel(v).label }) }
  }
  if (c.lastRoot && rootById(c.lastRoot)) return { rootId: c.lastRoot, why: tr('Last used here') }
  const p = c.project ? proj(c.project) : undefined
  const r = p?.roots[0] ?? visibleProjects()[0]?.roots[0]
  return { rootId: r?.id ?? null, why: '' }
}

const rootPath = (id: string): string | undefined => (id === '~' ? boot.home : rootById(id)?.root.path)

/** The faces of whoever is reading a file of a shared project, or something under a folder that is folded. */
export function readerFaces(p: Project | undefined, path: string, diff = false): HTMLElement[] {
  const own = reading(p, path, diff) ? ownFace(p) : null
  return [...(own ? [own] : []), ...readers(p, path, diff).slice(0, 3).map(id => placed(p!.shared!.host, id, tr('{name} is {what}', { name: person(p!.shared!.host, id), what: diff ? tr('looking at these changes') : path.endsWith('/') ? tr('reading in here') : tr('reading this') })))]
}
const rootName = (id: string): string => (id === '~' ? '~' : rootById(id)?.root.name ?? '')

export function openPreview(v: Exclude<View, { t: 's' }>, keep = false): void {
  const c = cv()
  if (!c) return
  const key = vkey(v)
  if (locate(c, key)) {
    if (keep) { const at = locate(c, key)!; const t = at.g.tabs[at.i]; if (t.t !== 's') t.pre = false }
    openView(v)
    return
  }
  const g = focusedGroup(c)
  const i = g.tabs.findIndex(t => t.t !== 's' && t.pre)
  const view = { ...v, pre: !keep } as View
  if (i >= 0 && !keep) {
    dropDoc(vkey(g.tabs[i]))
    g.tabs[i] = view
    g.active = i
    save()
    invalidate('canvas', 'toolbar')
    return
  }
  openView(view, 'here')
}

class Explorer {
  el: HTMLElement
  private head = h('div', { class: 'ex-head' })
  private crumb = h('div', { class: 'ex-crumb' })
  // Shown while any folder is expanded, as in VS Code.
  private collapser = ibtn('collapse', tr('Collapse All'), () => { this.state().open = []; save(); this.renderTree() })
  private tree = h('div', { class: 'tree', role: 'tree' })
  private shown: string | null = null
  private timer = 0
  private gen = 0
  private cache = new Map<string, Entry[]>()
  /** The folder may have changed while Files wasn't showing: it is read when Files next shows. */
  private late = false

  constructor() {
    this.el = h('div', { class: 'explorer' }, this.head, this.crumb, this.tree)
  }

  private state(): ExplorerState {
    const c = cv()
    const k = `${c?.id}:${this.shown}`
    return (ws.explorer[k] ??= { open: [] })
  }

  update(): void {
    const { rootId, why } = resolveRoot()
    this.renderHead(rootId, why)
    if (rootId !== this.shown) {
      clearTimeout(this.timer)
      this.tree.classList.add('stale')
      this.timer = window.setTimeout(() => this.swap(rootId), this.shown ? 120 : 0)
    } else if (this.late) void this.load()
    else this.renderTree()
  }

  /** The folder may have changed (Still came to the front, or Refresh was asked for). */
  refresh(): void {
    if (!this.shown) return
    this.cache.clear()
    if (this.el.isConnected && sidebarShows()) void this.load()
    else this.late = true
  }

  private swap(rootId: string | null): void {
    this.shown = rootId
    this.cache.clear()
    this.tree.classList.remove('stale')
    void this.load()
  }

  private renderHead(rootId: string | null, why: string): void {
    if (!rootId || !cv()) {
      this.head.replaceChildren(h('span', { class: 'rootname dim' }, tr('No workspace')))
      this.crumb.replaceChildren()
      return
    }
    const r = rootById(rootId)?.root
    this.head.replaceChildren(
      h('span', { class: 'rootname ell', title: r ? tildify(r.path) : '~' }, rootName(rootId)),
      r?.git?.branch ? h('span', { class: 'branch' }, h('span', null, r.git.branch)) : '',
      h('span', { class: 'grow' }),
      this.collapser,
      ibtn('more', tr('View options'), e => menuAt(e.currentTarget as Element, [
        { label: tr('Show Hidden Files'), checked: ws.settings.showHidden, run: () => { ws.settings.showHidden = !ws.settings.showHidden; save(); this.renderTree() } },
        { label: tr('Show Ignored Files'), checked: ws.settings.showIgnored, run: () => { ws.settings.showIgnored = !ws.settings.showIgnored; save(); this.renderTree() } },
        { sep: true },
        { label: tr('Refresh'), run: () => this.refresh() },
        ...(local(rootId) ? [{ label: tr('Reveal in {fileManager}'), run: () => rpc('reveal', { path: rootPath(rootId) }) }] : []),
      ])),
    )
    this.crumb.replaceChildren(h('span', { class: 'ell' }, why))
  }

  private async list(dir: string): Promise<Entry[]> {
    const hit = this.cache.get(dir)
    if (hit) return hit
    const r = this.shown ? rootById(this.shown)?.root : undefined
    const entries = await rpc<Entry[]>('fs.list', { path: dir, top: r?.git ? r.path : null, host: r?.host }).catch(() => [])
    this.cache.set(dir, entries)
    return entries
  }

  /** The folders that show: the root's own, and each open one whose parents are open too. */
  private showing(base: string): string[] {
    const open = new Set(this.state().open)
    const shows = (o: string): boolean => { for (let i = o.lastIndexOf('/'); i > 0; i = o.lastIndexOf('/', i - 1)) if (!open.has(o.slice(0, i))) return false; return true }
    return [base, ...[...open].filter(shows).map(o => `${base}/${o}`)]
  }

  private async load(): Promise<void> {
    const g = ++this.gen
    this.late = false
    if (!this.shown) { this.tree.replaceChildren(h('div', { class: 'empty-side' }, tr('Open a workspace to browse its files.'))); return }
    const base = rootPath(this.shown)
    if (!base) return
    const st = await rpc<any>('fs.stat', { path: base, host: hostOf(this.shown) }).catch(() => null)
    if (g !== this.gen) return
    if (!st?.exists) {
      this.tree.replaceChildren(h('div', { class: 'empty-side' }, h('b', null, `${tr('This workspace is missing.')} `), tr('{path} was moved, deleted or unmounted.', { path: tildify(base) }),
        h('div', { style: { marginTop: '10px', display: 'flex', gap: '6px' } }, h('button', { class: 'btn', onclick: () => this.shown && void changeFolder(this.shown) }, tr('Change Workspace…')), h('button', { class: 'btn', onclick: () => this.refresh() }, tr('Retry')))))
      return
    }
    await Promise.all(this.showing(base).map(d => this.list(d)))
    if (g !== this.gen) return
    this.renderTree()
  }

  /** Someone moved: the faces in the tree follow, and nothing is read again. */
  repaint(): void { if (this.el.isConnected) this.renderTree() }

  private renderTree(): void {
    this.collapser.title = tr('Collapse All')
    this.collapser.hidden = !this.shown || !this.state().open.length
    if (!this.shown) return
    const base = rootPath(this.shown)
    if (!base) return
    if (!this.cache.size) return // not read yet, or missing, which the tree says: what shows stays until it is read
    const st = this.state()
    const open = new Set(st.open)
    const marks = gitMarks(this.shown)
    const rows: HTMLElement[] = []
    const walk = (rel: string, depth: number) => {
      const entries = this.cache.get(rel ? `${base}/${rel}` : base)
      if (!entries) return
      for (const e of entries) {
        if (!ws.settings.showHidden && e.n.startsWith('.')) continue
        if (!ws.settings.showIgnored && e.ig) continue
        const path = rel ? `${rel}/${e.n}` : e.n
        const isOpen = e.d && open.has(path)
        const mark = !e.d ? marks.get(path) : undefined
        const row = h('div', {
          class: 'tr' + (e.d ? ' dir' : '') + (isOpen ? ' open' : '') + (e.ig ? ' ig' : '') + (e.n.startsWith('.') ? ' hid' : '') + (st.sel === path ? ' sel' : ''),
          style: { paddingLeft: 6 + depth * 12 + 'px' }, role: 'treeitem', title: e.out ? tr('Link to a location outside this workspace') : path, 'data-path': path,
        },
          e.d ? icon('chev', 'tw') : h('span', { style: { width: '12px', flex: 'none' } }),
          icon(e.d ? 'folder' : 'file', 'ic'),
          h('span', { class: 'nm' }, e.n),
          e.l ? h('span', { class: 'lk' }, '↗') : null,
          ...(e.d && isOpen ? [] : readerFaces(rootById(this.shown!)?.project, e.d ? path + '/' : path)),
          mark ? h('span', { class: 'gs ' + mark }, mark) : null)
        row.addEventListener('pointerdown', ev => {
          if (ev.button !== 0) return
          if (e.d) return
          dragFrom(ev, () => ({ view: { t: 'f', root: this.shown!, path }, label: e.n, icon: 'file' }), () => this.select(path, e))
        })
        if (e.d) row.addEventListener('click', () => this.select(path, e))
        row.addEventListener('dblclick', () => { if (!e.d) openPreview({ t: 'f', root: this.shown!, path }, true) })
        row.addEventListener('contextmenu', ev => { ev.preventDefault(); void popup(this.rowMenu(path, e), ev.clientX, ev.clientY) })
        rows.push(row)
        if (isOpen) walk(path, depth + 1)
      }
    }
    walk('', 0)
    if (!rows.length) rows.push(h('div', { class: 'empty-side' }, tr('This workspace is empty.')))
    // Drawn again whenever the focus moves or someone else does: a row that says the same stays. What its handlers
    // hold is on it (its path, and what kind of thing it is), and the folder is asked for when they run.
    setKids(this.tree, rows)
  }

  private async select(path: string, e: Entry): Promise<void> {
    const st = this.state()
    st.sel = path
    if (e.d) {
      if (e.out) {
        const r = await alert(tr('This link points outside the workspace'), tr('“{file}” leads to a location outside {folder}. Still doesn’t browse it from here. Open it as its own workspace to explore it.', { file: e.n, folder: rootName(this.shown!) }), ['OK'])
        void r
        return
      }
      const i = st.open.indexOf(path)
      if (i >= 0) st.open.splice(i, 1)
      else {
        st.open.push(path)
        // With it, the folders in it that were left open show again.
        await Promise.all(this.showing(rootPath(this.shown!)!).map(d => this.list(d)))
      }
      save()
      this.renderTree()
      return
    }
    save()
    this.renderTree()
    openPreview({ t: 'f', root: this.shown!, path })
  }

  private rowMenu(path: string, e: Entry): MenuItem[] {
    const root = this.shown!
    const abs = absPath(root, path)
    const items: MenuItem[] = []
    if (!e.d) {
      items.push(
        { label: tr('Open'), run: () => openPreview({ t: 'f', root, path }, true) },
        { label: tr('Open to the Right'), run: () => { const c = cv(); if (c) openView({ t: 'f', root, path }, 'here', { gid: c.focus, side: 'right' }) } },
        { sep: true },
      )
    }
    const dir = e.d ? abs : abs.slice(0, abs.lastIndexOf('/'))
    if (root !== '~') {
      items.push(
        { label: tr('New Shell Here'), run: () => newSession('shell', { rootId: root, cwd: dir }) },
        { label: tr('New Claude Here'), run: () => newSession('claude', { rootId: root, cwd: dir }) },
        { label: tr('New Codex Here'), run: () => newSession('codex', { rootId: root, cwd: dir }) },
        { label: tr('New Antigravity Here'), run: () => newSession('agy', { rootId: root, cwd: dir }) },
        { sep: true },
      )
    }
    items.push(
      { label: tr('Insert Path in Terminal'), run: () => insertPath(root, abs) },
      { label: tr('Copy Path'), run: () => copyPath(root, path) },
      { label: tr('Copy Relative Path'), run: () => copyPath(root, path, true) },
      ...(local(root) ? [{ sep: true },
      { label: tr('Reveal in {fileManager}'), run: () => rpc('reveal', { path: abs }) },
      { label: tr('Open in Editor'), run: () => rpc('open.file', { path: abs, app: ws.settings.editor }) }] : []),
    )
    return items
  }

}

/** Types a quoted path into the focused terminal without pressing Enter. Asks first across projects. */
async function insertPath(rootId: string, abs: string): Promise<void> {
  const c = cv()
  const v = c && currentView(c)
  const target = v?.t === 's' ? v.sid : [...terms.keys()].find(id => terms.get(id)?.live && terms.get(id)?.mounted)
  const s = target ? sess(target) : undefined
  const t = target ? terms.get(target) : undefined
  if (!s || !t?.live || !t.run) { void alert(tr('No running terminal'), tr('Focus a running shell or agent session first.'), ['OK']); return }
  const from = rootById(rootId)?.project.id
  if (from && from !== s.project) {
    const r = await alert(tr('Insert into “{name}”?', { name: s.name }), tr('The path belongs to {project} but “{name}” runs in {other}:', { project: rootById(rootId)?.project.name ?? '', name: s.name, other: proj(s.project)?.name ?? '' }) + `\n\n${tildify(abs)}`, [tr('Insert'), tr('Cancel')])
    if (r !== 0) return
  }
  const quoted = /^[\w@%+=:,./-]+$/.test(abs) ? abs : `'${abs.replace(/'/g, `'\\''`)}'`
  send('w', { id: t.run, d: quoted + ' ' })
  t.focus()
}

export const explorer = new Explorer()
