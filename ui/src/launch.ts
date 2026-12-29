// An agent session's model and effort, chosen over its message box: the models in a list, the effort on a slider.
// Both are taken when the panel closes, so choosing the two costs the agent one restart.

import { defaultEffort, defaultModel, effortOf, effortSlider, modelMenu, setLaunch } from './actions'
import { type Session, agentName, isLive, isWorking, rt } from './store'
import { h, icon, kindIcon } from './ui'
import { tr } from './words'

let shut: (() => void) | null = null

/** Opens the panel by `at`, or closes the one that is open. `then` gets the keyboard back. */
export async function chooseLaunch(s: Session, at: HTMLElement, then: () => void): Promise<void> {
  if (shut) { shut(); return }
  const had = { model: s.model ?? '', effort: s.effort ?? '' }, want = { ...had }
  const r = at.getBoundingClientRect(), up = r.top > innerHeight / 2, def = s.appsOwn ? '' : await defaultModel(s.kind)
  if (shut) return
  const pop = h('div', { class: 'upop launch', role: 'dialog', 'aria-label': tr('Model and Effort') })
  Object.assign(pop.style, { right: `${Math.max(8, innerWidth - r.right - 8)}px`, transformOrigin: up ? 'bottom right' : 'top right' },
    up ? { bottom: `${innerHeight - r.top + 6}px`, maxHeight: `${r.top - 16}px` } : { top: `${r.bottom + 6}px`, maxHeight: `${innerHeight - r.bottom - 16}px` })

  const note = h('div', { class: 'launch-note' })
  const say = () => { note.textContent = isLive(s.id) && isWorking(s.id) && (want.model !== had.model || want.effort !== had.effort) ? tr('{agent} switches when this turn ends.', { agent: agentName(s.kind) }) : '' }
  const draw = async (focus = false) => {
    const list = await modelMenu(s.kind, want.model, def, m => {
      want.model = m
      if (pop.isConnected) void draw(true)
      else void setLaunch(s.id, { model: m }) // named in a dialog, which closed the panel
    }, !!s.host)
    // What a running agent says it came to, when it was given no effort, holds for the model it runs on.
    const told = want.model === had.model && !effortOf(s) && isLive(s.id) && rt(s.id).effort
    const effort = await effortSlider(s.kind, want.model || def, want.effort, told || (s.appsOwn ? '' : await defaultEffort(s.kind, want.model || def)), e => { want.effort = e; say() })
    pop.replaceChildren(
      h('div', { class: 'upop-head' }, icon(kindIcon(s.kind)), h('span', null, tr('Model'))),
      h('div', { class: 'launch-list', role: 'listbox', 'aria-label': tr('Model') }, ...list.filter(m => m.label).map(m =>
        h('button', { role: 'option', 'aria-selected': String(!!m.checked), class: m.checked ? 'on' : '', onclick: () => m.run?.() }, h('span', null, m.label!), m.checked ? icon('check') : null))),
      effort.slider ? slider(effort.slider, effort.value ?? 0, effort.slide!) : h('div', { class: 'launch-note' }, effort.label!), note)
    say()
    if (focus) pop.querySelector<HTMLElement>('.on')?.focus()
  }
  await draw()
  if (shut) return

  const outside = (e: MouseEvent) => { if (!pop.contains(e.target as Node) && !(e.target as Element).closest?.('.launch-chip')) close() }
  const keys = (e: KeyboardEvent) => {
    const rows = [...pop.querySelectorAll<HTMLElement>('.launch-list button')], on = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') close()
    else if (on >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) rows[on + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const close = () => {
    if (!pop.isConnected) return
    const held = pop.contains(document.activeElement)
    pop.remove()
    shut = null
    document.removeEventListener('mousedown', outside, true)
    document.removeEventListener('keydown', keys, true)
    window.removeEventListener('blur', close)
    if (held) then()
    void setLaunch(s.id, want)
  }
  shut = close
  document.body.append(pop)
  document.addEventListener('mousedown', outside, true)
  document.addEventListener('keydown', keys, true)
  window.addEventListener('blur', close)
  pop.querySelector<HTMLElement>('.on')?.focus({ preventScroll: true })
}

/** The levels of effort as stops on a line, with the one it is on named beside it. */
function slider(names: string[], value: number, slide: (n: number) => void): HTMLElement {
  const last = names.length - 1, name = h('span', { class: 'upop-side' })
  const line = h('div', { class: 'launch-line' })
  const input = h('input', { type: 'range', min: 0, max: Math.max(1, last), step: 1, value, disabled: !last, 'aria-label': tr('Effort') })
  const show = () => {
    const n = Number(input.value)
    name.textContent = names[n]
    input.setAttribute('aria-valuetext', names[n])
    line.style.setProperty('--at', String(last ? n / last : 0))
    ;[...line.querySelectorAll('i')].forEach((d, i) => d.classList.toggle('on', i <= n))
  }
  input.addEventListener('input', () => { show(); slide(Number(input.value)) })
  line.append(h('div', { class: 'launch-stops' }, ...names.map(() => h('i'))), input)
  show()
  return h('div', { class: 'upop-sec' }, h('div', { class: 'upop-sec-h' }, h('span', null, tr('Effort')), name), line,
    h('div', { class: 'launch-ends' }, h('span', null, tr('Faster')), h('span', null, tr('Smarter'))))
}
