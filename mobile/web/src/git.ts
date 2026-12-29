// A project's changes: what differs, staging, committing, and keeping up with the remote. Everything that
// writes goes through the server's `git.act`.

import { rpc } from '../../../ui/src/bridge'
import { type Item, type Porcelain, parse } from '../../../ui/src/porcelain'
import { basename, dirname, isWorking, proj, rootById } from '../../../ui/src/store'
import { type MenuItem, alert, h, icon, popup, prompt, setKids, toast } from '../../../ui/src/ui'
import { type Pane, docScreen } from './files'
import { push } from './nav'
import { tr } from './words'

type Status = Porcelain & { error?: string }

export function changesPane(projectId: string): Pane {
  const rootId = proj(projectId)?.roots[0]?.id ?? ''
  const el = h('div', { class: 'm-scroll' })
  const message = h('textarea', { class: 'm-input', rows: '2', placeholder: tr('Commit message'), oninput: () => paint() }) as HTMLTextAreaElement
  const commitButton = h('button', { class: 'm-choice', onclick: () => void commit() }, tr('Commit')) as HTMLButtonElement
  const box = h('div', { class: 'm-commit' }, message, commitButton)
  let st: Status | null = null
  let busy = ''
  let timer = 0, read = 0 // when the status was last read

  const root = () => rootById(rootId)?.root

  async function load(): Promise<void> {
    const r = root()
    if (!r) return
    read = Date.now()
    const res = await rpc<any>('git.status', { path: r.path, host: r.host }).catch((e: Error) => ({ error: e.message }))
    // Git names files from the top of the repository, and only those of the project's folder show.
    const under = r.git?.top && r.path.startsWith(r.git.top + '/') ? r.path.slice(r.git.top.length + 1) + '/' : ''
    st = res.error ? { ...parse(''), error: res.error } : parse(res.raw, under)
    draw()
  }

  async function act(op: string, args: Record<string, unknown> = {}, doing = tr('Working…')): Promise<boolean> {
    const r = root()
    if (!r || busy) return false
    busy = doing
    draw()
    const res = await rpc<any>('git.act', { root: r.path, op, ...args, host: r.host }).catch((e: Error) => ({ error: e.message }))
    busy = ''
    if (res.error) void alert(tr('Git couldn’t finish'), String(res.error).slice(0, 1200))
    await load()
    return !res.error
  }

  async function commit(): Promise<void> {
    const text = message.value.trim()
    if (!st || !text || busy) return
    if (st.items.some(i => i.kind === 'conflict')) { void alert(tr('Resolve the conflicts first'), tr('Stage each conflicted file once it is fixed, then commit.')); return }
    const staged = st.items.some(i => i.kind === 'staged')
    if (await act('commit', { message: text, all: !staged, amend: false }, tr('Committing…'))) { message.value = ''; paint(); toast(tr('Committed')) }
  }

  /** Pulls what is behind, then pushes what is ahead. */
  async function sync(): Promise<void> {
    if (!st) return
    const { behind, ahead, upstream } = st
    if (behind && !(await act('pull', {}, tr('Pulling…')))) return
    if (ahead || !upstream) { if (await act('push', {}, tr('Pushing…'))) toast(tr('Pushed')) }
    else if (behind) toast(tr('Pulled'))
  }

  async function branches(): Promise<void> {
    const r = root()
    if (!r || !st) return
    const current = st.branch
    const res = await rpc<any>('git.act', { root: r.path, op: 'branches', host: r.host }).catch(() => ({ text: '' }))
    const local: string[] = [], remote: string[] = []
    for (const line of String(res.text ?? '').split('\n')) {
      const ref = line.split('\t')[0]
      if (ref.startsWith('refs/heads/')) local.push(ref.slice(11))
      else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) remote.push(ref.slice(13))
    }
    // A remote branch with no local one yet: switching to it by name starts one that tracks it.
    const only = [...new Set(remote.map(x => x.slice(x.indexOf('/') + 1)))].filter(x => !local.includes(x))
    const to = (name: string): MenuItem => ({ label: name, checked: name === current, run: () => { if (name !== current) void act('switch', { name }, tr('Switching…')) } })
    await popup([
      { label: tr('Fetch'), run: async () => { if (await act('fetch', {}, tr('Fetching…'))) toast(tr('Fetched')) } },
      { label: tr('New Branch…'), run: async () => {
        const v = await prompt(tr('New Branch'), tr('Starts at the branch you are on and switches to it. Your changes come along.'), [{ label: tr('Name'), mono: true }], tr('Create'))
        const name = v?.[0]?.trim().replace(/\s+/g, '-')
        if (name) void act('branch', { name }, tr('Switching…'))
      } },
      { sep: true },
      ...local.slice(0, 30).map(to),
      ...(only.length ? [{ header: true, label: tr('Remote Branches') } as MenuItem, ...only.slice(0, 30).map(to)] : []),
    ], 0, 0)
  }

  async function discard(items: Item[]): Promise<void> {
    const fresh = items.filter(i => i.kind === 'untracked'), tracked = items.filter(i => i.kind !== 'untracked')
    const what = items.length === 1 ? `“${basename(items[0].path)}”` : tr('{n} {n#file|files}', { n: items.length })
    const ok = await alert(tracked.length ? tr('Discard changes to {one}?', { one: what }) : tr('Delete {one}?', { one: what }), tr('This can’t be undone, and it changes the files on the server for everyone.'), [tracked.length ? tr('Discard') : tr('Delete'), tr('Cancel')], 0)
    if (ok === 0) void act('discard', { paths: tracked.map(i => i.path), untracked: fresh.map(i => i.path) })
  }

  const button = (name: string, label: string, run: () => void): HTMLElement =>
    h('button', { class: 'm-act', 'aria-label': label, onclick: (e: MouseEvent) => { e.stopPropagation(); run() } }, icon(name))

  function row(it: Item): HTMLElement {
    const letter = it.kind === 'untracked' ? 'U' : it.kind === 'conflict' ? '!' : it.kind === 'staged' ? it.x : it.y
    const tone = it.kind === 'untracked' ? 'U?' : it.kind === 'conflict' ? 'C' : letter
    const view = { t: 'd' as const, root: rootId, path: it.path, kind: it.kind === 'conflict' ? 'unstaged' : it.kind }
    const acts = it.kind === 'staged' ? [button('minus', tr('Unstage'), () => void act('unstage', { paths: [it.path] }))]
      : it.kind === 'conflict' ? [button('plus', tr('Mark as Resolved'), () => void act('stage', { paths: [it.path] }))]
      : [button('undo', it.kind === 'untracked' ? tr('Delete') : tr('Discard Changes'), () => void discard([it])), button('plus', tr('Stage'), () => void act('stage', { paths: [it.path] }))]
    return h('div', { class: 'm-row tight', role: 'button', 'data-path': it.kind + ':' + it.path, onclick: () => push(docScreen(view)) },
      h('span', { class: 'gs ' + tone }, letter),
      h('span', { class: 'm-path' }, basename(it.path), dirname(it.path) ? h('small', null, dirname(it.path)) : null),
      ...acts)
  }

  function section(title: string, kind: Item['kind']): HTMLElement[] {
    const items = st!.items.filter(i => i.kind === kind)
    if (!items.length) return []
    const all = kind === 'staged' ? h('button', { class: 'm-link', onclick: () => void act('unstage', { paths: st!.items.filter(i => i.kind === kind).map(i => i.path) }) }, tr('Unstage All'))
      : kind === 'conflict' ? null
      : h('button', { class: 'm-link', onclick: () => void act('stage', { paths: st!.items.filter(i => i.kind === kind).map(i => i.path) }) }, tr('Stage All'))
    return [h('h3', { class: 'm-head', 'data-id': 'h:' + kind }, title, h('small', null, String(items.length)), all), ...items.map(row)]
  }

  /** The commit button says what it would take. */
  function paint(): void {
    const staged = !!st?.items.some(i => i.kind === 'staged')
    commitButton.textContent = staged ? tr('Commit') : tr('Commit All')
    commitButton.disabled = !!busy || !message.value.trim() || !st?.items.length
  }

  function draw(): void {
    if (!st || st.error) { setKids(el, [h('p', { class: 'm-note' }, !st ? tr('Loading…') : /not a git repository/i.test(st.error!) ? tr('This workspace is not a Git repository.') : st.error)]); return }
    const s = st
    const publish = !s.upstream && !!s.branch && s.branch !== '(detached)' && !!s.oid && s.oid !== '(initial)'
    const label = busy || (s.ahead || s.behind ? [s.behind ? `↓${s.behind}` : '', s.ahead ? `↑${s.ahead}` : ''].join(' ').trim() : publish ? tr('Publish') : '')
    paint()
    setKids(el, [
      h('div', { class: 'm-branch' },
        h('button', { class: 'btn', onclick: () => void branches() }, icon('branch'), h('span', null, s.branch), icon('down')),
        label ? h('button', { class: 'btn', onclick: () => void sync(), disabled: !!busy }, label) : null),
      ...(s.items.length ? [box] : []),
      ...(s.items.length ? [] : [h('p', { class: 'm-note' }, tr('Nothing has changed since the last commit.'))]),
      ...section(tr('Conflicts'), 'conflict'), ...section(tr('Staged'), 'staged'), ...section(tr('Changes'), 'unstaged'), ...section(tr('Untracked'), 'untracked'),
    ])
  }

  return {
    el, draw,
    shown: () => {
      void load()
      clearInterval(timer)
      // Files change while an agent of yours works there: read every 6 s then, and four times less often otherwise.
      timer = window.setInterval(() => {
        if (document.hidden || busy) return
        if (Date.now() - read >= 24_000 || proj(projectId)?.sessions.some(isWorking)) void load()
      }, 6000)
    },
    covered: () => clearInterval(timer),
  }
}
