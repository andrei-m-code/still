// Boot: paint the saved layout at once, then reconnect each session independently.

import { activate, reconcile, refreshRootInfo } from './actions'
import * as actions from './actions'
import './below'
import { boot as bootInfo, type Held, native, rpc, send, pc } from './bridge'
import { boardControls, renderCanvas, watchCanvas } from './canvas'
import { activeView, findGroup } from './layout'
import { runCommand } from './commands'
import * as connect from './connect'
import './desk'
import './autopage'
import './connpage'
import * as autos from './autos'
import * as connectors from './connectors'
import { explorer } from './explorer'
import { placed } from './faces'
import { showSidebar, sidebarShows, slim, startFit } from './fit'
import { commandFor, keyLabel, leftToTerminal } from './keymap'
import { searchPill } from './palette'
import { buildSidebar, clickedRow } from './sidebar'
import { applyTheme, openSettings, sayTitles, setTheme } from './settings'
import * as store from './store'
import { cv, invalidate, on, proj, rootById, tildify, ws } from './store'
import { messageItem, startTalk, talkButton } from './talkpanel'
import { terms } from './term'
import * as transfer from './transfer'
import { alert, h, ibtn, icon, menuAt, place } from './ui'
import { startUpdates } from './update'
import { startHere } from './here'
import { tr } from './words'

// WebKitGTK paints a turning SVG on the CPU, and a spark turning on every frame kept a Raspberry Pi 5's page
// at a whole core while an agent worked. The Linux app's spark turns in steps instead (see `.gtk` in style.css).
document.documentElement.classList.toggle('gtk', bootInfo.os === 'linux' && !bootInfo.web)

// ------------------------------------------------------------ toolbar

function renderToolbar(): void {
  const tb = document.getElementById('toolbar')!
  const c = cv()
  const p = c?.project ? proj(c.project) : undefined
  const r = p?.roots[0]
  const sub = c && !p ? tr('Canvas') : ''
  const switcher = () => {
    const items = [
      ...store.visibleProjects().map(x => ({ label: x.name, checked: c?.id === x.canvas, run: () => activate(x.canvas) })),
      ...(Object.values(ws.canvases).some(x => !x.project) ? [{ sep: true }] : []),
      ...Object.values(ws.canvases).filter(x => !x.project).map(x => ({ label: x.name, checked: c?.id === x.id, run: () => activate(x.id) })),
    ]
    return items
  }
  // Keep Awake stays where it is while the rest is drawn anew: put in again, it would light up from nothing.
  place(tb, [
    ibtn('sidebar', `${sidebarShows() ? tr('Hide Sidebar') : tr('Show Sidebar')}  ${keyLabel('toggleSidebar')}`, () => showSidebar(!sidebarShows())),
    c ? h('button', { class: 'title tbtn', title: (r ? tildify(r.path) + '\n' : '') + tr('Switch workspace or canvas'), onclick: (e: MouseEvent) => menuAt(e.currentTarget as Element, switcher()) },
      h('b', null, c.name), sub ? h('span', null, sub) : null, r?.git?.branch ? h('span', null, r.git.branch) : null, icon('updown', 'dim')) : h('span'),
    h('div', { class: 'drag', 'data-drag': '1' }),
    p?.shared ? peopleStack(p) : '',
    talkButton(),
    store.shown('btn.awake') && !bootInfo.web ? awakeControl() : '',
    c?.grid && c.project && !slim() ? boardControls(c) : '',
    p && c && !slim() ? viewSwitch(c, p.id) : '',
    searchPill(() => runCommand('findSession')),
  ].filter((x): x is HTMLElement => !!x))
  fitToolbar()
}

