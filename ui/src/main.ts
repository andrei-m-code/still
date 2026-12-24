// Boot: paint the saved layout at once, then reconnect each session independently.

import { activate, reconcile, refreshRootInfo } from './actions'
import * as actions from './actions'
import { boot as bootInfo, native, rpc, send } from './bridge'
import { boardControls, renderCanvas } from './canvas'
import { activeView, findGroup } from './layout'
import { runCommand } from './commands'
import { explorer } from './explorer'
import { commandFor, keyLabel } from './keymap'
import { buildSidebar, toggleSidebar } from './sidebar'
import { applyTheme, setTheme } from './settings'
import * as store from './store'
import { cv, invalidate, on, proj, rootById, tildify, ws } from './store'
import { terms } from './term'
import { h, ibtn, icon, menuAt } from './ui'

// ------------------------------------------------------------ toolbar

function renderToolbar(): void {
  const tb = document.getElementById('toolbar')!
  const c = cv()
  const p = c?.project ? proj(c.project) : undefined
  const r = p?.roots[0]
  const sub = c && !p ? 'Canvas' : ''
  const switcher = () => {
    const items = [
      ...ws.projects.map(x => ({ label: x.name, checked: c?.id === x.canvas, run: () => activate(x.canvas) })),
      ...(Object.values(ws.canvases).some(x => !x.project) ? [{ sep: true }] : []),
      ...Object.values(ws.canvases).filter(x => !x.project).map(x => ({ label: x.name, checked: c?.id === x.id, run: () => activate(x.id) })),
    ]
    return items
  }
  tb.replaceChildren(
    ws.sidebar.hidden ? ibtn('sidebar', `Show Sidebar  ${keyLabel('toggleSidebar')}`, () => toggleSidebar()) : '',
    c ? h('button', { class: 'title tbtn', title: `${r ? tildify(r.path) + '\n' : ''}Switch project or canvas`, onclick: (e: MouseEvent) => menuAt(e.currentTarget as Element, switcher()) },
      h('b', null, c.name), sub ? h('span', null, sub) : null, r?.git?.branch ? h('span', null, r.git.branch) : null, icon('updown', 'dim')) : h('span'),
    h('div', { class: 'drag', 'data-drag': '1' }),
    c?.grid && c.project ? boardControls(c) : '',
    p && c ? viewSwitch(c, p.id) : '',
    h('button', { class: 'search-pill', onclick: () => runCommand('findSession') }, icon('search'), 'Search', h('kbd', null, keyLabel('findSession'))),
  )
}

/** Panes or windows for the project in front. Windows need an agent session to show. */
function viewSwitch(c: store.Canvas, projectId: string): HTMLElement {
  const on = !!c.grid, key = keyLabel('toggleWindows')
  const none = !on && !actions.windowSessions(projectId).length
  const b = (icn: string, label: string, sel: boolean, off = false) => {
    const el = h('button', { class: sel ? 'on' : '', role: 'radio', 'aria-checked': String(sel), 'aria-label': label,
      title: off ? 'Show sessions as windows (needs a Claude or Codex session)' : sel ? label : `${label}  ${key}`,
      onclick: () => { if (!sel) actions.setWindows(c, !on) } }, icon(icn), label)
    el.disabled = off
    return el
  }
  return h('div', { class: 'seg view-switch', role: 'radiogroup', 'aria-label': 'View' }, b('canvas', 'Standard', !on), b('windows', 'Windows', on, none))
}

// ------------------------------------------------------------ window drag regions

// Checked after every redraw, and sent only when a region has moved.
let dragRaf = 0, dragSent = ''
function syncDrag(): void {
  cancelAnimationFrame(dragRaf)
  dragRaf = requestAnimationFrame(() => {
    const r: number[][] = []
    document.querySelectorAll<HTMLElement>('[data-drag]').forEach(el => {
      const b = el.getBoundingClientRect()
      if (b.width > 0 && b.height > 0 && b.top < 60) r.push([b.left, b.top, b.width, Math.min(b.height, 44)])
    })
    const key = r.join(';')
    if (key !== dragSent) send('drag', { r })
    dragSent = key
  })
}

