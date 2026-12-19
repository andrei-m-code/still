// Files: one stable tree that follows deliberate focus, or stays pinned.

import { newSession, openView } from './actions'
import { boot, rpc, send } from './bridge'
import { dragFrom, viewLabel } from './canvas'
import { gitMarks } from './changes'
import { activeView, focusedGroup, locate, vkey } from './layout'
import { type ExplorerState, type View, basename, cv, invalidate, proj, rootById, save, sess, tildify, ws } from './store'
import { terms } from './term'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup } from './ui'
import { absPath, copyPath, dropDoc } from './views'

interface Entry { n: string; d: boolean; l?: boolean; ig?: boolean; out?: boolean }

/** Which root the explorer shows, and why. */
export function resolveRoot(): { rootId: string | null; why: string; pinned: boolean } {
  const c = cv()
  if (!c) return { rootId: null, why: '', pinned: false }
  if (c.pin && (rootById(c.pin) || c.pin === '~')) return { rootId: c.pin, why: 'Pinned', pinned: true }
  const v = activeView(focusedGroup(c))
  if (v) {
    const rid = v.t === 's' ? sess(v.sid)?.root : v.root
    if (rid && rootById(rid)) return { rootId: rid, why: `Following ${viewLabel(v).label}`, pinned: false }
  }
  if (c.lastRoot && rootById(c.lastRoot)) return { rootId: c.lastRoot, why: 'Last used here', pinned: false }
  const p = c.project ? proj(c.project) : undefined
  const r = p?.roots[0] ?? ws.projects[0]?.roots[0]
  return { rootId: r?.id ?? null, why: '', pinned: false }
}

