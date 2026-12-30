// About Still: what it is, which version this is, and where it lives. The page draws it, so every app has the same.

import { boot, rpc } from './bridge'
import { CLOUD } from './connect'
import { h, ibtn, icon } from './ui'
import { REPO, checkUpdates, whatsNew } from './update'
import { tr } from './words'

export function openAbout(): void {
  const overlay = document.getElementById('overlay')!
  const prev = document.activeElement as HTMLElement | null
  const close = () => { overlay.replaceChildren(); prev?.focus?.() }
  const to = (url: string) => () => { void rpc('open.url', { url }) }
  const link = (label: string, run: () => void) => h('button', { class: 'about-link', onclick: run }, label)
  // A browser shows a server's page: its version isn't Still's, and there is nothing to update.
  const app = !boot.web
  const sheet = h('div', { class: 'sheet about', role: 'dialog', 'aria-label': tr('About Still'), tabindex: '-1' },
    ibtn('close', tr('Close'), close),
    h('img', { src: 'icon.png', alt: '', draggable: 'false' }),
    h('h2', null, 'Still'),
    app ? h('div', { class: 'about-version' }, tr('Version {version}', { version: boot.version })) : null,
    h('p', null, tr('A quiet workspace for terminals and agents.')),
    h('button', { class: 'btn primary about-site', onclick: to(CLOUD) }, CLOUD.replace('https://', ''), icon('open')),
    h('div', { class: 'about-links' },
      app ? link(tr('What’s New'), whatsNew) : null,
      link('GitHub', to(REPO)),
      app ? link(tr('Check for Updates…'), () => { close(); void checkUpdates() }) : null),
    h('small', null, tr('Free and open source, under the MIT License.')))
  sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } })
  overlay.replaceChildren(h('div', { class: 'scrim', onclick: close }), sheet)
  sheet.focus() // or what is typed would go on into the terminal behind
}
