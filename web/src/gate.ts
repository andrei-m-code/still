// The page before the app: signing in, the first account of a new server, or joining with an invite link.

import { hear } from '../../ui/src/lang'
import { tr } from './words'

export interface Field { name: string; label: string; type?: string; autocomplete?: string; placeholder?: string; value?: string }

export interface Form {
  title: string
  note: string
  fields?: Field[]
  ok?: string
  /** Does what was asked. Throws with the words for why not. */
  submit?(v: Record<string, string>): Promise<void>
  /** Another way in, under the button. */
  other?: { label: string; go(): void }
  error?: string
  /** What stands over the card, at the top of the page. */
  top?: HTMLElement
  /** More than words, between the note and the button. */
  more?: (Node | string)[]
}

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) node.setAttribute(k, v)
  node.append(...kids.filter((k): k is Node | string => k != null))
  return node
}

export function gate(f: Form): void {
  closeGate()
  const error = el('p', { class: 'gate-error', role: 'alert' }, f.error ?? '')
  const inputs = (f.fields ?? []).map(x => {
    const input = el('input', { name: x.name, type: x.type ?? 'text', spellcheck: 'false', autocapitalize: 'none', autocomplete: x.autocomplete ?? 'off', placeholder: x.placeholder ?? '' })
    input.value = x.value ?? ''
    return { x, input }
  })
  const button = f.submit ? el('button', { class: 'gate-ok', type: 'submit' }, f.ok ?? tr('Continue')) : null
  const form = el('form', { class: 'gate-card', novalidate: '' },
    el('img', { src: 'icon.png', alt: '', class: 'gate-logo' }),
    el('h1', {}, f.title),
    el('p', { class: 'gate-note' }, f.note),
    ...f.more ?? [],
    ...inputs.map(({ x, input }) => el('label', {}, el('span', {}, x.label), input)),
    error, button)
  if (f.other) {
    const other = el('button', { class: 'gate-other', type: 'button' }, f.other.label)
    other.addEventListener('click', f.other.go)
    form.append(other)
  }
  form.addEventListener('submit', async e => {
    e.preventDefault()
    if (!button || button.disabled) return
    button.disabled = true
    error.textContent = ''
    try {
      await f.submit!(Object.fromEntries(inputs.map(({ x, input }) => [x.name, input.value])))
    } catch (err) {
      error.textContent = hear(err)
      button.disabled = false
    }
  })
  document.body.append(el('div', { class: 'gate' }, f.top, form))
  // On a touch screen a field with the focus is a keyboard over half the page.
  if (!matchMedia('(pointer: coarse)').matches) (inputs.find(i => !i.input.value)?.input ?? inputs[0]?.input ?? button)?.focus()
}

export function closeGate(): void {
  document.querySelector('.gate')?.remove()
}
