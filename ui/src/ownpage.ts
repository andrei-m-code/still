// What the pages and the forms of automations and connectors have in common: an icon that is picked, a name that is
// written over in place, and words of the person's that are edited there.

import { EMOJI } from './emoji'
import { rpc } from './bridge'
import { shows } from './autos'
import { proj, tildify } from './store'
import { h, ibtn, icon, menuAt, type MenuItem, setKids, timeAgo } from './ui'
import type { DocView } from './views'
import { type Constant, tr } from './words'
import { fill, writer } from './write'

const ICONS = [...new Intl.Segmenter().segment('✉️💬✈️📨📣🔔📅⏰📰📝📚🔖🧾💳💰📈📊🛒📦🚚📁🗂️📎🖼️🎵🎬📷🎙️🏠💡🌡️🌦️🔒🔑🛡️🐞🚀⚙️🛠️🧪🤖🧠🐙🐘🐳☁️🌐🔗🎯✅⭐❤️🔥🌱☕🐱')].map(s => s.segment)
/** What one looks for some of them by, where Unicode calls them something else. */
const ALSO: Record<string, string> = { '✉️': 'mail email letter message', '💬': 'chat message talk', '✈️': 'plane telegram send travel', '📨': 'mail email inbox', '📣': 'announce news', '🔔': 'notification alert', '📅': 'date', '⏰': 'time reminder', '📰': 'news brief', '📝': 'notes write', '📚': 'library read', '🧾': 'invoice bill expense', '💳': 'payment bank card', '💰': 'cash bank', '📈': 'stocks growth', '📊': 'statistics data report', '🛒': 'shop buy order', '📦': 'parcel delivery box', '🚚': 'delivery shipping', '📁': 'files', '🖼️': 'image photo', '🎵': 'music song', '📷': 'photo picture', '🎙️': 'podcast record', '💡': 'idea', '🌦️': 'weather', '🔒': 'security private', '🔑': 'password', '🛡️': 'security protect', '🐞': 'bug', '🚀': 'deploy launch ship', '⚙️': 'settings', '🛠️': 'tools build', '🧪': 'test lab', '🤖': 'ai bot', '🧠': 'ai think', '🐙': 'github', '🐳': 'docker', '☁️': 'server', '🌐': 'web internet site', '🎯': 'goal', '✅': 'done task todo', '⭐': 'favorite' }
let shut: (() => void) | undefined

const first = (s: string): string => [...new Intl.Segmenter().segment(s)][0]?.segment ?? ''
const GROUPS: [Constant, string][] = [['Smileys', '😀'], ['People~emoji', '👋'], ['Nature', '🐱'], ['Food', '🍎'], ['Travel', '✈️'], ['Activities', '⚽'], ['Objects', '💡'], ['Symbols', '❤️'], ['Flags', '🏁']]
let every: [face: string, name: string][][] | undefined
/** All there are, by group. One that this system is too old to know would show as an empty box, and is left out. */
function emoji(): [string, string][][] {
  if (every) return every
  let known = (_: string) => true
  try { const r = new RegExp('^\\p{RGI_Emoji}$', 'v'); known = x => r.test(x) } catch { /* older than that */ }
  return every = EMOJI.map(([, all]) => all.split('|').map((x): [string, string] => { const f = first(x); return [f, x.slice(f.length)] }).filter(x => known(x[0])))
}