const rootPath = (id: string): string | undefined => (id === '~' ? boot.home : rootById(id)?.root.path)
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
  private collapser = ibtn('collapse', 'Collapse All', () => { this.state().open = []; save(); this.renderTree() })
  private tree = h('div', { class: 'tree', role: 'tree' })
  private shown: string | null = null
  private timer = 0
  private gen = 0
  private cache = new Map<string, Entry[]>()
  private claude = false
  private userRes = false

  constructor() {
    this.el = h('div', { class: 'explorer' }, this.head, this.crumb, this.tree)
  }

  private state(): ExplorerState {
    const c = cv()
    const k = `${c?.id}:${this.shown}`
    return (ws.explorer[k] ??= { open: [] })
  }

  update(): void {
    const { rootId, why, pinned } = resolveRoot()
    this.renderHead(rootId, why, pinned)
    if (rootId !== this.shown) {
      clearTimeout(this.timer)
      this.tree.classList.add('stale')
      this.timer = window.setTimeout(() => this.swap(rootId), this.shown ? 120 : 0)
    } else this.renderTree()
  }

  refresh(): void {
    if (!this.shown) return
    this.cache.clear()
    void this.load()
  }

  private swap(rootId: string | null): void {
    this.shown = rootId
    this.cache.clear()
    this.tree.classList.remove('stale')
    void this.load()
  }

  private renderHead(rootId: string | null, why: string, pinned: boolean): void {
    const c = cv()
    if (!rootId || !c) {
      this.head.replaceChildren(h('span', { class: 'rootname dim' }, 'No folder'))
      this.crumb.replaceChildren()
      return
    }
    const r = rootById(rootId)?.root
    const picker = h('button', { class: 'tbtn', style: { paddingLeft: '0', minWidth: '0', flex: '1', justifyContent: 'flex-start' }, title: r ? tildify(r.path) : '~',
      onclick: (e: MouseEvent) => menuAt(e.currentTarget as Element, this.pickerMenu(rootId, pinned)) },
      h('span', { class: 'rootname ell' }, rootName(rootId)),
      r?.git?.branch ? h('span', { class: 'branch' }, h('span', null, r.git.branch)) : null,
      icon('down', 'dim'))
    this.head.replaceChildren(
      picker,
      ibtn('sparkle', this.claude ? 'Show all files' : 'Show Claude resources', () => { this.claude = !this.claude; this.update(); this.renderTree() }, 'accent' + (this.claude ? ' on' : '')),
      this.collapser,
      ibtn('pin', pinned ? 'Unpin (follow the active pane)' : `Pin to ${rootName(rootId)}`, () => this.togglePin(rootId), 'accent' + (pinned ? ' on' : '')),
      ibtn('more', 'View options', e => menuAt(e.currentTarget as Element, [
        { label: 'Show Hidden Files', checked: ws.settings.showHidden, run: () => { ws.settings.showHidden = !ws.settings.showHidden; save(); this.renderTree() } },
        { label: 'Show Ignored Files', checked: ws.settings.showIgnored, run: () => { ws.settings.showIgnored = !ws.settings.showIgnored; save(); this.renderTree() } },
        { sep: true },
        { label: 'Refresh', run: () => this.refresh() },
        { label: 'Reveal in Finder', run: () => rpc('reveal', { path: rootPath(rootId) }) },
      ])),
    )
    this.crumb.replaceChildren(h('span', { class: 'ell' }, pinned ? `Pinned · ${rootName(rootId)}` : why))
  }

  private pickerMenu(rootId: string, pinned: boolean): MenuItem[] {
    const c = cv()!
    const items: MenuItem[] = [
      { label: 'Follow Active Pane', checked: !pinned, run: () => { c.pin = null; save(); this.update() } },
      { label: `Pin ${rootName(rootId)}`, checked: pinned, run: () => this.togglePin(rootId) },
      { sep: true }, { label: 'Project Roots', header: true },
    ]
    for (const p of ws.projects) for (const r of p.roots) items.push({ label: r.name + (r.git?.branch ? `  ·  ${r.git.branch}` : ''), checked: r.id === rootId, run: () => { c.pin = r.id; save(); this.update() } })
    items.push({ label: 'Home (~)', checked: rootId === '~', run: () => { c.pin = '~'; save(); this.update() } })
    return items
  }

  private togglePin(rootId: string): void {
    const c = cv()
    if (!c) return
    c.pin = c.pin ? null : rootId
    save()
    this.update()
    invalidate('changes')
  }

  private async list(dir: string): Promise<Entry[]> {
    const hit = this.cache.get(dir)
    if (hit) return hit
    const r = this.shown ? rootById(this.shown)?.root : undefined
    const entries = await rpc<Entry[]>('fs.list', { path: dir, top: r?.git ? r.path : null }).catch(() => [])
    this.cache.set(dir, entries)
    return entries
  }

  private async load(): Promise<void> {
    const g = ++this.gen
    if (!this.shown) { this.tree.replaceChildren(h('div', { class: 'empty-side' }, 'Open a folder to browse its files.')); return }
    const base = rootPath(this.shown)
    if (!base) return
    const st = await rpc<any>('fs.stat', { path: base }).catch(() => null)
    if (g !== this.gen) return
    if (!st?.exists) {
      this.tree.replaceChildren(h('div', { class: 'empty-side' }, h('b', null, 'This folder is missing. '), `${tildify(base)} was moved, deleted or unmounted.`,
        h('div', { style: { marginTop: '10px', display: 'flex', gap: '6px' } }, h('button', { class: 'btn', onclick: () => this.refresh() }, 'Retry'))))
      return
    }
    const open = this.state().open
    await Promise.all([base, ...open.map(o => `${base}/${o}`)].map(d => this.list(d)))
    if (g !== this.gen) return
    this.renderTree()
  }

  private renderTree(): void {
    this.collapser.hidden = this.claude || !this.shown || !this.state().open.length
    if (!this.shown) return
    if (this.claude) { void this.renderClaude(); return }
    const base = rootPath(this.shown)
    if (!base) return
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
          style: { paddingLeft: 6 + depth * 12 + 'px' }, role: 'treeitem', title: e.out ? 'Link to a location outside this folder' : path,
        },
          e.d ? icon('chev', 'tw') : h('span', { style: { width: '12px', flex: 'none' } }),
          icon(e.d ? 'folder' : 'file', 'ic'),
          h('span', { class: 'nm' }, e.n),
          e.l ? h('span', { class: 'lk' }, '↗') : null,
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
    if (!rows.length && this.cache.size) rows.push(h('div', { class: 'empty-side' }, 'This folder is empty.'))
    this.tree.replaceChildren(...rows)
  }

  private async select(path: string, e: Entry): Promise<void> {
    const st = this.state()
    st.sel = path
    if (e.d) {
      if (e.out) {
        const r = await alert('This link points outside the folder', `“${e.n}” leads to a location outside ${rootName(this.shown!)}. Still doesn’t browse it from here. Open it as its own project to explore it.`, ['OK'])
        void r
        return
      }
      const i = st.open.indexOf(path)
      if (i >= 0) st.open.splice(i, 1)
      else {
        st.open.push(path)
        await this.list(`${rootPath(this.shown!)}/${path}`)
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
        { label: 'Open', run: () => openPreview({ t: 'f', root, path }, true) },
        { label: 'Open to the Right', run: () => { const c = cv(); if (c) openView({ t: 'f', root, path }, 'here', { gid: c.focus, side: 'right' }) } },
        { sep: true },
      )
    }
    const dir = e.d ? abs : abs.slice(0, abs.lastIndexOf('/'))
    if (root !== '~') {
      items.push(
        { label: 'New Shell Here', run: () => newSession('shell', { rootId: root, cwd: dir }) },
        { label: 'New Claude Here', run: () => newSession('claude', { rootId: root, cwd: dir }) },
        { sep: true },
      )
    }
    items.push(
      { label: 'Insert Path in Terminal', run: () => insertPath(root, abs) },
      { label: 'Copy Path', run: () => copyPath(root, path) },
      { label: 'Copy Relative Path', run: () => copyPath(root, path, true) },
      { sep: true },
      { label: 'Reveal in Finder', run: () => rpc('reveal', { path: abs }) },
      { label: 'Open in Editor', run: () => rpc('open.file', { path: abs, app: ws.settings.editor }) },
    )
    return items
  }

  private async renderClaude(): Promise<void> {
    const base = this.shown ? rootPath(this.shown) : undefined
    if (!base) return
    const g = ++this.gen
    const list = await rpc<{ path: string; kind: string; scope: string }[]>('fs.claude', { path: base, user: this.userRes }).catch(() => [])
    if (g !== this.gen) return
    const out: HTMLElement[] = []
    const kinds = ['Instructions', 'Skill', 'Agent', 'Command', 'Settings', 'MCP servers']
    for (const k of kinds) {
      const items = list.filter(x => x.kind === k)
      if (!items.length) continue
      out.push(h('div', { class: 'sec' }, k === 'Skill' ? 'Skills' : k === 'Agent' ? 'Agents' : k === 'Command' ? 'Commands' : k))
      for (const it of items) {
        const inHome = it.scope === 'user'
        const rootId = inHome ? '~' : this.shown!
        const rel = inHome ? it.path.slice(boot.home.length + 1) : it.path.slice(base.length + 1)
        const name = k === 'Skill' ? basename(it.path.slice(0, it.path.lastIndexOf('/'))) : basename(it.path)
        const row = h('div', { class: 'tr', style: { paddingLeft: '10px' }, title: tildify(it.path) },
          icon(k === 'Skill' ? 'sparkle' : 'file', 'ic'), h('span', { class: 'nm' }, name),
          inHome ? h('span', { class: 'lk', style: { marginLeft: 'auto' } }, 'user') : null)
        row.addEventListener('click', () => openPreview({ t: 'f', root: rootId, path: rel }))
        row.addEventListener('dblclick', () => openPreview({ t: 'f', root: rootId, path: rel }, true))
        out.push(row)
      }
    }
    if (!out.length) out.push(h('div', { class: 'empty-side' }, 'No Claude instructions, skills, agents or settings in this folder.'))
    out.push(h('div', { class: 'empty-side', style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '14px 8px' } },
      h('button', { class: 'toggle' + (this.userRes ? ' on' : ''), role: 'switch', 'aria-checked': String(this.userRes), onclick: () => { this.userRes = !this.userRes; void this.renderClaude() } }),
      h('span', null, 'Include user-level resources (~/.claude)')))
    out.push(h('div', { class: 'empty-side', style: { paddingTop: '0' } }, 'Listed for inspection only. Nothing here is loaded or run by Still. Open a file in your editor to change it.'))
    this.tree.replaceChildren(...out)
  }
}

/** Types a quoted path into the focused terminal without pressing Enter. Asks first across projects. */
export async function insertPath(rootId: string, abs: string): Promise<void> {
  const c = cv()
  const v = c && activeView(focusedGroup(c))
  const target = v?.t === 's' ? v.sid : [...terms.keys()].find(id => terms.get(id)?.live && terms.get(id)?.mounted)
  const s = target ? sess(target) : undefined
  const t = target ? terms.get(target) : undefined
  if (!s || !t?.live || !t.run) { void alert('No running terminal', 'Focus a running shell or Claude session first.', ['OK']); return }
  const from = rootById(rootId)?.project.id
  if (from && from !== s.project) {
    const r = await alert(`Insert into “${s.name}”?`, `The path belongs to ${rootById(rootId)?.project.name} but “${s.name}” runs in ${proj(s.project)?.name}:\n\n${tildify(abs)}`, ['Insert', 'Cancel'])
    if (r !== 0) return
  }
  const quoted = /^[\w@%+=:,./-]+$/.test(abs) ? abs : `'${abs.replace(/'/g, `'\\''`)}'`
  send('w', { id: t.run, d: quoted + ' ' })
  t.focus()
}

export const explorer = new Explorer()
