// New versions of Still: looked for when Still opens and a few times a day, fetched, and put in place when it closes.
// Still closes for one by itself, and opens again, once that costs nothing: nothing runs in it, nothing is half
// written and nobody has touched it for a while. After a day of waiting for that it does so whatever runs, as long as
// nothing typed is lost and nobody is there. A version that waits asks nothing: once it has come up, a card at the top
// right says that Still was updated. Only a version that can't go in by itself has a card to restart into it. A card
// takes no keys and no focus: whoever is typing into a terminal would answer a dialog with their Return.
// Whoever wants to know looks at the line with the version (`versionLine`), in About Still and in the account's panel:
// it says how that stands, looks again when asked, and restarts into what it found.

import { boot, mobile, native, rpc } from './bridge'
import { cloudNow, visited } from './connect'
import { button } from './form'
import { hear } from './lang'
import { atRest, rt, save, ws } from './store'
import { alert, h, ibtn, icon, setKids } from './ui'
import { unsaved } from './views'
import { tr } from './words'

const EVERY = 6 * 3600e3, IDLE = 3 * 60e3, DAY = 24 * 3600e3
/** Where Still's source and its releases are. */
export const REPO = 'https://github.com/andrei-m-code/still'
const NEWEST = REPO + '/releases/latest'

let card: HTMLElement | null = null
let looked = 0, touched = Date.now()
/** The version whose card was put away with Later. */
let quiet = ''
let installing = false
/** The version that is here, checked, and waits to be put in place. */
let waiting = '', since = 0
/** The version the last restart was for, when it is not what came up: it isn't tried again without being asked. */
let failed = ''
/** What the last look came to, for `versionLine`: when it was, what it found (`ready`: here, and checked), and why it
 *  came to nothing. A browser's newer build has no version of its own. */
let last = 0, found: { version: string; ready: boolean } | null = null, trouble = ''
let looking: '' | 'asking' | 'fetching' = ''

/** Whether something is open or typed that a page which starts over would lose. */
const halfDone = (): boolean => unsaved() || !!document.querySelector('#overlay > *, .upop:not(.update), input.rename')
  || [...document.querySelectorAll('textarea')].some(t => t.value && !t.classList.contains('xterm-helper-textarea'))

export function startUpdates(): void {
  // A browser's page is replaced by whoever serves it (web/src/fresh.ts), which asks here whether it may.
  if (boot.web) { native.canReload = () => !halfDone() && !Object.keys(ws.sessions).some(id => rt(id).draft); return }
  if (ws.tried) { if (ws.tried !== boot.version) failed = ws.tried; ws.tried = undefined; save() }
  const was = ws.ran
  if (was !== boot.version) { ws.ran = boot.version; save() }
  if (was && boot.version.localeCompare(was, undefined, { numeric: true }) > 0) updated()
  const look = () => { if (ws.settings.updates !== false && !installing && Date.now() - looked > EVERY) void find() }
  setTimeout(look, 5000) // sessions come back first
  setInterval(() => { look(); void slipIn() }, 60e3)
  for (const e of ['keydown', 'pointerdown', 'pointermove', 'wheel']) window.addEventListener(e, () => { touched = Date.now() }, { capture: true, passive: true })
}

const trying = (version?: string): void => { ws.tried = version; save() }

/** Restarts into the version that waits, when nobody would notice. */
async function slipIn(): Promise<void> {
  const shells: Record<string, number> = {}
  const anyway = Date.now() - since > DAY
  const quietly = () => !!waiting && !installing && ws.settings.updates !== false && Date.now() - touched > IDLE && atRest(shells, anyway) && !halfDone() && !visited()
    && (anyway || !document.body.classList.contains('fullscreen')) // it comes back out of full screen
  if (!quietly() || await rpc<boolean>('shells.busy', { pids: shells }).catch(() => true) || !quietly()) return
  installing = true
  trying(waiting)
  waiting = '' // once is enough: should it not work out, the card is still there
  await rpc('update.install', { behind: !document.hasFocus(), unasked: true }).catch(() => trying()) // nobody is there to be asked
  installing = false
}

/** Looks for a newer version and fetches it. One that can't go in by itself is said, unless its card was put away or
 *  somebody `asked`, who is told where they did. */
async function find(asked = false): Promise<void> {
  if (looking || installing) return
  looked = Date.now()
  looking = 'asking'
  trouble = ''
  paint()
  try {
    // An answer that is there at once looks like none was looked for.
    const [r] = await Promise.all([rpc<{ version: string } | null>('update.check'), asked && new Promise(done => setTimeout(done, 700))])
    last = Date.now()
    found = null
    if (!r) return
    if (boot.web) { found = { version: '', ready: true }; return } // it is here already
    looking = 'fetching'
    paint()
    // One that can't be fetched or put in place is offered all the same: pressing the button then says why.
    const ready = ws.settings.updates !== false && await rpc('update.fetch').then(() => true, () => false)
    if (ready) since ||= Date.now()
    waiting = ready && r.version !== failed ? r.version : ''
    found = { version: r.version, ready }
    // One that waits goes in at the next restart, whoever restarts, and is said then: there is nothing to ask.
    if (!asked && !waiting && r.version !== quiet) show(r.version, ready)
  } catch (e) { trouble = (e as Error).message } finally { looking = ''; paint() }
}