// ------------------------------------------------------------ keyboard

function inTerminal(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && t.classList.contains('xterm-helper-textarea')
}

window.addEventListener('keydown', e => {
  if (document.querySelector('#overlay > *')) return
  const id = commandFor(e)
  const t = e.target as HTMLElement
  const inField = (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && !inTerminal(t)
  if (!id) {
    if (e.metaKey && !e.shiftKey && !e.altKey && e.code === 'KeyA' && inTerminal(t)) {
      const sid = [...terms.values()].find(x => x.el.contains(t))
      if (sid) { e.preventDefault(); sid.term.selectAll() }
    }
    return
  }
  if (inField && (id === 'undoLayout' || id === 'redoLayout' || id === 'find')) return
  e.preventDefault()
  e.stopPropagation()
  runCommand(id)
}, true)

// ------------------------------------------------------------ native events

native.menu = cmd => runCommand(cmd)
native.fullscreen = on => { document.body.classList.toggle('fullscreen', on); syncDrag() }
// Finder drops: over a running terminal, in a pane or a window, the paths are typed, as in Terminal; elsewhere a
// folder opens as a project.
native.drop = (items, x, y) => {
  const at = document.elementFromPoint(x, y) as HTMLElement | null
  const group = at?.closest<HTMLElement>('.group')
  const c = store.cv()
  const v = group && c ? activeView(findGroup(c, group.dataset.g ?? '')) : undefined
  // In the windows view, the window under the pointer takes the drop and comes to the front.
  const win = at?.closest<HTMLElement>('.win[data-sid]')?.dataset.sid
  const sid = win ?? (v?.t === 's' ? v.sid : undefined)
  const t = sid && store.isLive(sid) ? terms.get(sid) : undefined
  if (t && win) actions.openView({ t: 's', sid: win })
  if (t) { t.term.paste(items.map(i => (/^[\w@%+=:,./-]+$/.test(i.path) ? i.path : `'${i.path.replace(/'/g, `'\\''`)}'`)).join(' ') + ' '); t.term.focus(); return }
  const folder = items.find(i => i.dir)
  if (folder) void actions.openFolder(folder.path)
}
const prevFocus = native.focus
native.focus = on => {
  prevFocus(on)
  if (on) {
    explorer.refresh()
    for (const p of ws.projects) for (const r of p.roots) void refreshRootInfo(r.id)
  }
}

// ------------------------------------------------------------ boot

function boot(): void {
  document.documentElement.style.setProperty('--sbw', ws.sidebar.w + 'px')
  document.body.classList.toggle('sb-hidden', ws.sidebar.hidden)
  applyTheme()
  if ((!ws.active || !ws.canvases[ws.active]) && ws.projects.length) ws.active = ws.projects[0].canvas
  buildSidebar()
  on('toolbar', renderToolbar)
  on('canvas', syncDrag)
  on('toolbar', syncDrag)
  on('sidebar', syncDrag)
  window.addEventListener('resize', syncDrag)
  renderToolbar()
  renderCanvas()
  syncDrag()
  rpc<{ fullscreen: boolean }>('ready').then(s => { document.body.classList.toggle('fullscreen', !!s?.fullscreen); syncDrag() }).catch(() => {})
  void reconcile()
  for (const p of ws.projects) for (const r of p.roots) if (rootById(r.id)) void refreshRootInfo(r.id)
  invalidate('explorer', 'changes')
  // Branches change from terminals inside Still too: re-check the current project while Still is active.
  setInterval(() => { if (document.hasFocus()) proj(cv()?.project ?? '')?.roots.forEach(r => void refreshRootInfo(r.id)) }, 10000)
}

boot()

// STILL_DEBUG=1 exposes internals for scripted checks during development.
if (bootInfo.debug) (window as any).__s = { actions, store, terms, runCommand, setTheme }
