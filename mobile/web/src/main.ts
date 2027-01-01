// The phone app: Still Connect and nothing else. The sessions, the servers and the terminals are the
// desktop's own code (ui/src); what is here is the screens around them.

import { closeSheet } from './shim' // first: it puts the native side where bridge.ts looks for it
import { reconcile, setStreams } from '../../../ui/src/actions'
import { boot, native } from '../../../ui/src/bridge'
import * as connect from '../../../ui/src/connect'
import { startHere } from '../../../ui/src/here'
import { onTalk } from '../../../ui/src/talk'
import { afterRender, isAgent, mine, on, setShown, ws } from '../../../ui/src/store'
import { h } from '../../../ui/src/ui'
import { homeScreen, joinScreen } from './home'
import { dress, onDress, refreshLook } from './look'
import { type Screen, pop, push, redraw, top } from './nav'
import { current, openSession } from './session'
import { startWeb, tint } from './web'

// A phone's own defaults, the first time.
if (!boot.ws) Object.assign(ws.settings, { fontSize: 11, lineHeight: 1.3 })
// A terminal measures its letters when it opens, so its font is read before there is one.
for (const weight of ['400', '600']) void document.fonts.load(`${weight} 12px "IBM Plex Mono"`)
// What only a desktop shows is never read: agents' usage limits, and notifications of what it can't see.
for (const who of ['claude', 'codex', 'agy']) for (const span of ['session', 'week']) setShown(`usage.${who}.${span}`, false)
ws.settings.notifications = false

// Every stream costs a phone data: your own agents are followed, to say when one needs you, and what is open.
setStreams(s => s.id === current || (mine(s) && isAgent(s.kind)))

/** Draws the screen in front, once for all that changed. */
let due = false
const draw = () => {
  if (due) return
  due = true
  afterRender(() => { due = false; redraw() })
}
for (const t of ['sidebar', 'canvas', 'headers', 'toolbar'] as const) on(t, draw)
for (const t of ['canvas', 'headers', 'toolbar'] as const) on(t, connect.tell)
onTalk(draw)

// The system's back button (Android): closes what is on top, and says whether there was something to close.
const back = () => closeSheet() || pop()
Object.assign(native, { back })
// A link to join by comes when it will: what asks something is backed out of, and where you were stays under it.
// A second link takes the place of the first.
let offer: Screen | undefined
native.join = link => {
  while (closeSheet());
  if (offer && top() === offer) pop()
  push(offer = joinScreen(link))
}
native.open = sid => openSession(sid)

// iOS has no back button: a drag in from the left edge does it. A browser has one of its own (web.ts).
let edge: { x: number; y: number } | null = null
addEventListener('touchstart', e => { const t = e.touches[0]; edge = boot.os === 'ios' && !boot.web && e.touches.length === 1 && t.clientX < 18 ? { x: t.clientX, y: t.clientY } : null }, { capture: true, passive: true })
addEventListener('touchend', e => {
  const t = e.changedTouches[0]
  if (edge && t.clientX - edge.x > 70 && Math.abs(t.clientY - edge.y) < 60) back()
  edge = null
}, { capture: true, passive: true })

// A tap goes to what was pressed. A list drawn again while a finger is down (someone came, and everything moved) would
// hand it to whatever lies there by the time it lifts.
let pressed: HTMLElement | null = null
const pressable = (e: Event) => (e.target as Element).closest?.<HTMLElement>('button, a, [role=button]') ?? null
const named = (el: HTMLElement | null) => el?.dataset.id ?? el?.dataset.path
addEventListener('pointerdown', e => { pressed = pressable(e) }, true)
addEventListener('click', e => {
  const was = pressed, now = pressable(e)
  pressed = null
  if (!e.isTrusted || !e.detail || !was || was === now) return // detail: a key's press has no finger in it
  const id = named(was), anew = !was.isConnected
  if (anew && (!id || id === named(now))) return // the same one, drawn anew in its place
  e.preventDefault()
  e.stopImmediatePropagation()
  const to = anew ? [...document.querySelectorAll<HTMLElement>('[data-id], [data-path]')].find(b => named(b) === id && b.tagName === was.tagName && b.classList[0] === was.classList[0]) : was
  to?.click()
}, true)

// Say what failed, on a device with no console at hand.
addEventListener('error', e => console.error(e.message, e.filename, e.lineno))

document.body.append(h('div', { id: 'overlay' }))
// The colors last worn, before anything shows; then what the computer wears now, as long as the app is in front.
if (boot.web) onDress(tint)
dress()
setInterval(() => void refreshLook(), 30_000)
document.addEventListener('visibilitychange', () => void refreshLook(true))
push(homeScreen())
if (boot.web) startWeb()
void reconcile().then(() => connect.startConnect())
startHere()

if (boot.debug) (window as any).__s = { ws, connect, openSession, back }