/** The icons to choose from, by `at`: every emoji, found by its name or by its group. One can be typed or pasted too. */
function pickIcon(at: HTMLElement, now: string, set: (icon: string) => void): void {
  if (shut) { shut(); return }
  const r = at.getBoundingClientRect(), up = innerHeight - r.bottom < 410 && r.top > innerHeight - r.bottom
  const field = h('input', { class: 'own-any', maxlength: '40', spellcheck: 'false', placeholder: tr('Search, or paste an emoji'), 'aria-label': tr('Search, or paste an emoji') })
  const choose = (x: string) => { close(); set(x) }
  const names = new Map(emoji().flat())
  const grid = (list: string[]) => h('div', { class: 'own-grid' }, ...list.map(x => h('button', { type: 'button', class: x === now ? 'on' : '', 'aria-pressed': String(x === now), title: names.get(x) ?? '', onclick: () => choose(x) }, x)))
  const part = (title: string, list: string[]) => h('section', { style: `--rows: ${Math.ceil(list.length / 8)}` }, h('h5', null, title), grid(list))
  const all = [part(tr('Suggested'), ICONS), ...emoji().map((l, i) => part(tr(GROUPS[i][0]), l.map(x => x[0])))]
  const list = h('div', { class: 'own-list' }, ...all)
  const tabs = h('div', { class: 'own-tabs' }, ...GROUPS.map(([name, face], i) => h('button', { type: 'button', title: tr(name), 'aria-label': tr(name), onclick: () => { field.value = ''; look(); list.scrollTop = all[i + 1].offsetTop - list.offsetTop } }, face)))
  const look = () => {
    const words = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean), typed = first(field.value.trim())
    if (!words.length) { list.replaceChildren(...all); return }
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(typed)) { list.replaceChildren(grid([typed])); return }
    const found = emoji().flat().filter(([face, name]) => { const n = ' ' + `${name} ${ALSO[face] ?? ''}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' '); return words.every(w => n.includes(' ' + w)) }).map(x => x[0])
    list.replaceChildren(found.length ? grid(found) : h('p', { class: 'foot' }, tr('No results')))
    list.scrollTop = 0
  }
  field.addEventListener('input', look)
  const pop = h('div', { class: 'upop own-icons', role: 'dialog', 'aria-label': tr('Icon') },
    h('div', { class: 'own-foot' }, field, now ? h('button', { type: 'button', class: 'btn', onclick: () => choose('') }, tr('No Icon')) : null), tabs, list)
  Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 330))}px`, transformOrigin: up ? 'bottom left' : 'top left' }, up ? { bottom: `${innerHeight - r.top + 6}px` } : { top: `${r.bottom + 6}px` })
  const outside = (e: Event) => { if (!pop.contains(e.target as Node) && !at.contains(e.target as Node)) close() }
  const keys = (e: KeyboardEvent) => {
    const on = document.activeElement as HTMLElement, cells = [...list.querySelectorAll<HTMLElement>('button')], i = cells.indexOf(on)
    const side = { ArrowRight: 1, ArrowLeft: -1 }[e.key], down = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (e.key === 'Escape') close()
    else if (e.key === 'Enter' && on === field) { if (field.value.trim()) cells[0]?.click() }
    else if (on === field && down === 1) cells[0]?.focus()
    else if (i >= 0 && side) cells[i + side]?.focus()
    else if (i >= 0 && down) { // the nearest one in the next row, which may be another group's
      const row = (down > 0 ? cells.slice(i + 1) : cells.slice(0, i).reverse()).filter(c => c.offsetTop !== on.offsetTop), top = row[0]?.offsetTop
      const next = row.filter(c => c.offsetTop === top).sort((a, b) => Math.abs(a.offsetLeft - on.offsetLeft) - Math.abs(b.offsetLeft - on.offsetLeft))[0]
      ;(next ?? (down < 0 ? field : on)).focus()
    } else { if (pop.contains(on)) e.stopPropagation(); return }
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
  field.focus()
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
/** A workspace or folder that a connector belongs to, or an automation works in. `key` is its id or its path. */
export interface Linked { key: string; name: string; path: string; /** Where it lies: a workspace may have several folders. */ at: string[]; /** On another computer, where nothing can be revealed. */ far?: boolean; /** The workspace in the Sessions list that it is. Unset, it is only a folder. */ space?: string; note: string; change?: boolean; gone?: boolean }
interface Links { none: string; hint: string; /** What there is to add. Unset, nothing can be changed now. */ menu?: () => MenuItem[]; remove: (key: string) => void; describe: (key: string, note: string) => void; allow?: (key: string, change: boolean) => void }

export abstract class OwnPage implements DocView {
  el: HTMLElement
  dirty = false
  protected readonly body = h('div', { class: 'au-page' })
  private area?: HTMLTextAreaElement
  private ai?: HTMLElement
  private field?: HTMLInputElement
  private poll = 0
  constructor(readonly key: string) {
    this.el = h('div', { class: 'doc au', tabindex: '-1' }, this.body)
    this.el.addEventListener('focus', () => this.area?.focus({ preventScroll: true })) // given to the page, the keyboard goes where one writes
  }
  abstract label(): string
  /** Has what it shows read again: `now` for a person who came to look, else once in a while. */
  protected abstract read(now: boolean): void
  protected abstract show(): (HTMLElement | null)[]
  protected abstract readonly what: 'automation' | 'connector'
  protected abstract instructions(): string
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
  draw(): void {
    if (!this.el.isConnected) return
    const on = document.activeElement
    setKids(this.body, this.show().filter(x => !!x))
    if (on instanceof HTMLElement && on !== document.activeElement && this.body.contains(on)) on.focus({ preventScroll: true }) // a field that was put in again
  }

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
    a.value = this.instructions()
    this.ai = writer(a, this.what, () => this.label())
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
  /** How its words show, and what stands under them. */
  protected shown(text: string): (Node | string)[] { return [text] }
  protected under(): HTMLElement | null { return null }
  /** What stood there before an agent wrote over it. It is offered while they are edited, and nowhere else. */
  protected earlier(): { text: string; at: number } | undefined { return undefined }
  private before(): HTMLElement | null {
    const b = this.earlier()
    return b ? h('button', { class: 'au-link', title: tr('As it was before an agent changed it, {when}', { when: timeAgo(b.at) }), onclick: () => { const a = this.area, x = this.earlier(); if (a && x && !a.readOnly) fill(a, x.text) } }, tr('Previous Version')) : null
  }
  /** The person's words, with a way to change them and one to have an agent hold them against what is there. */
  protected told(title: string, none: string, review: { hint: string; run: () => void } | null, can = true): HTMLElement {
    const text = this.instructions(), open = can && !this.area
    return h('section', null, h('h4', null, title, h('span', { class: 'grow' }), open && review ? h('button', { class: 'au-link', title: review.hint, onclick: review.run }, tr('Review')) : null, open ? h('button', { class: 'au-link', onclick: () => this.edit() }, tr('Edit')) : null),
      this.area ?? h('div', { class: 'au-told' + (text ? '' : ' none') }, ...(text ? this.shown(text) : [none])), this.area ? null : this.under(),
      this.area ? h('div', { class: 'au-acts' }, this.ai!, this.before(), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => this.leave() }, tr('Cancel')), h('button', { class: 'btn primary', onclick: () => this.keep() }, tr('Save'))) : null)
  }
  /** The workspaces and folders, each with a line on what it is, written in its place. */
  protected workspaces(all: Linked[], o: Links): HTMLElement {
    const { menu, allow } = o, plus: HTMLButtonElement | null = menu ? h('button', { class: 'au-link', onclick: () => void menuAt(plus!, menu()) }, tr('Add')) : null
    const access = (x: Linked): HTMLElement | null => {
      if (x.gone) return h('small', { class: 'warn' }, tr('Missing'))
      if (!allow) return null
      const b: HTMLButtonElement = h('button', { class: 'conn-by', disabled: !menu, onclick: () => void menuAt(b, [{ label: tr('Can Look'), checked: !x.change, run: () => allow(x.key, false) }, { label: tr('Can Make Changes'), checked: !!x.change, run: () => allow(x.key, true) }]) }, x.change ? tr('can make changes') : tr('can look'), icon('updown', 'dim'))
      return b
    }
    const go = (x: Linked) => { const p = x.space ? proj(x.space) : undefined; if (p) shows.workspace(p) }
    return h('section', null, h('h4', null, tr('Workspaces'), h('span', { class: 'grow' }), plus),
      all.length ? h('ul', { class: 'own-rows' }, ...all.map(x => h('li', { class: x.space ? 'space' : '', 'data-space': x.space ?? '' }, h('span', { class: 'own-ic' }, icon('folder')),
        h('div', { class: 'grow' }, h('div', { class: 'own-title' }, x.space ? h('button', { title: tr('Open {name}', { name: x.name }), onclick: () => go(x) }, x.name) : h('b', null, x.name), h('small', null, x.space || x.gone ? tr('Workspace') : tr('Folder'))),
          ...x.at.map(p => (x.far ? h('span', { class: 'own-path' }, p) : h('button', { class: 'own-path', title: tr('Reveal in {fileManager}'), onclick: () => void rpc('reveal', { path: p }) }, tildify(p)))),
          this.noting?.key === x.key ? this.noting.field : menu || x.note ? h('button', { class: 'own-note' + (x.note ? '' : ' none'), disabled: !menu, onclick: () => this.describe(x, o) }, x.note || tr('Add a description…')) : null),
        access(x), menu ? ibtn('close', tr('Take out {name}', { name: x.name }), () => o.remove(x.key)) : null, x.space ? h('button', { class: 'au-link', title: tr('Open {name}', { name: x.name }), onclick: () => go(x) }, tr('Open')) : null)))
        : h('p', { class: 'foot' }, o.none))
  }
  private noting?: { key: string; field: HTMLInputElement }
  private describe(x: Linked, o: Links): void {
    const field = h('input', { class: 'own-note', maxlength: '500', value: x.note, placeholder: o.hint, 'aria-label': o.hint })
    const end = (keep: boolean) => {
      if (this.noting?.field !== field) return
      this.noting = undefined
      const note = field.value.replace(/\s+/g, ' ').trim()
      if (keep && note !== x.note) o.describe(x.key, note)
      this.draw()
    }
    field.addEventListener('keydown', e => { e.stopPropagation(); if (!e.isComposing && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); end(e.key === 'Enter') } })
    field.addEventListener('blur', () => { if (document.hasFocus()) end(true) })
    this.noting = { key: x.key, field }
    this.draw()
    field.focus()
  }
}
