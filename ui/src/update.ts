// A new version of Still: looked for when Still opens and a few times a day, and offered in a card at the top right.
// The card takes no keys and no focus: whoever is typing into a terminal would answer a dialog with their Return.

import { boot, rpc } from './bridge'
import { button } from './form'
import { save, ws } from './store'
import { alert, h, setKids } from './ui'
import { tr } from './words'

const EVERY = 6 * 3600e3, LATER = 24 * 3600e3
const NEWEST = 'https://github.com/andrei-m-code/still/releases/latest'

let card: HTMLElement | null = null
let looked = 0, quietUntil = 0
let fetching = false

export function startUpdates(): void {
  if (boot.web) return
  const look = () => { if (ws.settings.updates !== false && !fetching && Date.now() - looked > EVERY) void find().catch(() => {}) }
  setTimeout(look, 5000) // sessions come back first
  setInterval(look, 10 * 60e3)
}

/** Offers a newer version, unless it was put off or skipped and nobody `asked`. Says whether there is one. */
async function find(asked = false): Promise<boolean> {
  looked = Date.now()
  const r = await rpc<{ version: string } | null>('update.check')
  if (r && (asked || (r.version !== ws.settings.skipUpdate && Date.now() > quietUntil))) offer(r.version)
  return !!r
}

/** Check for Updates, from the menu or the palette: it answers whatever it finds. */
export async function checkUpdates(): Promise<void> {
  if (fetching) return
  try {
    if (!await find(true)) void alert(tr('Still is up to date'), tr('You have {version}, the newest version.', { version: boot.version }))
  } catch (e) { void alert(tr('Couldn’t check for updates'), (e as Error).message) }
}

function close(): void { card?.remove(); card = null }

function offer(version: string): void {
  if (!card) {
    card = h('div', { class: 'upop update', role: 'dialog', onmousedown: (e: MouseEvent) => e.preventDefault() }) // the terminal keeps the keyboard
    document.body.append(card)
  }
  const title = tr('Still {version} is available', { version })
  card.setAttribute('aria-label', title)
  const go = button(fetching ? tr('Downloading…') : tr('Update and Restart'), () => void install(version), true)
  const later = button(tr('Later'), () => { quietUntil = Date.now() + LATER; close() })
  go.disabled = later.disabled = fetching
  const link = (text: string, run: () => void) => h('button', { class: 'cl-link', onclick: run }, text)
  setKids(card, [
    h('div', { class: 'cl-title' }, h('b', null, title),
      h('span', null, tr('You have {version}. Still restarts to update, and your sessions come back.', { version: boot.version }))),
    h('div', { class: 'cl-acts' }, go, later),
    ...(fetching ? [] : [h('div', { class: 'cl-links' }, link(tr('What’s New'), openNewest),
      link(tr('Skip This Version'), () => { ws.settings.skipUpdate = version; save(); close() }))]),
  ])
}

const openNewest = (): void => { void rpc('open.url', { url: NEWEST }) }

/** Answered once the new version is here: then Still quits. It may still ask about a working agent, and stay. */
async function install(version: string): Promise<void> {
  fetching = true
  offer(version)
  let why = ''
  try { await rpc('update.install') } catch (e) { why = (e as Error).message }
  fetching = false
  offer(version)
  if (why && await alert(tr('Still couldn’t update'), why, [tr('Open Download Page'), tr('Cancel')]) === 0) openNewest()
}
