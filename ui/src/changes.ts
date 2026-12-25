// Changes: Git status of the selected checkout, scoped like Files.

import { rpc } from './bridge'
import { dragFrom } from './canvas'
import { openPreview, resolveRoot } from './explorer'
import { basename, dirname, hostOf, invalidate, rootById, shown, tildify, touched, visibleProjects } from './store'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup, prompt, setKids, toast } from './ui'
import { absPath, copyPath, refreshDocs } from './views'

interface Item { path: string; orig?: string; x: string; y: string; kind: 'staged' | 'unstaged' | 'untracked' | 'conflict' }
/** `n`: how many files have something uncommitted. A file changed both in the index and on disk is two items. */
interface Status { branch: string; oid: string; upstream: boolean; ahead: number; behind: number; items: Item[]; n: number; error?: string; at: number }
interface Commit { hash: string; short: string; author: string; at: number; subject: string; local: boolean }
interface Log { key: string; commits: Commit[]; files: Map<string, { path: string; st: string }[]> }

const byRoot = new Map<string, Status>()
const reads = new Map<string, number>()

/** Reads a checkout's status, for the Changes panel and for the count beside its project. A read that a newer
 *  one of the same checkout overtook is dropped. */
async function readStatus(rootId: string): Promise<Status | null> {
  const r = rootById(rootId)?.root
  if (!r) return null
  const mine = (reads.get(rootId) ?? 0) + 1
  reads.set(rootId, mine)
  const res = await rpc<any>('git.status', { path: r.path, host: r.host }).catch((e: Error) => ({ error: e.message }))
  if (reads.get(rootId) !== mine) return null
  const before = byRoot.get(rootId)
  const none = { branch: '', oid: '', upstream: false, ahead: 0, behind: 0, items: [], n: 0 }
  const under = r.git?.top && r.path.startsWith(r.git.top + '/') ? r.path.slice(r.git.top.length + 1) + '/' : ''
  const st: Status = res.error ? { ...none, error: res.error, at: Date.now() } : { ...parse(res.raw, under), at: Date.now() }
  byRoot.set(rootId, st)
  if (st.branch && r.git && r.git.branch !== st.branch && st.branch !== '(detached)') { r.git.branch = st.branch; invalidate('sidebar', 'toolbar', 'headers') }
  if (JSON.stringify(st.items) !== JSON.stringify(before?.items ?? [])) { invalidate('explorer'); refreshDocs() }
  if (st.n !== (before?.n ?? 0)) invalidate('sidebar')
  return st
}

/** How many files a checkout has uncommitted, once it has been read. */
export const uncommitted = (rootId: string): number => byRoot.get(rootId)?.n ?? 0

/** Keeps the count of uncommitted files beside each project: reads the checkouts never read, those not read for
 *  `maxAge` ms and those an agent has just finished a turn in, one at a time. Nothing is read with the count hidden. */
let scanning = false
export async function scanChanges(maxAge = Infinity): Promise<void> {
  if (!shown('git.changes')) { touched.clear(); return }
  if (scanning) return
  scanning = true
  try {
    for (const p of visibleProjects()) for (const r of p.roots) {
      if (!r.git) continue
      const st = byRoot.get(r.id), age = st ? Date.now() - st.at : Infinity
      if (touched.delete(r.id) ? age > 1500 : !st || age > maxAge) await readStatus(r.id)
    }
  } finally { scanning = false }
}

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

/** Git names files from the top of the repository. `under` is where the shown folder lies in it, with a slash
 *  at its end: only the folder's own files are kept, named from the folder, as every Git action here names them. */