/** Whether a newer Still can be looked for from here: not where a store has it, nor on a server's own page, which is
 *  as new as the server. */
const canLook = (): boolean => boot.web ? !!cloudNow().account : !mobile

/** Which Still this is and whether there is a newer one, with a button that looks again. `versionShown` says that it
 *  has come up. */
export const versionLine = (): HTMLElement => { const el = h('div', { class: 'ver' }); setKids(el, versionKids()); return el }
const paint = (): void => { for (const el of document.querySelectorAll<HTMLElement>('.ver')) setKids(el, versionKids()) }

/** Looks by itself for whoever opens a view that says it, unless that was just done or is switched off. */
export function versionShown(ask = false): void {
  if (canLook() && (ask || ws.settings.updates !== false && Date.now() - last > 5 * 60e3)) void find(true)
}

function versionKids(): HTMLElement[] {
  const stuck = !!found && found.version !== '' && found.version === failed
  const says = !canLook() ? '' : installing ? tr('Restarting…') : looking === 'fetching' ? tr('Downloading the new version…') : looking ? tr('Checking for updates…')
    : trouble ? tr('Couldn’t check for updates') : !found ? last ? tr('Up to date') : ''
      : !found.version ? tr('A new version is ready') : found.ready && !stuck ? tr('Still {version} is ready', { version: found.version }) : tr('Still {version} is available', { version: found.version })
  const f = found, busy = !!looking || installing
  const again = ibtn('refresh', tr('Check for Updates'), () => void find(true), busy ? 'busy' : '')
  again.disabled = busy
  return [
    h('span', { class: 'ver-text' }, h('b', null, tr('Version {version}', { version: boot.version })),
      says ? h('small', { class: trouble && !busy ? 'warn' : f && !busy ? 'new' : '', title: trouble ? hear(trouble) : null, role: 'status' }, !busy && !trouble && !f && last ? icon('check') : null, says) : null),
    ...(!canLook() ? [] : f && !busy ? [button(stuck ? tr('Open Download Page') : boot.web ? tr('Reload') : f.ready ? tr('Restart Now') : tr('Update and Restart'), stuck ? openNewest : () => void install(f.version, f.ready), true)] : [again]),
  ]
}

/** The card, made when there is none. */
function open(title: string): HTMLElement {
  if (!card) {
    card = h('div', { class: 'upop update', role: 'dialog', onmousedown: (e: MouseEvent) => e.preventDefault() }) // the terminal keeps the keyboard
    document.body.append(card)
  }
  card.setAttribute('aria-label', title)
  return card
}

const close = (): void => { card?.remove(); card = null }

/** Said by the version that has come up, to whoever looks next: nobody was asked on the way (the user's wish). */
function updated(): void {
  const title = tr('Still was updated to {version}', { version: boot.version })
  setKids(open(title), [
    h('div', { class: 'cl-title' }, h('b', null, title)),
    h('div', { class: 'cl-links' },
      h('button', { class: 'cl-link', onclick: () => { whatsNew(); close() } }, tr('What’s New')),
      h('button', { class: 'cl-link', onclick: close }, tr('Close'))),
  ])
}

function show(version: string, ready: boolean): void {
  const title = ready && version !== failed ? tr('Still {version} is ready', { version }) : tr('Still {version} is available', { version })
  const stuck = version === failed
  const go = stuck ? button(tr('Open Download Page'), openNewest, true) : button(ready ? tr('Restart Now') : installing ? tr('Downloading…') : tr('Update and Restart'), () => void install(version, ready), true)
  const later = button(tr('Later'), () => { quiet = version; close() })
  go.disabled = later.disabled = installing
  setKids(open(title), [
    h('div', { class: 'cl-title' }, h('b', null, title),
      h('span', null, stuck ? tr('Still couldn’t put it in place by itself. Download it and replace the app.') : ready ? tr('It’s there the next time you open Still. Restart now to have it at once: your sessions come back.')
        : tr('You have {version}. Still restarts to update, and your sessions come back.', { version: boot.version }))),
    h('div', { class: 'cl-acts' }, go, later),
    h('div', { class: 'cl-links' }, h('button', { class: 'cl-link', onclick: openNewest }, tr('What’s New'))),
  ])
}

const openNewest = (): void => { void rpc('open.url', { url: NEWEST }) }
/** Opens what the version that runs here brought. */
export const whatsNew = (): void => { void rpc('open.url', { url: NEWEST.replace('latest', 'tag/v' + boot.version) }) }

/** Answered once the new version is here: then Still quits. It may still ask about a working agent, and stay. */
async function install(version: string, ready: boolean): Promise<void> {
  installing = true
  if (!boot.web) trying(version)
  const carded = !!card
  if (carded) show(version, ready)
  paint()
  let why = ''
  try { await rpc('update.install') } catch (e) { why = (e as Error).message }
  if (!boot.web) setTimeout(trying, why ? 0 : 15000) // still here by then: whoever was asked said no
  installing = false
  if (carded) show(version, ready || !why)
  else if (found && !why) found.ready = true
  paint()
  if (why && await alert(tr('Still couldn’t update'), why, [tr('Open Download Page'), tr('Cancel')]) === 0) openNewest()
}
