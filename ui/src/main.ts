// Boot: paint the saved layout at once, then reconnect each session independently.

import { activate, newSession, pollPorts, reconcile, refreshRootInfo } from './actions'
import * as actions from './actions'
import { boot as bootInfo, native, rpc, send } from './bridge'
import { renderCanvas } from './canvas'
import { runCommand } from './commands'
import { explorer } from './explorer'
import { commandFor, keyLabel } from './keymap'
import { buildSidebar, toggleSidebar } from './sidebar'
import { applyTheme } from './settings'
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
      h('b', null, c.name), sub ? h('span', null, sub) : null, r?.git?.branch ? h('span', null, r.git.branch) : null, icon('down', 'dim')) : h('span'),
    h('div', { class: 'drag', 'data-drag': '1' }),
    ibtn('agent', `New Claude  ${keyLabel('newClaude')}`, () => newSession('claude')),
    ibtn('shell', `New Shell  ${keyLabel('newShell')}`, () => newSession('shell')),
    ibtn('process', 'Add Process…', () => newSession('process')),
    h('span', { class: 'tsep' }),
    h('button', { class: 'search-pill', onclick: () => runCommand('findSession') }, icon('search'), 'Search', h('kbd', null, keyLabel('findSession'))),
  )
}

// ------------------------------------------------------------ window drag regions

let dragRaf = 0
function syncDrag(): void {
  cancelAnimationFrame(dragRaf)
  dragRaf = requestAnimationFrame(() => {
    const r: number[][] = []
    document.querySelectorAll<HTMLElement>('[data-drag]').forEach(el => {
      const b = el.getBoundingClientRect()
      if (b.width > 0 && b.height > 0 && b.top < 60) r.push([b.left, b.top, b.width, Math.min(b.height, 44)])
    })
    send('drag', { r })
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
  void reconcile().then(() => pollPorts())
  for (const p of ws.projects) for (const r of p.roots) if (rootById(r.id)) void refreshRootInfo(r.id)
  invalidate('explorer', 'changes')
}

boot()

// STILL_DEBUG=1 exposes internals for scripted checks during development.
if (bootInfo.debug) (window as any).__s = { actions, store, terms, runCommand }