function parse(raw: string, under = ''): Omit<Status, 'at'> {
  const out: Omit<Status, 'at'> = { branch: '', oid: '', upstream: false, ahead: 0, behind: 0, items: [], n: 0 }
  const f = raw.split('\0')
  for (let i = 0; i < f.length; i++) {
    const e = f[i]
    if (!e) continue
    if (e.startsWith('# branch.head ')) out.branch = e.slice(14)
    else if (e.startsWith('# branch.oid ')) out.oid = e.slice(13)
    else if (e.startsWith('# branch.upstream ')) out.upstream = true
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
  if (under) out.items = out.items.filter(i => i.path.startsWith(under)).map(i => ({ ...i, path: i.path.slice(under.length), orig: i.orig?.startsWith(under) ? i.orig.slice(under.length) : i.orig }))
  out.n = new Set(out.items.map(i => i.path)).size
  return out
}

/** How long ago, briefly: 5m, 3h, 2d, then the date. */
function ago(sec: number): string {
  const d = Date.now() / 1000 - sec
  if (d < 3600) return Math.max(1, Math.round(d / 60)) + 'm'
  if (d < 86400) return Math.round(d / 3600) + 'h'
  if (d < 86400 * 14) return Math.round(d / 86400) + 'd'
  return new Date(sec * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

class Changes {
  private headEl = h('div')
  private listEl = h('div')
  private msg = h('textarea', { class: 'ch-msg', rows: '1', placeholder: 'Commit message', spellcheck: 'true', 'aria-label': 'Commit message' }) as HTMLTextAreaElement
  private commitBtn = h('button', { class: 'btn primary', onclick: () => void this.commit() }, 'Commit') as HTMLButtonElement
  private moreBtn = h('button', { class: 'btn', title: 'More', 'aria-label': 'More commit actions', onclick: () => void this.commitMenu() }, icon('chev'))
  private boxEl = h('div', { class: 'ch-commit', hidden: true }, this.msg, h('div', { class: 'ch-commit-row' }, this.commitBtn, this.moreBtn))
  el = h('div', { class: 'changes' }, this.headEl, this.boxEl, this.listEl)
  private shown: string | null = null
  private timer = 0
  private busy = ''
  private amend = false
  private collapsed = new Set<string>()
  private drafts = new Map<string, string>()
  private logs = new Map<string, Log>()
  private open = new Set<string>()

  constructor() {
    this.msg.addEventListener('input', () => { this.grow(); if (this.shown) this.drafts.set(this.shown, this.msg.value); this.paintBox() })
    this.msg.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void this.commit() }
    })
  }

  async update(force: boolean): Promise<void> {
    const { rootId } = resolveRoot()
    const changedRoot = rootId !== this.shown
    this.shown = rootId
    clearTimeout(this.timer)
    if (changedRoot) { this.msg.value = (rootId && this.drafts.get(rootId)) || ''; this.amend = false; this.grow(); this.render() }
    const fresh = rootId && byRoot.get(rootId)
    if (rootId && (force || changedRoot || !fresh || Date.now() - fresh.at > 2500)) await this.fetch(rootId)
    this.render()
    if (document.hasFocus()) this.timer = window.setTimeout(() => { if (this.el.isConnected) void this.update(false) }, 4000)
  }

  private async fetch(rootId: string): Promise<void> {
    const st = await readStatus(rootId), r = rootById(rootId)?.root
    if (!st || !r) return
    // History follows the tip and what is pushed.
    const key = `${st.oid}:${st.ahead}:${st.behind}`
    if (!st.error && this.logs.get(rootId)?.key !== key) void this.history(rootId, r.path, key)
  }

  private async history(rootId: string, path: string, key: string): Promise<void> {
    const res = await rpc<any>('git.act', { root: path, op: 'log', max: 40, host: hostOf(rootId) }).catch(() => null)
    if (!res || res.error) return
    const local = new Set<string>(String(res.ahead ?? '').split('\n').filter(Boolean))
    const commits: Commit[] = String(res.text).split('\n').filter(Boolean).map(l => {
      const [hash, short, author, at, ...rest] = l.split('\t')
      return { hash, short, author, at: +at, subject: rest.join('\t'), local: local.has(hash) }
    })
    this.logs.set(rootId, { key, commits, files: this.logs.get(rootId)?.files ?? new Map() })
    if (this.shown === rootId) this.render()
  }

  /** Runs a Git action on the shown checkout, says what went wrong, and reads the status again. */
  private async act(op: string, args: Record<string, unknown> = {}, busy = ''): Promise<boolean> {
    const rootId = this.shown, r = rootId ? rootById(rootId)?.root : undefined
    if (!r || this.busy) return false
    this.busy = busy || op
    this.render()
    const res = await rpc<any>('git.act', { root: r.path, op, ...args, host: r.host }).catch((e: Error) => ({ error: e.message }))
    this.busy = ''
    if (res.error) void alert('Git couldn’t finish', String(res.error).slice(0, 1200))
    await this.update(true)
    return !res.error
  }

  private grow(): void {
    this.msg.style.height = 'auto'
    this.msg.style.height = Math.min(160, Math.max(28, this.msg.scrollHeight)) + 'px'
  }

  private paintBox(): void {
    const st = this.shown ? byRoot.get(this.shown) : undefined
    const staged = st?.items.some(i => i.kind === 'staged') ?? false, any = !!st?.items.length
    this.boxEl.hidden = !st || !!st.error
    const label = this.busy === 'commit' ? 'Committing…' : this.amend ? 'Amend Commit' : staged || !any ? 'Commit' : 'Commit All'
    if (this.commitBtn.textContent !== label) this.commitBtn.textContent = label
    this.commitBtn.title = staged ? 'Commit what is staged  ⌘↩' : 'Stage everything and commit  ⌘↩'
    this.commitBtn.disabled = !!this.busy || !this.msg.value.trim() || (!any && !this.amend)
    this.msg.placeholder = this.amend ? 'Message for the amended commit' : `Message${st?.branch && st.branch !== '(detached)' ? ` for ${st.branch}` : ''}`
  }

  private async commit(): Promise<void> {
    const st = this.shown ? byRoot.get(this.shown) : undefined
    const message = this.msg.value.trim()
    if (!st || !message || this.busy) return
    const staged = st.items.some(i => i.kind === 'staged')
    if (!staged && !st.items.length && !this.amend) return
    if (st.items.some(i => i.kind === 'conflict')) { void alert('Resolve the conflicts first', 'Stage each conflicted file once it is fixed, then commit.'); return }
    const rootId = this.shown!
    if (await this.act('commit', { message, all: !staged && !this.amend, amend: this.amend }, 'commit')) {
      this.msg.value = ''
      this.drafts.delete(rootId)
      this.amend = false
      this.grow()
      this.paintBox()
    }
  }

  private async commitMenu(): Promise<void> {
    const rootId = this.shown, r = rootId ? rootById(rootId)?.root : undefined
    const log = rootId ? this.logs.get(rootId) : undefined
    const last = log?.commits[0]
    void menuAt(this.moreBtn, [
      { label: 'Amend Last Commit', checked: this.amend, disabled: !last, run: async () => {
        this.amend = !this.amend
        if (this.amend && !this.msg.value.trim() && r) {
          const m = await rpc<any>('git.act', { root: r.path, op: 'message', host: r.host }).catch(() => null)
          if (m?.text) { this.msg.value = String(m.text).trim(); this.grow() }
        }
        this.paintBox()
        this.msg.focus()
      } },
      { label: 'Undo Last Commit', disabled: !last || !last.local, run: async () => {
        if (await alert(`Undo “${last!.subject}”?`, 'The commit is removed and its changes stay staged.', ['Undo Commit', 'Cancel']) === 0) void this.act('undo')
      } },
    ])
  }

  private async sync(st: Status): Promise<void> {
    if (st.behind && !(await this.act('pull', {}, 'Pulling…'))) return
    if (st.ahead || !st.upstream) { if (await this.act('push', {}, 'Pushing…')) toast('Pushed') }
    else if (st.behind) toast('Pulled')
  }

  private async branchMenu(at: HTMLElement, st: Status): Promise<void> {
    const r = this.shown ? rootById(this.shown)?.root : undefined
    if (!r) return
    const res = await rpc<any>('git.act', { root: r.path, op: 'branches', host: r.host }).catch(() => ({ text: '' }))
    const local: string[] = [], remote: string[] = []
    for (const l of String(res.text ?? '').split('\n')) {
      const ref = l.split('\t')[0]
      if (ref.startsWith('refs/heads/')) local.push(ref.slice(11))
      else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) remote.push(ref.slice(13))
    }
    // A remote branch with no local one yet: switching to it by name starts one that tracks it.
    const only = [...new Set(remote.map(x => x.slice(x.indexOf('/') + 1)))].filter(x => !local.includes(x))
    const to = (name: string): MenuItem => ({ label: name, checked: name === st.branch, run: () => { if (name !== st.branch) void this.act('switch', { name }, 'Switching…') } })
    void menuAt(at, [
      { label: 'New Branch…', run: async () => {
        const v = await prompt('New Branch', `Starts at ${st.branch === '(detached)' ? 'the current commit' : st.branch} and switches to it. Your changes come along.`, [{ label: 'Name', value: '' }], 'Create')
        const name = v?.[0]?.trim().replace(/\s+/g, '-')
        if (name) void this.act('branch', { name }, 'Switching…')
      } },
      { sep: true },
      ...local.slice(0, 30).map(to),
      ...(only.length ? [{ label: 'Remote Branches', sub: only.slice(0, 40).map(to) } as MenuItem] : []),
      { sep: true },
      { label: 'Fetch', run: async () => { if (await this.act('fetch', {}, 'Fetching…')) toast('Fetched') } },
      { label: st.behind ? `Pull ${st.behind} Commit${st.behind > 1 ? 's' : ''}` : 'Pull', disabled: !st.upstream, run: async () => { if (await this.act('pull', {}, 'Pulling…')) toast('Pulled') } },
      { label: !st.upstream ? 'Publish Branch' : st.ahead ? `Push ${st.ahead} Commit${st.ahead > 1 ? 's' : ''}` : 'Push', disabled: st.branch === '(detached)', run: async () => { if (await this.act('push', {}, 'Pushing…')) toast('Pushed') } },
    ])
  }

  private async discard(items: Item[]): Promise<void> {
    if (!items.length) return
    const fresh = items.filter(i => i.kind === 'untracked'), tracked = items.filter(i => i.kind !== 'untracked')
    const one = items.length === 1 ? `“${basename(items[0].path)}”` : `${items.length} files`
    const title = !tracked.length ? `Delete ${one}?` : `Discard changes to ${one}?`
    const body = fresh.length && tracked.length ? `${fresh.length} untracked file${fresh.length > 1 ? 's are' : ' is'} deleted. This can’t be undone.`
      : fresh.length ? 'Untracked files aren’t in Git, so this can’t be undone.' : 'This can’t be undone.'
    if (await alert(title, body, [tracked.length ? 'Discard' : 'Delete', 'Cancel'], 0) !== 0) return
    void this.act('discard', { paths: tracked.map(i => i.path), untracked: fresh.map(i => i.path) })
  }

  private render(): void {
    const rootId = this.shown
    const r = rootId ? rootById(rootId)?.root : undefined
    if (!rootId || !r) { this.boxEl.hidden = true; this.headEl.replaceChildren(); this.listEl.replaceChildren(h('div', { class: 'empty-side' }, 'Open a folder to see its changes.')); return }
    const st = byRoot.get(rootId)
    const branch = st?.branch ? h('button', { class: 'branch pick', title: 'Switch branch, fetch, pull or push' }, icon('branch'), h('span', null, st.branch === '(detached)' ? 'detached' : st.branch), icon('chev')) : null
    branch?.addEventListener('click', () => void this.branchMenu(branch, st!))
    const publish = st && !st.error && !st.upstream && st.branch && st.branch !== '(detached)' && !!st.oid && st.oid !== '(initial)'
    const syncLabel = st && (st.ahead || st.behind) ? `${st.ahead ? '↑' + st.ahead : ''}${st.ahead && st.behind ? ' ' : ''}${st.behind ? '↓' + st.behind : ''}` : publish ? 'Publish' : ''
    const syncTitle = st?.behind && st.ahead ? `Pull ${st.behind}, then push ${st.ahead}` : st?.behind ? `Pull ${st.behind} commit${st.behind > 1 ? 's' : ''}` : st?.ahead ? `Push ${st.ahead} commit${st.ahead > 1 ? 's' : ''}` : 'Push this branch to the remote'
    const busyNote = this.busy && this.busy.endsWith('…') ? this.busy : ''
    // Drawn again every few seconds while Still is in front: what hasn't changed stays as it is.
    setKids(this.headEl, [h('div', { class: 'ex-head' },
      h('span', { class: 'rootname ell', title: tildify(r.path) }, r.name),
      branch,
      h('span', { class: 'grow' }),
      busyNote ? h('span', { class: 'dim ch-busy' }, busyNote)
        : syncLabel ? h('button', { class: 'badge num ch-sync', title: syncTitle, onclick: () => void this.sync(st!) }, syncLabel) : null,
      ibtn('refresh', 'Refresh', () => this.update(true))),
      h('div', { class: 'ex-crumb' }, h('span', { class: 'ell' }, r.git?.worktree ? 'Worktree checkout' : tildify(r.path)))])
    this.paintBox()
    if (!st) { this.listEl.replaceChildren(); return }
    if (st.error) {
      const msg = /not a git repository/i.test(st.error) ? 'This folder is not a Git repository.' : st.error
      setKids(this.listEl, [h('div', { class: 'empty-side' }, msg)])
      return
    }
    const groups: [Item['kind'], string][] = [['conflict', 'Conflicts'], ['staged', 'Staged'], ['unstaged', 'Changes'], ['untracked', 'Untracked']]
    const out: HTMLElement[] = []
    const fold = (key: string, label: string, count: number | string, ...btns: (HTMLElement | null)[]) => {
      const closed = this.collapsed.has(key)
      out.push(h('div', { class: 'sec ch-sec', onclick: () => { closed ? this.collapsed.delete(key) : this.collapsed.add(key); this.render() } },
        h('span', { class: 'grow' }, label), ...btns, h('span', { class: 'badge' }, count)))
      return !closed
    }
    const stop = (f: () => void) => (e?: Event) => { e?.stopPropagation(); f() }
    if (!st.items.length) out.push(h('div', { class: 'empty-side' }, 'No changes.'))
    for (const [kind, label] of groups) {
      const items = st.items.filter(i => i.kind === kind)
      if (!items.length) continue
      const paths = items.map(i => i.path)
      const btns = kind === 'staged' ? [ibtn('minus', 'Unstage All', stop(() => void this.act('unstage', { paths })))]
        : kind === 'conflict' ? []
        : [ibtn('undo', kind === 'untracked' ? 'Delete All' : 'Discard All', stop(() => void this.discard(items))), ibtn('plus', 'Stage All', stop(() => void this.act('stage', { paths })))]
      if (!fold(kind, label, items.length, ...btns)) continue
      for (const it of items) out.push(this.row(rootId, it))
    }
    const log = this.logs.get(rootId)
    if (log?.commits.length && fold('history', 'History', log.commits.length >= 40 ? '40+' : log.commits.length)) {
      for (const c of log.commits) out.push(...this.commitRows(rootId, r.path, log, c))
    }
    setKids(this.listEl, out)
  }

  private commitRows(rootId: string, rootPath: string, log: Log, c: Commit): HTMLElement[] {
    const open = this.open.has(c.hash)
    const when = new Date(c.at * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    const row = h('div', { class: 'ch-row ch-commit-item' + (open ? ' open' : ''), title: `${c.subject}\n${c.short} · ${c.author} · ${when}${c.local ? '\nNot pushed yet' : ''}` },
      icon('chev', 'tw'),
      h('span', { class: 'p' }, c.subject),
      c.local ? h('span', { class: 'ch-local', title: 'Not pushed yet' }, '↑') : null,
      h('span', { class: 'ch-when num' }, ago(c.at)))
    row.addEventListener('click', async () => {
      if (open) { this.open.delete(c.hash); this.render(); return }
      this.open.add(c.hash)
      if (!log.files.has(c.hash)) {
        const res = await rpc<any>('git.act', { root: rootPath, op: 'files', name: c.hash, host: hostOf(rootId) }).catch(() => null)
        log.files.set(c.hash, String(res?.text ?? '').split('\n').filter(Boolean).map(l => { const f = l.split('\t'); return { st: f[0][0], path: f[f.length - 1] } }))
      }
      this.render()
    })
    row.addEventListener('contextmenu', e => {
      e.preventDefault()
      void popup([
        { label: 'Copy Commit Hash', run: () => void navigator.clipboard.writeText(c.hash) },
        { label: 'Copy Message', run: () => void navigator.clipboard.writeText(c.subject) },
      ], e.clientX, e.clientY)
    })
    if (!open) return [row]
    const files = log.files.get(c.hash) ?? []
    return [row, ...files.map(f => {
      const view = { t: 'd' as const, root: rootId, path: f.path, kind: c.hash }
      const dir = dirname(f.path)
      const fr = h('div', { class: 'ch-row ch-file', title: f.path },
        h('span', { class: 'gs ' + f.st }, f.st),
        h('span', { class: 'p' }, basename(f.path), dir ? h('span', { class: 'd' }, '  ' + dir) : null))
      fr.addEventListener('pointerdown', e => { if (e.button === 0) dragFrom(e, () => ({ view, label: basename(f.path), icon: 'diff' }), () => openPreview(view)) })
      fr.addEventListener('dblclick', () => openPreview(view, true))
      return fr
    }), ...(files.length ? [] : [h('div', { class: 'ch-row ch-file dim' }, 'No files changed.')])]
  }

  private row(rootId: string, it: Item): HTMLElement {
    const letter = it.kind === 'untracked' ? 'U' : it.kind === 'conflict' ? '!' : it.kind === 'staged' ? it.x : it.y
    const cls = it.kind === 'untracked' ? 'U?' : it.kind === 'conflict' ? 'C' : letter
    const kind = it.kind === 'conflict' ? 'unstaged' : it.kind
    const dir = dirname(it.path)
    const view = { t: 'd' as const, root: rootId, path: it.path, kind }
    const stage = () => void this.act('stage', { paths: [it.path] })
    const unstage = () => void this.act('unstage', { paths: [it.path] })
    const stop = (f: () => void) => (e?: Event) => { e?.stopPropagation(); f() }
    const acts = it.kind === 'staged' ? [ibtn('minus', 'Unstage', stop(unstage))]
      : it.kind === 'conflict' ? [ibtn('plus', 'Mark as Resolved', stop(stage))]
      : [ibtn('undo', it.kind === 'untracked' ? 'Delete' : 'Discard Changes', stop(() => void this.discard([it]))), ibtn('plus', 'Stage', stop(stage))]
    const row = h('div', { class: 'ch-row', title: it.orig ? `${it.orig} → ${it.path}` : it.path },
      h('span', { class: 'gs ' + cls }, letter),
      h('span', { class: 'p' }, basename(it.path), dir ? h('span', { class: 'd' }, '  ' + dir) : null),
      h('span', { class: 'ch-acts' }, ...acts))
    for (const b of row.querySelectorAll('.ibtn')) b.addEventListener('pointerdown', e => e.stopPropagation())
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
        it.kind === 'staged' ? { label: 'Unstage', run: unstage } : { label: it.kind === 'conflict' ? 'Mark as Resolved' : 'Stage', run: stage },
        ...(it.kind === 'staged' || it.kind === 'conflict' ? [] : [{ label: it.kind === 'untracked' ? 'Delete…' : 'Discard Changes…', run: () => void this.discard([it]) }]),
        { sep: true },
        { label: 'Copy Path', run: () => copyPath(rootId, it.path) },
        { label: 'Copy Relative Path', run: () => copyPath(rootId, it.path, true) },
        ...(hostOf(rootId) ? [] : [{ label: 'Reveal in Finder', run: () => rpc('reveal', { path: absPath(rootId, it.path) }) }]),
      ]
      void popup(items, e.clientX, e.clientY)
    })
    return row
  }
}

export const changes = new Changes()
