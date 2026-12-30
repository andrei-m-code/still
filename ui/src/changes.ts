// Changes: Git status of the selected checkout, scoped like Files.

import { rpc, pc } from './bridge'
import { dragFrom } from './canvas'
import { openPreview, readerFaces, resolveRoot } from './explorer'
import { prettyKey } from './keymap'
import { type Item, type Porcelain, parse } from './porcelain'
import { type Root, basename, dirname, hostOf, invalidate, rootById, shown, tildify, touched, visibleProjects } from './store'
import { type MenuItem, alert, h, ibtn, icon, menuAt, popup, prompt, setKids, toast } from './ui'
import { absPath, copyPath, refreshDocs } from './views'
import { locale } from './lang'
import { tr } from './words'

/** `raw`: what Git said, as it said it. */
interface Status extends Porcelain { error?: string; at: number; raw?: string }
interface Commit { hash: string; short: string; author: string; at: number; subject: string; local: boolean }
interface Log { key: string; commits: Commit[]; files: Map<string, { path: string; st: string }[]> }

const byRoot = new Map<string, Status>()
const reads = new Map<string, number>()

/** Reads a checkout's status, for the Changes panel and for the count beside its project. A read that a newer
 *  one of the same checkout overtook is dropped. */
/** Where in its repository a folder lies, with a slash at the end: nothing when it is the whole of it. */
export const insideRepo = (r: Root): string => r.git?.top && r.path.startsWith(r.git.top + '/') ? r.path.slice(r.git.top.length + 1) + '/' : ''

export async function readStatus(rootId: string): Promise<Status | null> {
  const r = rootById(rootId)?.root
  if (!r) return null
  const mine = (reads.get(rootId) ?? 0) + 1
  reads.set(rootId, mine)
  const res = await rpc<any>('git.status', { path: r.path, host: r.host }).catch((e: Error) => ({ error: e.message }))
  if (reads.get(rootId) !== mine) return null
  const before = byRoot.get(rootId)
  const none = { branch: '', oid: '', upstream: false, ahead: 0, behind: 0, items: [], n: 0 }
  const under = insideRepo(r)
  const st: Status = res.error ? { ...none, error: res.error, at: Date.now() } : { ...parse(res.raw, under), raw: res.raw, at: Date.now() }
  byRoot.set(rootId, st)
  if (st.branch && r.git && r.git.branch !== st.branch && st.branch !== '(detached)') { r.git.branch = st.branch; invalidate('sidebar', 'toolbar', 'headers') }
  // The same words are the same files in the same states, on the same commit: nothing that shows them reads again.
  if (st.raw !== before?.raw) { invalidate('explorer'); refreshDocs() }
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
    if (!m.has(it.path) || it.kind === 'unstaged') m.set(it.path, letter)
  }
  return m
}

/** How long ago, briefly: 5m, 3h, 2d, then the date. */
function ago(sec: number): string {
  const d = Date.now() / 1000 - sec
  if (d < 3600) return tr('{n}m', { n: Math.max(1, Math.round(d / 60)) })
  if (d < 86400) return tr('{n}h', { n: Math.round(d / 3600) })
  if (d < 86400 * 14) return tr('{n}d', { n: Math.round(d / 86400) })
  return new Date(sec * 1000).toLocaleDateString(locale(), { month: 'short', day: 'numeric' })
}

