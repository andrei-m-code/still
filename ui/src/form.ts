// The pieces Settings pages are made of.

import { type MenuItem, h, ibtn, icon, menuAt } from './ui'
import { tr } from './words'

/** `lead` is an icon's name, or what stands before the label, a face say. */
export function row(label: string, hint: string | HTMLElement | null, control: HTMLElement | null, lead?: string | HTMLElement): HTMLElement {
  const named = control?.matches('button, input') ? control : control?.querySelector('input')
  if (named && !named.getAttribute('aria-label')) named.setAttribute('aria-label', label)
  return h('div', { class: 'set' }, typeof lead === 'string' ? icon(lead) : lead ?? null, h('label', null, label, hint ? h('small', null, hint) : null), control)
}

export const note = (text: string): HTMLElement => h('p', { class: 'foot' }, text)

/** A row that says how something is, where nothing can be chosen. The ⓘ unfolds why. */
export function fact(label: string, says: string, why: string): HTMLElement {
  const more = h('small', { hidden: true }, why)
  const ask = h('button', { class: 'set-why', title: why, 'aria-label': tr('Why'), 'aria-expanded': 'false', onclick: () => {
    more.hidden = !more.hidden
    ask.setAttribute('aria-expanded', String(!more.hidden))
  } }, icon('info'))
  return h('div', { class: 'set' }, h('label', null, label, more), h('span', { class: 'set-fact' }, says, ask))
}

export const card = (title: string | null, ...rows: (HTMLElement | null)[]): HTMLElement =>
  h('section', null, title ? h('h4', null, title) : null, h('div', { class: 'set-card' }, ...rows))

export function field(placeholder: string, value = '', mono = false, type = 'text'): HTMLInputElement {
  const i = h('input', { type, value, placeholder, spellcheck: 'false', autocomplete: type === 'password' ? 'new-password' : 'off', class: mono ? 'mono' : '' }) as HTMLInputElement
  i.addEventListener('keydown', e => e.stopPropagation())
  return i
}

export const button = (label: string, run: () => void, primary = false): HTMLButtonElement =>
  h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: run }, label)

/** A pop-up button over a menu. */
export function picker(label: string, items: () => MenuItem[]): HTMLButtonElement {
  const b = h('button', { class: 'btn pick' }, h('span', null, label), icon('chev'))
  b.addEventListener('click', () => void menuAt(b, items()))
  return b
}

/** A small sheet over what is in front: a few rows to fill in and one thing to do with them. `run` answers whether that
 *  is done: then the sheet goes, and what it stands on. Until then what was typed stays. */
export function formSheet(title: string, ok: string, rows: HTMLElement[], run: () => Promise<boolean>): void {
  const overlay = document.getElementById('overlay')!, before = document.activeElement as HTMLElement | null
  const close = () => { scrim.remove(); sheet.remove(); before?.focus?.() }
  const go = h('button', { class: 'btn primary', type: 'submit' }, ok) as HTMLButtonElement
  const sheet = h('form', { class: 'sheet transfer small', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', null, title, h('span', { class: 'grow' }), ibtn('close', tr('Close'), close)),
    h('div', { class: 'set-body' }, card(null, ...rows)),
    h('footer', null, h('button', { class: 'btn', type: 'button', onclick: close }, tr('Cancel')), go))
  const scrim = h('div', { class: 'scrim', onclick: close })
  sheet.querySelector('header .ibtn')!.setAttribute('type', 'button') // Return is for the button below
  sheet.addEventListener('submit', async e => {
    e.preventDefault()
    if (go.disabled) return
    go.disabled = true
    const done = await run()
    go.disabled = false
    if (done && sheet.isConnected) overlay.replaceChildren()
  })
  // Heard on the way down: a field keeps its keys to itself.
  sheet.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
    if (e.key !== 'Tab') return
    const all = [...sheet.querySelectorAll<HTMLElement>('input, button')], to = e.shiftKey ? all.at(-1)! : all[0]
    if (document.activeElement === (e.shiftKey ? all[0] : all.at(-1))) { e.preventDefault(); to.focus() }
  }, true)
  sheet.addEventListener('keydown', e => e.stopPropagation())
  overlay.append(scrim, sheet)
  sheet.querySelector('input')?.focus()
}