/** Who else is in the project in front, as a stack of faces. Its menu says what each is doing, and goes there. */
function peopleStack(p: store.Project): HTMLElement | '' {
  const at = connect.whereabouts(p)
  if (!at.length) return ''
  return h('button', { class: 'people-stack', 'data-at': p.id, title: at.map(w => tr('{name} is {what}', { name: w.name, what: w.what })).join('\n'), 'aria-label': tr('{n} here: {names}', { n: at.length, names: at.map(w => w.name).join(', ') }),
    onclick: (e: MouseEvent) => menuAt(e.currentTarget as Element, [
      ...at.map(w => ({ label: w.name, note: w.what, run: () => { if (w.sid) actions.openView({ t: 's', sid: w.sid }); else activate(p.canvas) } })),
      ...[...new Set(at.map(w => w.id))].map(id => messageItem(p.shared!.host, id)).filter(x => !!x).flatMap((x, i) => (i ? [x] : [{ sep: true }, x])),
    ]) },
    ...at.slice(0, 4).map(w => placed(p.shared!.host, w.id, tr('{name} is {what}', { name: w.name, what: w.what }), true)),
    at.length > 4 ? h('span', { class: 'face more' }, `+${at.length - 4}`) : null)
}

/** In a narrow window the toolbar gives things up in turn until the rest fits: the search field's width and the words
 *  for when Keep Awake holds, then every word but the project's name, which says where you are. Measured, so it holds
 *  for any name and either view. */
function fitToolbar(): void {
  const tb = document.getElementById('toolbar')!
  const title = tb.querySelector<HTMLElement>('.title'), branch = title?.querySelector('span')
  for (let n = 0; n < 3; n++) {
    tb.dataset.tight = String(n)
    // The project's switch cuts its branch short, but not to a letter or two.
    if (tb.scrollWidth <= tb.clientWidth && (!title || title.scrollWidth <= title.clientWidth) && (!branch || branch.clientWidth >= Math.min(branch.scrollWidth, 48))) break
  }
  syncDrag()
}

/** Keep Awake: a coffee cup that stays pressed while it's on, and beside it when it holds. Steam rises from the
 *  cup while the Mac is being kept awake. Choosing when turns it on. It is one element for as long as the page
 *  lives, and each redraw of the toolbar changes its classes and words: drawn anew it would be in its final state
 *  already, with nothing for the button to light up from, the cup to settle from or the steam to come up from.
 *  So what it does when pressed reads the settings then. */
let awake: HTMLElement | undefined
function awakeControl(): HTMLElement {
  const st = ws.settings, on = !!st.awake, always = st.awakeWhen === 'always', held = store.keptAwake()
  if (!awake) {
    // Each note fits on one line, so the two choices come out the same height.
    const when = (label: string, note: string, v: boolean) => ({ label, note, checked: (ws.settings.awakeWhen === 'always') === v, run: () => actions.setAwake(true, v) })
    const cup = icon('cup')
    for (const d of ['M5.6 4.4c-.55-.65.55-1.1 0-2', 'M8.3 4.4c-.55-.65.55-1.1 0-2']) {
      const steam = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      steam.setAttribute('d', d)
      steam.setAttribute('class', 'steam')
      cup.append(steam)
    }
    awake = h('div', null,
      h('button', { class: 'awake-sw', onclick: () => actions.setAwake(!ws.settings.awake) }, cup),
      h('button', { class: 'awake-when', onclick: (e: MouseEvent) => menuAt(e.currentTarget as Element, [
        { label: tr('Keep the {computer} Awake'), header: true },
        when(tr('While Working'), tr('While an agent works, not while it waits for you'), false),
        when(tr('Always'), tr('The whole time Still is open'), true),
        ...(pc ? [] : [{ sep: true }, { label: tr('Keep Running with the Lid Closed'), note: tr('On power only: on battery, a closed lid means sleep'), checked: !!ws.settings.awakeLid,
          run: () => { ws.settings.awakeLid = !ws.settings.awakeLid || undefined; store.save(); store.syncBadge(); store.invalidate('toolbar') } }]),
        { sep: true },
        { label: tr('Keep Awake Settings…'), run: () => openSettings('general', tr('Keep {computer} awake')) },
      ]) }, h('span'), icon('down')))
  }
  const [sw, when] = awake.children as unknown as HTMLElement[]
  const tip = tr('Keep Awake') + '\n' + (held ? tr('Keeping the {computer} awake') : on ? tr('On: keeps the {computer} awake while an agent works') : tr('Keeps the {computer} from going to sleep by itself'))
  awake.className = 'awake' + (on ? ' on' : '') + (held ? ' held' : '')
  sw.setAttribute('aria-pressed', String(on))
  sw.setAttribute('aria-label', tr('Keep Awake'))
  sw.title = `${tip}  ${keyLabel('toggleAwake')}`.trim()
  when.setAttribute('aria-label', tr('Keep awake when'))
  when.title = always ? tr('Keep awake: always') : tr('Keep awake: while an agent works')
  when.firstElementChild!.textContent = always ? tr('Always') : tr('While Working')
  return awake
}

