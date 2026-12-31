// The phone's screens in a browser, where the page does what the apps do around it: the browser's Back leaves a screen
// and not Still, the keyboard and the browser's bars take their room, and a page that starts over (an update, a
// reload, a phone that put it away) comes back to where you were.

import { native, rpc } from '../../../ui/src/bridge'
import { proj, rt, sess, ws } from '../../../ui/src/store'
import { computerScreen } from './computer'
import { aboutScreen, settingsScreen } from './home'
import { autoScreen } from './auto'
import { depth, onMove, pop, push, top, trail } from './nav'
import { projectScreen } from './project'
import { openSession } from './session'
import { closeSheet, onSheet, sheets } from './shim'

const root = document.documentElement

// ------------------------------------------------------------ Back

/** How far into the browser's history this page is: a step for each screen over the first, and one for a sheet. */
const at = (): number => history.state?.still ?? 0
let going = 0

/** Brings the history to as many steps as there are screens. Screens come and go at once, and the history follows
 *  when they have: leaving one for another is no step at all. */
function follow(): void {
  if (going) return
  const want = depth() - 1 + (sheets() ? 1 : 0), is = at()
  if (want < is) {
    going = window.setTimeout(() => { going = 0 }, 1000) // should nothing come of it
    history.go(want - is)
  } else for (let n = is + 1; n <= want; n++) history.pushState({ still: n }, '')
}

addEventListener('popstate', () => {
  const own = going
  clearTimeout(going)
  going = 0
  // Back, by the browser's button or a swipe from the edge: what is on top goes.
  if (!own && at() < depth() - 1 + (sheets() ? 1 : 0) && !closeSheet()) while (depth() - 1 > at() && pop());
  follow()
  remember()
})

// ------------------------------------------------------------ the room there is

/** The most height there was at each width: the page without a keyboard. */
const tall = new Map<number, number>()

/** An iPhone lays its keyboard over the page and slides what is under it. The screens stay in the part that shows. */
function fit(): void {
  const v = visualViewport
  if (!v || v.scale > 1.01) return // somebody has zoomed in
  root.style.setProperty('--view', v.height + 'px')
  root.style.setProperty('--lift', Math.max(0, v.offsetTop) + 'px')
  // Over the keyboard there is no home indicator to keep clear of. In an installed Still the page itself gets shorter.
  const most = Math.max(tall.get(innerWidth) ?? 0, innerHeight)
  tall.set(innerWidth, most)
  root.classList.toggle('typing', most - v.height > 120)
}

let clock: HTMLElement | undefined
/** The browser's bars and what shows past the page's edges go with the screen in front. */
function tint(): void {
  const el = top()?.el
  if (!el) return
  const color = getComputedStyle(el).backgroundColor
  document.body.style.background = color
  if (clock?.style.background !== color || !clock.isConnected) {
    clock?.remove()
    clock = Object.assign(document.createElement('div'), { className: 'm-clock' })
    clock.style.background = color
    document.body.append(clock)
  }
  void rpc('appearance', { color }).catch(() => {})
}

// ------------------------------------------------------------ where you were

/** Kept with the step itself, so each visit has its own: one opened by a link, as by Sessions on the account's page,
 *  has none and begins with the list. */
function remember(): void { if (!going) history.replaceState({ still: at(), trail: trail() }, '') }

function restore(): void {
  for (const step of (history.state?.trail ?? []) as string[]) {
    const [what, id] = [step.slice(0, 1), step.slice(2)]
    if (what === 'p' && proj(id)) push(projectScreen(id), true)
    else if (what === 's' && sess(id)) openSession(id, true)
    else if (what === 'o') push(settingsScreen(), true)
    else if (what === 'a') push(aboutScreen(), true)
    else if (what === 'c' && ws.hosts?.[id]) push(computerScreen(id), true)
    else if (what === 'u') push(autoScreen(id), true)
    else return
  }
}

/** Called with the first screen there. */
export function startWeb(): void {
  root.classList.add('web')
  fit()
  visualViewport?.addEventListener('resize', fit)
  visualViewport?.addEventListener('scroll', fit)
  // Once a field lets go of the keyboard, an iPhone may leave the page where it slid it.
  addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches('input, textarea')) scrollTo(0, 0) }, 60))
  restore()
  let due = 0
  const later = (): void => { clearTimeout(due); due = window.setTimeout(() => { follow(); remember(); tint() }) }
  onMove(later)
  onSheet(later)
  later()
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', later)
  native.canReload = () => !sheets() && !Object.keys(ws.sessions).some(id => rt(id).draft)
    && ![...document.querySelectorAll('textarea, input')].some(f => (f as HTMLInputElement).value && !f.classList.contains('xterm-helper-textarea'))
}

export { tint }