class Changes {
  private headEl = h('div')
  private listEl = h('div')
  private msg = h('textarea', { class: 'ch-msg', rows: '1', spellcheck: 'true' }) as HTMLTextAreaElement
  private commitBtn = h('button', { class: 'btn primary', onclick: () => void this.commit() }) as HTMLButtonElement
  private moreBtn = h('button', { class: 'btn', onclick: () => void this.commitMenu() }, icon('chev'))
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
    if (res.error) void alert(tr('Git couldn’t finish'), String(res.error).slice(0, 1200))
    await this.update(true)
    return !res.error
  }

  /** Someone moved: the faces on the rows follow, and nothing is read again. */
  repaint(): void { if (this.el.isConnected) this.render() }

  private grow(): void {
    this.msg.style.height = 'auto'
    this.msg.style.height = Math.min(160, Math.max(28, this.msg.scrollHeight)) + 'px'
  }

  private paintBox(): void {
    const st = this.shown ? byRoot.get(this.shown) : undefined
    const staged = st?.items.some(i => i.kind === 'staged') ?? false, any = !!st?.items.length
    this.boxEl.hidden = !st || !!st.error
    const label = this.busy === 'commit' ? tr('Committing…') : this.amend ? tr('Amend Commit') : staged || !any ? tr('Commit') : tr('Commit All')
    if (this.commitBtn.textContent !== label) this.commitBtn.textContent = label
    this.commitBtn.title = `${staged ? tr('Commit what is staged') : tr('Stage everything and commit')}  ${prettyKey(pc ? 'Ctrl+Enter' : 'Cmd+Enter')}`
    this.commitBtn.disabled = !!this.busy || !this.msg.value.trim() || (!any && !this.amend)
    this.msg.placeholder = this.amend ? tr('Message for the amended commit') : st?.branch && st.branch !== '(detached)' ? tr('Message for {branch}', { branch: st.branch }) : tr('Message')
    this.msg.setAttribute('aria-label', tr('Commit message'))
    this.moreBtn.title = tr('More commit actions')
  }

  private async commit(): Promise<void> {
    const st = this.shown ? byRoot.get(this.shown) : undefined
    const message = this.msg.value.trim()
    if (!st || !message || this.busy) return
    const staged = st.items.some(i => i.kind === 'staged')
    if (!staged && !st.items.length && !this.amend) return
    if (st.items.some(i => i.kind === 'conflict')) { void alert(tr('Resolve the conflicts first'), tr('Stage each conflicted file once it is fixed, then commit.')); return }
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
      { label: tr('Amend Last Commit'), checked: this.amend, disabled: !last, run: async () => {
        this.amend = !this.amend
        if (this.amend && !this.msg.value.trim() && r) {
          const m = await rpc<any>('git.act', { root: r.path, op: 'message', host: r.host }).catch(() => null)
          if (m?.text) { this.msg.value = String(m.text).trim(); this.grow() }
        }
        this.paintBox()
        this.msg.focus()
      } },
      { label: tr('Undo Last Commit'), disabled: !last || !last.local, run: async () => {
        if (await alert(tr('Undo “{subject}”?', { subject: last!.subject }), tr('The commit is removed and its changes stay staged.'), [tr('Undo Commit'), tr('Cancel')]) === 0) void this.act('undo')
      } },
    ])
  }

  private async sync(st: Status): Promise<void> {
    if (st.behind && !(await this.act('pull', {}, tr('Pulling…')))) return
    if (st.ahead || !st.upstream) { if (await this.act('push', {}, tr('Pushing…'))) toast(tr('Pushed')) }
    else if (st.behind) toast(tr('Pulled'))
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
    const to = (name: string): MenuItem => ({ label: name, checked: name === st.branch, run: () => { if (name !== st.branch) void this.act('switch', { name }, tr('Switching…')) } })
    void menuAt(at, [
      { label: tr('New Branch…'), run: async () => {
        const v = await prompt(tr('New Branch'), st.branch === '(detached)' ? tr('Starts at the current commit and switches to it. Your changes come along.') : tr('Starts at {branch} and switches to it. Your changes come along.', { branch: st.branch }), [{ label: tr('Name'), value: '' }], tr('Create'))
        const name = v?.[0]?.trim().replace(/\s+/g, '-')
        if (name) void this.act('branch', { name }, tr('Switching…'))
      } },
      { sep: true },
      ...local.slice(0, 30).map(to),
      ...(only.length ? [{ label: tr('Remote Branches'), sub: only.slice(0, 40).map(to) } as MenuItem] : []),
      { sep: true },
      { label: tr('Fetch'), run: async () => { if (await this.act('fetch', {}, tr('Fetching…'))) toast(tr('Fetched')) } },
      { label: st.behind ? tr('Pull {n} {n#Commit|Commits}', { n: st.behind }) : tr('Pull'), disabled: !st.upstream, run: async () => { if (await this.act('pull', {}, tr('Pulling…'))) toast(tr('Pulled')) } },
      { label: !st.upstream ? tr('Publish Branch') : st.ahead ? tr('Push {n} {n#Commit|Commits}', { n: st.ahead }) : tr('Push'), disabled: st.branch === '(detached)', run: async () => { if (await this.act('push', {}, tr('Pushing…'))) toast(tr('Pushed')) } },
    ])
  }

  private async discard(items: Item[]): Promise<void> {
    if (!items.length) return
    const fresh = items.filter(i => i.kind === 'untracked'), tracked = items.filter(i => i.kind !== 'untracked')
    const one = items.length === 1 ? tr('“{name}”', { name: basename(items[0].path) }) : tr('{n} {n#file|files}', { n: items.length })
    const title = !tracked.length ? tr('Delete {one}?', { one }) : tr('Discard changes to {one}?', { one })
    const body = fresh.length && tracked.length ? tr('{n} untracked {n#file is|files are} deleted. This can’t be undone.', { n: fresh.length })
      : fresh.length ? tr('Untracked files aren’t in Git, so this can’t be undone.') : tr('This can’t be undone.')
    if (await alert(title, body, [tracked.length ? tr('Discard') : tr('Delete'), tr('Cancel')], 0) !== 0) return
    void this.act('discard', { paths: tracked.map(i => i.path), untracked: fresh.map(i => i.path) })
  }

  private render(): void {
    const rootId = this.shown
    const r = rootId ? rootById(rootId)?.root : undefined
    if (!rootId || !r) { this.boxEl.hidden = true; this.headEl.replaceChildren(); this.listEl.replaceChildren(h('div', { class: 'empty-side' }, tr('Open a workspace to see its changes.'))); return }
    const st = byRoot.get(rootId)
    const branch = st?.branch ? h('button', { class: 'branch pick', title: tr('Switch branch, fetch, pull or push') }, icon('branch'), h('span', null, st.branch === '(detached)' ? tr('detached') : st.branch), icon('chev')) : null
    // The head stays in place while it says the same, so its buttons ask for the status when they are pressed.
    const now = (f: (st: Status) => void) => { const cur = byRoot.get(this.shown ?? ''); if (cur) f(cur) }
    branch?.addEventListener('click', () => now(cur => void this.branchMenu(branch, cur)))
    const publish = st && !st.error && !st.upstream && st.branch && st.branch !== '(detached)' && !!st.oid && st.oid !== '(initial)'
    const syncLabel = st && (st.ahead || st.behind) ? `${st.ahead ? '↑' + st.ahead : ''}${st.ahead && st.behind ? ' ' : ''}${st.behind ? '↓' + st.behind : ''}` : publish ? tr('Publish') : ''
    const syncTitle = st?.behind && st.ahead ? tr('Pull {behind}, then push {ahead}', { behind: st.behind, ahead: st.ahead }) : st?.behind ? tr('Pull {n} {n#commit|commits}', { n: st.behind }) : st?.ahead ? tr('Push {n} {n#commit|commits}', { n: st.ahead }) : tr('Push this branch to the remote')
    const busyNote = this.busy && this.busy.endsWith('…') ? this.busy : ''
    // Drawn again every few seconds while Still is in front: what hasn't changed stays as it is.
    setKids(this.headEl, [h('div', { class: 'ex-head' },
      h('span', { class: 'rootname ell', title: tildify(r.path) }, r.name),
      branch,
      h('span', { class: 'grow' }),
      busyNote ? h('span', { class: 'dim ch-busy' }, busyNote)
        : syncLabel ? h('button', { class: 'badge num ch-sync', title: syncTitle, onclick: () => now(cur => void this.sync(cur)) }, syncLabel) : null,
      ibtn('refresh', tr('Refresh'), () => this.update(true))),
      h('div', { class: 'ex-crumb' }, h('span', { class: 'ell' }, r.git?.worktree ? tr('Worktree checkout') : tildify(r.path)))])
    this.paintBox()
    if (!st) { this.listEl.replaceChildren(); return }
    if (st.error) {
      const msg = /not a git repository/i.test(st.error) ? tr('This workspace is not a Git repository.') : st.error
      setKids(this.listEl, [h('div', { class: 'empty-side' }, msg)])
      return
    }
    const groups: [Item['kind'], string][] = [['conflict', tr('Conflicts')], ['staged', tr('Staged')], ['unstaged', tr('Changes')], ['untracked', tr('Untracked')]]
    const out: HTMLElement[] = []
    // A heading that says the same stays in place with the handlers it was made with (`setKids`): they ask what
    // is folded, and what is in the section, when they are pressed.
    const fold = (key: string, label: string, count: number | string, ...btns: (HTMLElement | null)[]) => {
      out.push(h('div', { class: 'sec ch-sec', onclick: () => { if (!this.collapsed.delete(key)) this.collapsed.add(key); this.render() } },
        h('span', { class: 'grow' }, label), ...btns, h('span', { class: 'badge' }, count)))
      return !this.collapsed.has(key)
    }
    const stop = (f: () => void) => (e?: Event) => { e?.stopPropagation(); f() }
    if (!st.items.length) out.push(h('div', { class: 'empty-side' }, tr('No changes.')))
    for (const [kind, label] of groups) {
      const items = st.items.filter(i => i.kind === kind)
      if (!items.length) continue
      const inIt = () => (byRoot.get(this.shown ?? '')?.items ?? []).filter(i => i.kind === kind)
      const all = (op: string) => { const paths = inIt().map(i => i.path); if (paths.length) void this.act(op, { paths }) }
      const btns = kind === 'staged' ? [ibtn('minus', tr('Unstage All'), stop(() => all('unstage')))]
        : kind === 'conflict' ? []
        : [ibtn('undo', kind === 'untracked' ? tr('Delete All') : tr('Discard All'), stop(() => void this.discard(inIt()))), ibtn('plus', tr('Stage All'), stop(() => all('stage')))]
      if (!fold(kind, label, items.length, ...btns)) continue
      for (const it of items) out.push(this.row(rootId, it))
    }
    const log = this.logs.get(rootId)
    if (log?.commits.length && fold('history', tr('History'), log.commits.length >= 40 ? '40+' : log.commits.length)) {
      for (const c of log.commits) out.push(...this.commitRows(rootId, r.path, log, c))
    }
    setKids(this.listEl, out)
  }

  private commitRows(rootId: string, rootPath: string, log: Log, c: Commit): HTMLElement[] {
    const open = this.open.has(c.hash)
    const when = new Date(c.at * 1000).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })
    // The checkout and the commit a row is of are written on it: one that looks the same in another checkout, or
    // under another commit, is not the same row, and doesn't stay in its place.
    const row = h('div', { class: 'ch-row ch-commit-item' + (open ? ' open' : ''), 'data-root': rootId, 'data-commit': c.hash, title: `${c.subject}\n${c.short} · ${c.author} · ${when}${c.local ? '\n' + tr('Not pushed yet') : ''}` },
      icon('chev', 'tw'),
      h('span', { class: 'p' }, c.subject),
      c.local ? h('span', { class: 'ch-local', title: tr('Not pushed yet') }, '↑') : null,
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
        { label: tr('Copy Commit Hash'), run: () => void navigator.clipboard.writeText(c.hash) },
        { label: tr('Copy Message'), run: () => void navigator.clipboard.writeText(c.subject) },
      ], e.clientX, e.clientY)
    })
    if (!open) return [row]
    const files = log.files.get(c.hash) ?? []
    return [row, ...files.map(f => {
      const view = { t: 'd' as const, root: rootId, path: f.path, kind: c.hash }
      const dir = dirname(f.path)
      const fr = h('div', { class: 'ch-row ch-file', 'data-root': rootId, 'data-commit': c.hash, title: f.path },
        h('span', { class: 'gs ' + f.st }, f.st),
        h('span', { class: 'p' }, basename(f.path), dir ? h('span', { class: 'd' }, '  ' + dir) : null))
      fr.addEventListener('pointerdown', e => { if (e.button === 0) dragFrom(e, () => ({ view, label: basename(f.path), icon: 'diff' }), () => openPreview(view)) })
      fr.addEventListener('dblclick', () => openPreview(view, true))
      return fr
    }), ...(files.length ? [] : [h('div', { class: 'ch-row ch-file dim' }, tr('No files changed.'))])]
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
    const acts = it.kind === 'staged' ? [ibtn('minus', tr('Unstage'), stop(unstage))]
      : it.kind === 'conflict' ? [ibtn('plus', tr('Mark as Resolved'), stop(stage))]
      : [ibtn('undo', it.kind === 'untracked' ? tr('Delete') : tr('Discard Changes'), stop(() => void this.discard([it]))), ibtn('plus', tr('Stage'), stop(stage))]
    // Its checkout and both of its states are written on it, as on a commit's rows: the menu reads them.
    const row = h('div', { class: 'ch-row', 'data-root': rootId, 'data-xy': it.x + it.y, title: it.orig ? `${it.orig} → ${it.path}` : it.path },
      h('span', { class: 'gs ' + cls }, letter),
      h('span', { class: 'p' }, basename(it.path), dir ? h('span', { class: 'd' }, '  ' + dir) : null),
      ...readerFaces(rootById(rootId)?.project, it.path, true),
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
        { label: tr('Open Diff'), run: () => openPreview(view, true) },
        { label: tr('Open File'), disabled: it.y === 'D' || it.x === 'D', run: () => openPreview({ t: 'f', root: rootId, path: it.path }, true) },
        { sep: true },
        it.kind === 'staged' ? { label: tr('Unstage'), run: unstage } : { label: it.kind === 'conflict' ? tr('Mark as Resolved') : tr('Stage'), run: stage },
        ...(it.kind === 'staged' || it.kind === 'conflict' ? [] : [{ label: it.kind === 'untracked' ? tr('Delete…') : tr('Discard Changes…'), run: () => void this.discard([it]) }]),
        { sep: true },
        { label: tr('Copy Path'), run: () => copyPath(rootId, it.path) },
        { label: tr('Copy Relative Path'), run: () => copyPath(rootId, it.path, true) },
        ...(hostOf(rootId) ? [] : [{ label: tr('Reveal in {fileManager}'), run: () => rpc('reveal', { path: absPath(rootId, it.path) }) }]),
      ]
      void popup(items, e.clientX, e.clientY)
    })
    return row
  }
}

export const changes = new Changes()
