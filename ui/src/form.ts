// The pieces Settings pages are made of.

import { type MenuItem, h, icon, menuAt } from './ui'
import { tr } from './words'

/** `lead` is an icon's name, or what stands before the label, a face say. */
export function row(label: string, hint: string | null, control: HTMLElement | null, lead?: string | HTMLElement): HTMLElement {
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

/** A row under the one above it: a project's people, say. */
export const sub = (el: HTMLElement): HTMLElement => { el.classList.add('sub'); return el }

export const button = (label: string, run: () => void, primary = false): HTMLButtonElement =>
  h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: run }, label)

/** A pop-up button over a menu. */
export function picker(label: string, items: () => MenuItem[]): HTMLButtonElement {
  const b = h('button', { class: 'btn pick' }, h('span', null, label), icon('chev'))
  b.addEventListener('click', () => void menuAt(b, items()))
  return b
}