/** Panes or tiles for the project in front. Tiles need a session to show. */
function viewSwitch(c: store.Canvas, projectId: string): HTMLElement {
  const on = !!c.grid, key = keyLabel('toggleWindows')
  const none = !on && !actions.windowSessions(projectId).length
  const b = (icn: string, label: string, sel: boolean, off = false) => {
    const el = h('button', { class: sel ? 'on' : '', role: 'radio', 'aria-checked': String(sel), 'aria-label': label,
      title: off ? tr('Show sessions as tiles (needs a session)') : sel ? label : `${label}  ${key}`,
      onclick: () => { if (!sel) actions.setWindows(c, !on) } }, icon(icn), h('span', null, label))
    el.disabled = off
    return el
  }
  return h('div', { class: 'seg view-switch', role: 'radiogroup', 'aria-label': tr('View~mode') }, b('canvas', tr('Standard'), !on), b('windows', tr('Tiles'), on, none))
}

// ------------------------------------------------------------ window drag regions

// Checked after every redraw, and sent only when a region has moved.
let dragRaf = 0, dragSent = ''
function syncDrag(): void {
  cancelAnimationFrame(dragRaf)
  dragRaf = requestAnimationFrame(() => {
    const r: number[][] = []
    // What the chat panel lies over, in a narrow window, is the panel's to press and not a place to drag by.
    const chat = document.getElementById('talk')
    const edge = chat ? chat.offsetLeft : Infinity
    document.querySelectorAll<HTMLElement>('[data-drag]').forEach(el => {
      const b = el.getBoundingClientRect()
      const width = chat?.contains(el) ? b.width : Math.min(b.right, edge) - b.left
      if (width > 0 && b.height > 0 && b.top < 60) r.push([b.left, b.top, width, Math.min(b.height, 44)])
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
  if (inTerminal(t) && leftToTerminal(id)) return
  e.preventDefault()
  e.stopPropagation()
  runCommand(id)
}, true)

// ------------------------------------------------------------ native events

native.menu = cmd => runCommand(cmd)
native.fullscreen = on => { document.body.classList.toggle('fullscreen', on); syncDrag() }
/** A dropped path as a terminal gets it: quoted as Terminal does it, and on Windows as Windows Terminal does. */
// Files from Finder or File Explorer: over an agent's conversation they go with the next message, over a running
// terminal, in a pane or a window, their paths are typed, and elsewhere a folder opens as a project.
native.drop = (items, x, y) => {
  const at = document.elementFromPoint(x, y) as HTMLElement | null
  const group = at?.closest<HTMLElement>('.group')
  const c = store.cv()
  const v = group && c ? activeView(findGroup(c, group.dataset.g ?? '')) : undefined
  // In the tiles view, the window under the pointer takes the drop and comes to the front.
  const win = at?.closest<HTMLElement>('.win[data-sid]')?.dataset.sid
  const sid = win ?? (v?.t === 's' ? v.sid : undefined)
  const t = sid && store.isLive(sid) ? terms.get(sid) : undefined
  if (t && win) actions.openView({ t: 's', sid: win })
  if (t) { t.take(items); return }
  const folder = items.find((i): i is Held => !(i instanceof File) && !!i.dir)
  if (folder && !bootInfo.web) void actions.openFolder(folder.path)
}
// Held over a conversation, its message box says that it takes them.
native.over = (x, y) => {
  const box = x < 0 ? null : document.elementFromPoint(x, y)?.closest('.group, .win')?.querySelector<HTMLElement>('.reader:not(.plain):not([hidden]) .reader-box')
  for (const b of document.querySelectorAll('.reader-box.over')) if (b !== box) b.classList.remove('over')
  box?.classList.add('over')
}
// Back from another app by a click on a pane or a window: it is selected as by any click, and has the keyboard. One
// on a session in the list goes to that session.
native.clicked = (x, y) => {
  if (store.ws.settings.clickFocus === false) return
  const at = document.elementFromPoint(x, y), pane = at?.closest('.group, .win')
  if (!at || clickedRow(at) || !pane) return
  pane.dispatchEvent(new PointerEvent('pointerdown')) // to the pane alone: what lies in it isn't pressed
  if (!pane.contains(document.activeElement)) actions.focusActive()
}
// Branches change from terminals inside Still, and from outside it: the project in front is asked about when Still
// comes to the front, and every ten seconds while it stays there. The others are read when Still opens, and their
// branch follows the status that is read for their count of uncommitted files.
const readFront = (): void => proj(cv()?.project ?? '')?.roots.forEach(r => void refreshRootInfo(r.id))
const prevFocus = native.focus
native.focus = on => {
  prevFocus(on)
  if (on) {
    explorer.refresh()
    readFront()
  }
}

/** A saved workspace that couldn't be read is left as it is, and nothing is saved over it until this is answered. */
async function askStartOver(): Promise<void> {
  for (;;) {
    const r = await alert(tr('Still couldn’t read what it had saved'),
      tr('What it kept of your workspaces, sessions and layout is damaged, or a newer Still wrote it. It is left as it is, and nothing is saved until you start over, which replaces it.'),
      bootInfo.web ? [tr('Start Over'), tr('Cancel')] : [tr('Start Over'), tr('Show in {fileManager}'), tr('Cancel')], 0)
    if (r === 0) store.startOver()
    if (r !== 1 || bootInfo.web) return
    void rpc('reveal', { path: bootInfo.runs }) // the data folder: workspace.json is beside it
  }
}

// ------------------------------------------------------------ boot

function boot(): void {
  document.documentElement.style.setProperty('--sbw', ws.sidebar.w + 'px')
  startFit()
  applyTheme()
  const front = ws.active ? ws.canvases[ws.active] : undefined
  if (!front || store.hidden(proj(front.project ?? ''))) ws.active = store.fallbackCanvas() // nothing in front, or what was is on a server that is off
  buildSidebar()
  on('toolbar', renderToolbar)
  new ResizeObserver(fitToolbar).observe(document.getElementById('toolbar')!)
  on('canvas', syncDrag)
  on('toolbar', syncDrag)
  on('sidebar', syncDrag)
  window.addEventListener('resize', syncDrag)
  startTalk() // before "ready": a click on a notification may have started Still
  // A phone that follows this computer's colors has to know what "as the system" comes to here.
  const system = matchMedia('(prefers-color-scheme: dark)')
  const noteDark = () => { if (ws.dark !== system.matches) { ws.dark = system.matches; store.save() } }
  system.addEventListener('change', noteDark)
  noteDark()
  renderToolbar()
  renderCanvas()
  watchCanvas()
  syncDrag()
  rpc<{ fullscreen: boolean }>('ready').then(s => { document.body.classList.toggle('fullscreen', !!s?.fullscreen); syncDrag() }).catch(() => {})
  sayTitles()
  if (store.unreadable()) void askStartOver()
  // Servers are asked for at once: what ran on this computer is brought back one session after another, and a
  // team's sessions don't wait for that.
  void autos.beforeBack().then(reconcile).finally(() => autos.startAutos())
  connect.startConnect()
  startUpdates()
  startHere()
  for (const t of ['canvas', 'headers', 'toolbar'] as const) on(t, connect.tell)
  for (const p of store.visibleProjects()) for (const r of p.roots) if (rootById(r.id)) void refreshRootInfo(r.id)
  invalidate('explorer', 'changes')
  setInterval(() => { if (document.hasFocus()) readFront() }, 10000)
}

boot()

// STILL_DEBUG=1 exposes internals for scripted checks during development.
if (bootInfo.debug) (window as any).__s = { actions, store, terms, runCommand, setTheme, transfer, connect, connectors, autos }
