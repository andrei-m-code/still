// Settings sheet.

import { rpc } from './bridge'
import { commands, conflicts, eventKey, prettyKey, resetTable, bindingOf } from './keymap'
import { save, ws } from './store'
import { terms } from './term'
import { h, ibtn } from './ui'
import { fmtSize } from './views'

export function applyTheme(): void {
  void rpc('appearance', { theme: ws.settings.theme }).catch(() => {})
}

export function openSettings(): void {
  const overlay = document.getElementById('overlay')!
  const prev = document.activeElement as HTMLElement | null
  const st = ws.settings
  const close = () => { overlay.replaceChildren(); prev?.focus?.() }
  const changed = () => { save(); for (const t of terms.values()) t.applySettings() }

  const toggle = (get: () => boolean, set: (v: boolean) => void) => {
    const b = h('button', { class: 'toggle' + (get() ? ' on' : ''), role: 'switch', 'aria-checked': String(get()) })
    b.addEventListener('click', () => { set(!get()); b.classList.toggle('on', get()); b.setAttribute('aria-checked', String(get())); changed() })
    return b
  }
  const text = (get: () => string, set: (v: string) => void, placeholder = '') => {
    const i = h('input', { type: 'text', value: get(), placeholder, spellcheck: 'false' }) as HTMLInputElement
    i.addEventListener('change', () => { set(i.value.trim()); changed() })
    i.addEventListener('keydown', e => e.stopPropagation())
    return i
  }
  const num = (get: () => number, set: (v: number) => void, min: number, max: number, step: number) => {
    const i = h('input', { type: 'number', value: String(get()), min: String(min), max: String(max), step: String(step) }) as HTMLInputElement
    i.addEventListener('change', () => { const v = Math.max(min, Math.min(max, Number(i.value) || get())); i.value = String(v); set(v); changed() })
    i.addEventListener('keydown', e => e.stopPropagation())
    return i
  }
  const row = (label: string, hint: string | null, control: HTMLElement) =>
    h('div', { class: 'set' }, h('label', null, label, hint ? h('small', null, hint) : null), control)

  const theme = h('div', { class: 'seg' })
  const paintTheme = () => theme.replaceChildren(...(['system', 'light', 'dark'] as const).map(t =>
    h('button', { class: st.theme === t ? 'on' : '', onclick: () => { st.theme = t; applyTheme(); paintTheme(); changed() } }, t[0].toUpperCase() + t.slice(1))))
  paintTheme()

  const keys = h('div')
  const paintKeys = () => {
    const bad = conflicts()
    const groups = [...new Set(commands.map(c => c.group))]
    keys.replaceChildren(...groups.flatMap(g => [
      h('h4', null, g),
      ...commands.filter(c => c.group === g).map(c => {
        const b = h('button', { class: 'kb' + (bad.has(c.id) ? ' conflict' : ''), title: 'Click, then press a shortcut. Backspace clears it.' }, prettyKey(bindingOf(c.id)) || '—')
        b.addEventListener('click', () => {
          b.classList.add('rec')
          b.textContent = 'Press keys…'
          const onKey = (e: KeyboardEvent) => {
            e.preventDefault()
            e.stopPropagation()
            if (['Meta', 'Shift', 'Alt', 'Control'].includes(e.key)) return
            window.removeEventListener('keydown', onKey, true)
            if (e.key === 'Escape') { paintKeys(); return }
            st.keys[c.id] = e.key === 'Backspace' ? '' : eventKey(e)
            resetTable()
            save()
            paintKeys()
          }
          window.addEventListener('keydown', onKey, true)
        })
        const reset = st.keys[c.id] !== undefined
          ? h('button', { class: 'tbtn', style: { fontSize: '12px' }, onclick: () => { delete st.keys[c.id]; resetTable(); save(); paintKeys() } }, 'Reset')
          : null
        return h('div', { class: 'set' }, h('label', null, c.label), reset, b)
      }),
    ]))
  }
  paintKeys()

  const storage = h('span', { class: 'dim num' }, '…')
  rpc<number>('run.bytes').then(n => { storage.textContent = fmtSize(n) }).catch(() => { storage.textContent = '' })

  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Settings' },
    h('header', null, h('span', { class: 'grow' }, 'Settings'), ibtn('close', 'Close', close)),
    h('div', { class: 'body' },
      h('h4', null, 'Appearance'),
      row('Theme', null, theme),
      row('Terminal font size', null, num(() => st.fontSize, v => (st.fontSize = v), 9, 24, 1)),
      row('Line height', null, num(() => st.lineHeight, v => (st.lineHeight = v), 1, 2, 0.05)),
      row('Terminal font', 'Leave empty for Berkeley Mono or IBM Plex Mono when installed, otherwise SF Mono.', text(() => st.fontFamily, v => (st.fontFamily = v), 'SF Mono')),
      row('Minimum contrast', 'Raises faint ANSI colors. 1 keeps colors exactly as programs send them.', num(() => st.minContrast, v => (st.minContrast = v), 1, 7, 0.5)),
      h('h4', null, 'Terminal'),
      row('Use Option as Meta', 'Option+arrows move by word, Option+Enter inserts a newline in Claude. Turn off to type accented characters with Option.', toggle(() => st.optionMeta, v => (st.optionMeta = v))),
      h('h4', null, 'Claude Code'),
      row('Status from hooks', 'Passes per-session hooks with --settings so Still knows when Claude is working, done or waiting for you. Nothing is installed in your Claude configuration. Applies to sessions started afterwards.', toggle(() => st.claudeHooks, v => (st.claudeHooks = v))),
      row('Notify when Claude needs you', 'Only while Still is in the background.', toggle(() => st.notifications, v => (st.notifications = v))),
      row('Extra arguments', 'Added to every new or resumed Claude session.', text(() => st.claudeArgs, v => (st.claudeArgs = v), '--model opus')),
      h('h4', null, 'Files'),
      row('External editor', 'App name or bundle ID used by Open in Editor. Empty uses the system default.', text(() => st.editor, v => (st.editor = v), 'Visual Studio Code')),
      h('h4', null, 'Storage'),
      row('Saved terminal history', 'Kept on this Mac until you delete a session’s history. Not encrypted at rest; folder permissions restrict it to your user.', storage),
      keys,
    ))
  overlay.replaceChildren(h('div', { class: 'scrim', onclick: close }), sheet)
  sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } })
  ;(sheet.querySelector('button') as HTMLElement)?.focus()
}
