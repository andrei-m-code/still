// About Still: what it is, which version this is and whether there is a newer one, and where it lives. The page draws
// it, so every app has the same; a phone has it as a screen (mobile/web/src/home.ts).

import { rpc } from './bridge'
import { CLOUD } from './connect'
import { h, ibtn, icon } from './ui'
import { REPO, versionLine, versionShown, whatsNew } from './update'
import { tr } from './words'

/** What there is to say, for the sheet and for a phone's screen. */
export function aboutStill(): HTMLElement[] {
  const to = (url: string) => () => { void rpc('open.url', { url }) }
  const link = (glyph: string, label: string, run: () => void) => h('button', { class: 'about-link', onclick: run }, icon(glyph), h('span', null, label))
  return [
    h('div', { class: 'about-top' }, h('img', { src: 'icon.png', alt: '', draggable: 'false' }), h('h2', null, 'Still'), h('p', null, tr('A quiet workspace for terminals and agents.'))),
    versionLine(),
    h('div', { class: 'about-links' }, link('gift', tr('What’s New'), whatsNew), link('globe', CLOUD.replace('https://', ''), to(CLOUD)), link('code', 'GitHub', to(REPO))),
    h('small', { class: 'about-foot' }, tr('Free and open source, under the MIT License.')),
  ]
}

/** `check` for whoever came to look for updates: then it is asked anew. */
export function openAbout(check = false): void {
  const overlay = document.getElementById('overlay')!
  const prev = document.activeElement as HTMLElement | null
  const close = () => { overlay.replaceChildren(); prev?.focus?.() }
  const sheet = h('div', { class: 'sheet about', role: 'dialog', 'aria-label': tr('About Still'), tabindex: '-1' }, ibtn('close', tr('Close'), close), ...aboutStill())
  sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } })
  overlay.replaceChildren(h('div', { class: 'scrim', onclick: close }), sheet)
  sheet.focus() // or what is typed would go on into the terminal behind
  versionShown(check)
}
