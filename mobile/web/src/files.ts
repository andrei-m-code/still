// A project's files: folders to walk through, and a file or a diff read in full. The reading view is the
// desktop's own (ui/src/views.ts): highlighting, hidden secrets, diffs.

import { rpc } from '../../../ui/src/bridge'
import { looking } from '../../../ui/src/connect'
import { type View, basename, dirname, rootById, ws } from '../../../ui/src/store'
import { isOver } from '../../../ui/src/tasks'
import { h, icon, setKids } from '../../../ui/src/ui'
import { absPath, docFor, dropDoc } from '../../../ui/src/views'
import { type Screen, bar, pop, push, screen, top } from './nav'
import { tr } from './words'

/** A part of a screen that reads something: told when it comes into view and when it leaves. */
export interface Pane { el: HTMLElement; draw(): void; shown(): void; covered(): void }

interface Entry { n: string; d: boolean; l?: boolean; ig?: boolean; out?: boolean }

export function filesPane(rootId: string, rel = ''): Pane {
  const el = h('div', { class: 'm-scroll' })
  let entries: Entry[] | null = null
  let error = ''

  const row = (x: Entry): HTMLElement => {
    const path = rel ? `${rel}/${x.n}` : x.n
    return h('button', { class: 'm-row tight' + (x.ig ? ' off' : ''), 'data-path': path, onclick: () => push(x.d ? folderScreen(rootId, path) : docScreen({ t: 'f', root: rootId, path })) },
      h('span', { class: 'glyph' }, icon(x.d ? 'folder' : 'file')),
      h('span', { class: 'm-text' }, h('b', null, x.n)),
      x.d ? icon('chev', 'dim') : null)
  }
  const draw = () => {
    if (error || !entries?.length) { setKids(el, [h('p', { class: 'm-note' }, error || (entries ? tr('This workspace is empty.') : tr('Loading…')))]); return }
    const list = entries.filter(x => !x.ig || ws.settings.showIgnored).sort((a, b) => Number(b.d) - Number(a.d) || a.n.localeCompare(b.n, undefined, { numeric: true }))
    setKids(el, list.map(row))
  }
  const load = async () => {
    const root = rootById(rootId)?.root
    if (!root) return
    try {
      entries = await rpc<Entry[]>('fs.list', { path: absPath(rootId, rel), top: root.git ? root.path : null, host: root.host })
      error = ''
    } catch (e) { error = String((e as Error).message) }
    draw()
  }
  return { el, draw, shown: () => void load(), covered: () => {} }
}

function folderScreen(rootId: string, rel: string): Screen {
  const pane = filesPane(rootId, rel)
  const root = rootById(rootId)?.root
  const el = screen(bar(basename(rel), [root?.name, dirname(rel)].filter(Boolean).join('/')), pane.el)
  return { el, draw: pane.draw, shown: pane.shown }
}

export function docScreen(v: Exclude<View, { t: 's' }>): Screen {
  const box = h('div', { class: 'm-doc' })
  const doc = docFor(v)
  const el = screen(v.t === 'f' && v.chat ? bar(v.name ?? tr('Conversation'), tr('Subagent')) : v.t === 'f' && v.of ? bar(v.name ?? basename(v.path), tr('Background shell')) : bar(basename(v.path), dirname(v.path)), box)
  // Opened to follow a subagent or a command, it closes once that is over, unless it is being read just then.
  let task = v.t === 'f' ? v.task : undefined, timer = 0
  const look = () => {
    if (!task || !isOver(task)) return
    if (doc.isRead?.()) task = undefined
    else if (top() === self) pop()
  }
  const self: Screen = {
    el, draw: () => {},
    shown: () => { clearInterval(timer); if (task) timer = window.setInterval(look, 1000); doc.mount(box); if (v.t === 'd' || !(v.chat || v.of)) looking({ path: v.path, diff: v.t === 'd' }) },
    covered: () => { clearInterval(timer); doc.unmount(); looking() },
    closed: () => dropDoc(doc.key),
  }
  return self
}
