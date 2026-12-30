// How the page gives way as its window narrows. The sidebar narrows first (style.css), and once the canvas would be
// left with too little to work in, it becomes a drawer that lies over it. None of this is saved: a wider window has
// everything back as it was.

import { invalidate, save, ws } from './store'

/** What the canvas always has beside the sidebar. */
export const ROOM = 480
/** The sidebar at its narrowest and that, or a phone on its side. */
const NARROW = matchMedia(`(max-width: ${208 + ROOM - 1}px), (max-height: 480px) and (pointer: coarse)`)
let open = false

/** Whether the window is a phone's size: the sidebar is a drawer, and the windows view shows one window. */
export const slim = (): boolean => NARROW.matches
export const sidebarShows = (): boolean => (slim() ? open : !ws.sidebar.hidden)

export function showSidebar(on: boolean): void {
  if (slim()) open = on
  else { ws.sidebar.hidden = !on; save() }
  dress()
  invalidate('toolbar', 'explorer') // the files weren't read while nobody saw them
}

/** What was chosen in the drawer is under it. */
export function closeDrawer(): void { if (open) showSidebar(false) }

function dress(): void {
  document.body.classList.toggle('slim', slim())
  document.body.classList.toggle('sb-hidden', !sidebarShows())
}

export function startFit(): void {
  dress()
  NARROW.addEventListener('change', () => { open = false; dress(); invalidate('canvas', 'toolbar', 'explorer', 'sidebar', 'usage') })
  // What dims the canvas under the drawer is the canvas's own (#main::after), so a press on it lands on nothing else.
  const main = document.getElementById('main')!
  main.addEventListener('click', e => { if (e.target === main) closeDrawer() })
  addEventListener('keydown', e => {
    if (!open || e.key !== 'Escape' || document.querySelector('#overlay > *, .upop, .pf-layer') || document.activeElement?.closest('#sidebar input')) return
    e.preventDefault()
    e.stopPropagation()
    closeDrawer()
  }, true)
}
