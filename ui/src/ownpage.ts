// What the pages and the forms of automations and connectors have in common: an icon that is picked, a name that is
// written over in place, and words of the person's that are edited there.

import { h, icon, setKids } from './ui'
import type { DocView } from './views'
import { tr } from './words'

const ICONS = [...new Intl.Segmenter().segment('✉️💬✈️📨📣🔔📅⏰📰📝📚🔖🧾💳💰📈📊🛒📦🚚📁🗂️📎🖼️🎵🎬📷🎙️🏠💡🌡️🌦️🔒🔑🛡️🐞🚀⚙️🛠️🧪🤖🧠🐙🐘🐳☁️🌐🔗🎯✅⭐❤️🔥🌱☕🐱')].map(s => s.segment)
let shut: (() => void) | undefined

/** The icons to choose from, by `at`. Any other emoji can be typed or pasted there. */
export function pickIcon(at: HTMLElement, now: string, set: (icon: string) => void): void {
  if (shut) { shut(); return }
  const r = at.getBoundingClientRect(), up = innerHeight - r.bottom < 330 && r.top > innerHeight - r.bottom
  const field = h('input', { class: 'own-any', maxlength: '16', placeholder: tr('Any emoji'), 'aria-label': tr('Any emoji'), value: ICONS.includes(now) ? '' : now })
  const choose = (x: string) => { close(); set(x) }
  const pop = h('div', { class: 'upop own-icons', role: 'dialog', 'aria-label': tr('Icon') },
    h('div', { class: 'own-grid' }, ...ICONS.map(x => h('button', { type: 'button', class: x === now ? 'on' : '', 'aria-pressed': String(x === now), onclick: () => choose(x) }, x))),
    h('div', { class: 'own-foot' }, field, now ? h('button', { type: 'button', class: 'btn', onclick: () => choose('') }, tr('No Icon')) : null))
  Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 300))}px`, transformOrigin: up ? 'bottom left' : 'top left' }, up ? { bottom: `${innerHeight - r.top + 6}px` } : { top: `${r.bottom + 6}px` })
  const outside = (e: Event) => { if (!pop.contains(e.target as Node) && !at.contains(e.target as Node)) close() }
  const keys = (e: KeyboardEvent) => {
    const all = [...pop.querySelectorAll<HTMLElement>('.own-grid button')], on = all.indexOf(document.activeElement as HTMLElement)
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 }[e.key]
    if (e.key === 'Escape') close()
    else if (e.key === 'Enter' && document.activeElement === field) { const x = [...new Intl.Segmenter().segment(field.value.trim())][0]?.segment; if (x) choose(x) }
    else if (step && on >= 0) all[on + step]?.focus()
    else { if (pop.contains(document.activeElement)) e.stopPropagation(); return }
    e.preventDefault()
    e.stopPropagation()
  }
  const close = () => {
    pop.remove()
    shut = undefined
    document.removeEventListener('mousedown', outside, true)
    document.removeEventListener('keydown', keys, true)
    window.removeEventListener('resize', close)
    if (at.isConnected) at.focus({ preventScroll: true })
  }
  shut = close
  document.body.append(pop)
  document.addEventListener('mousedown', outside, true)
  document.addEventListener('keydown', keys, true)
  window.addEventListener('resize', close)
  ;(pop.querySelector<HTMLElement>('.on') ?? pop.querySelector<HTMLElement>('button'))!.focus()
}

/** The top of a form for a new one: its icon, and its name beside it. */
export function nameRow(fallback: string, hint: string): { el: HTMLElement; name: HTMLInputElement; icon: () => string; suggest: (icon: string) => void } {
  let chosen = '', offered = ''
  const tile: HTMLButtonElement = h('button', { type: 'button', class: 'own-tile', title: tr('Choose an icon'), 'aria-label': tr('Choose an icon'), onclick: () => pickIcon(tile, chosen || offered, x => { chosen = x; if (!x) offered = ''; draw() }) })
  const name = h('input', { class: 'own-name', maxlength: '60', spellcheck: 'false', placeholder: hint, 'aria-label': tr('Name') })
  const draw = () => tile.replaceChildren(chosen || offered || icon(fallback))
  draw()
  return { el: h('div', { class: 'own-head' }, tile, h('label', null, h('span', null, tr('Name')), name)), name, icon: () => chosen || offered, suggest: x => { offered = x; draw() } }
}

const one = (s: string): string => s.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 60)

/** A page about one thing of Still's own, drawn anew whenever something of it changed. What is being written stays. */
export abstract class OwnPage implements DocView {
  el: HTMLElement
  dirty = false
  protected readonly body = h('div', { class: 'au-page' })
  private area?: HTMLTextAreaElement
  private field?: HTMLInputElement
  private poll = 0
  constructor(readonly key: string) { this.el = h('div', { class: 'doc au', tabindex: '-1' }, this.body) }
  abstract label(): string
  /** Has what it shows read again: `now` for a person who came to look, else once in a while. */
  protected abstract read(now: boolean): void
  protected abstract show(): (HTMLElement | null)[]
  protected abstract words(): string
  protected abstract rewrite(text: string): void

  mount(parent: HTMLElement): void {
    if (this.el.parentElement !== parent) parent.append(this.el)
    this.read(true)
    this.draw()
    clearInterval(this.poll)
    this.poll = window.setInterval(() => { if (document.hasFocus()) this.read(false); this.draw() }, 5000)
  }
  unmount(): void { clearInterval(this.poll); this.el.remove() }
  focus(): void { this.el.focus({ preventScroll: true }) }
  dispose(): void { this.unmount() }
  openFind(): void {}
  refresh(): void { this.read(true) }
  draw(): void { if (this.el.isConnected) setKids(this.body, this.show().filter(x => !!x)) }

  protected face(now: string, fallback: string, set: (icon: string) => void): HTMLElement {
    const b: HTMLButtonElement = h('button', { class: 'own-tile', title: tr('Change the icon'), onclick: () => pickIcon(b, now, set) }, now || icon(fallback))
    return b
  }
  /** The name, which a click writes over, as a double-click does in the list. */
  protected title(name: string, set: (name: string) => void): HTMLElement {
    if (this.field) return this.field
    return h('h1', { title: tr('Rename'), onclick: () => {
      const f = this.field = h('input', { class: 'own-name big', maxlength: '60', spellcheck: 'false', value: name, 'aria-label': tr('Name') })
      const end = (keep: boolean) => {
        if (this.field !== f) return
        this.field = undefined
        const x = one(f.value)
        if (keep && x && x !== name) set(x)
        this.draw()
      }
      f.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); end(e.key === 'Enter') } })
      f.addEventListener('blur', () => { if (document.hasFocus()) end(true) })
      this.draw()
      f.focus()
      f.select()
    } }, name)
  }
  edit(): void {
    if (this.area) return
    const a = this.area = h('textarea', { class: 'au-edit', spellcheck: 'true', 'aria-label': tr('Instructions') })
    a.value = this.words()
    a.addEventListener('input', () => { this.dirty = true })
    a.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); this.leave() }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.keep() }
    })
    this.draw()
    a.focus()
  }
  private leave(): void { this.area = undefined; this.dirty = false; this.draw() }
  private keep(): void { const t = this.area?.value.trim(); this.leave(); if (t) this.rewrite(t) }
  /** The person's words, with a way to change them and one to have an agent hold them against what is there. */
  protected told(title: string, none: string, review: { hint: string; run: () => void } | null, can = true): HTMLElement {
    const text = this.words(), open = can && !this.area
    return h('section', null, h('h4', null, title, h('span', { class: 'grow' }), open && review ? h('button', { class: 'au-link', title: review.hint, onclick: review.run }, tr('Review')) : null, open ? h('button', { class: 'au-link', onclick: () => this.edit() }, tr('Edit')) : null),
      this.area ?? h('div', { class: 'au-told' + (text ? '' : ' none') }, text || none),
      this.area ? h('div', { class: 'au-acts' }, h('button', { class: 'btn', onclick: () => this.leave() }, tr('Cancel')), h('button', { class: 'btn primary', onclick: () => this.keep() }, tr('Save'))) : null)
  }
}
