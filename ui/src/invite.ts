// Inviting through Still Cloud: a typed address or a previous contact, with suggestions kept by the account. Whoever is
// invited to the computer already shows with how that stands, and what an invitation gives away is said in red (the
// user's wish): a shared session is a shell, which runs as the computer's own user.
import type { Guest } from './connect'
import { h, ibtn, icon } from './ui'
import { tr } from './words'

export interface Contact { email: string; used: number }

export function inviteDialog(contacts: (email?: string) => Promise<Contact[]>, send: (email: string) => Promise<boolean>, people: () => Guest[]): void {
  const overlay = document.getElementById('overlay')!
  const before = document.activeElement as HTMLElement | null
  let list: Contact[] = [], busy = false, loading = true, failed = false
  const email = h('input', { type: 'email', required: true, autocomplete: 'off', placeholder: tr('Email'), 'aria-label': tr('Email') })
  const suggestions = h('div', { class: 'invite-contacts' }), known = h('p', { class: 'foot', role: 'status', hidden: true })
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const error = h('p', { class: 'foot warn', role: 'alert' })
  const close = () => { if (busy) return; sheet.remove(); scrim.remove(); before?.focus() }
  const go = h('button', { class: 'btn primary', type: 'submit' }, tr('Invite'))
  const cancel = h('button', { class: 'btn', type: 'button', onclick: close }, tr('Cancel'))
  const sheet = h('form', { class: 'sheet invite-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('Invite someone') },
    h('header', null, tr('Invite someone'), h('span', { class: 'grow' }), ibtn('close', tr('Close'), close)),
    h('div', { class: 'invite-body' }, h('p', { class: 'foot' }, tr('They can open the workspaces you share on this computer and type in their sessions. It’s free for them.')),
      h('div', { class: 'invite-risk', role: 'note' }, icon('warn'), h('div', null, h('b', null, tr('This is close to giving them your whole computer')),
        h('p', null, tr('They can run any command on it as you: read, change and delete files far beyond what you share, and use the accounts it’s signed in to. Invite only people you’d hand this computer to.')))),
      email, known, suggestions, error),
    h('footer', null, cancel, go))
  const scrim = h('div', { class: 'scrim', onclick: close })
  const draw = () => {
    const its = people(), typed = its.find(g => same(g.email, email.value)), name = typed?.name || typed?.email || ''
    go.disabled = busy || !email.validity.valid || !!typed?.in
    known.hidden = !typed || !!typed.late
    known.textContent = !typed ? '' : !typed.in ? tr('Already invited. Inviting them again replaces the earlier invitation.')
      : typed.paused ? tr('{name} already has access, which is paused. Resume it in the computer’s details.', { name }) : tr('{name} already has access.', { name })
    const q = email.value.trim().toLowerCase(), pick = (address: string) => () => { email.value = address; draw(); email.focus() }
    const there = its.filter(g => `${g.name ?? ''} ${g.email}`.toLowerCase().includes(q)).map(g => h('div', { class: 'invite-contact' + (g.in ? ' in' : '') },
      h('button', { type: 'button', class: 'invite-pick', title: g.email, disabled: busy || !!g.in, onclick: pick(g.email) }, g.name ? `${g.name} · ${g.email}` : g.email),
      h('span', { class: 'cl-pill' + (g.in && !g.paused ? ' on' : '') }, g.paused ? tr('Paused') : g.in ? tr('Has access') : g.late ? tr('Expired') : tr('Invited'))))
    const already = there.length ? [h('h4', null, tr('Already invited')), h('div', { class: 'invite-list' }, ...there)] : []
    if (loading) { suggestions.replaceChildren(...already, h('p', { class: 'foot' }, tr('Loading…'))); return }
    if (failed) {
      suggestions.replaceChildren(...already, h('p', { class: 'foot' }, tr('Previous contacts couldn’t be loaded.')), h('button', { class: 'btn', type: 'button', onclick: () => void load() }, tr('Try Again')))
      return
    }
    const others = list.filter(c => !its.some(g => same(g.email, c.email))), matches = others.filter(c => c.email.toLowerCase().includes(q))
    suggestions.replaceChildren(...already, ...(others.length ? [h('h4', null, tr('Previous contacts')),
      h('div', { class: 'invite-list' }, ...matches.map(c => h('div', { class: 'invite-contact' },
        h('button', { type: 'button', class: 'invite-pick', title: c.email, disabled: busy, onclick: pick(c.email) }, c.email),
        ibtn('close', tr('Remove {email} from suggestions', { email: c.email }), async () => {
          if (busy) return
          busy = true; draw()
          try { list = await contacts(c.email); error.textContent = '' } catch (e) { error.textContent = (e as Error).message }
          busy = false
          if (sheet.isConnected) { draw(); email.focus() }
        })))), h('p', { class: 'foot' }, tr('Removing a suggestion keeps their existing access.'))] : []))
  }
  const load = async () => {
    loading = true; failed = false; draw()
    try { list = await contacts() } catch { failed = true }
    loading = false
    if (sheet.isConnected) draw()
  }
  sheet.addEventListener('submit', async e => {
    e.preventDefault()
    if (busy || go.disabled || !email.reportValidity()) return
    busy = true; email.disabled = true; cancel.disabled = true; go.disabled = true
    const sent = await send(email.value.trim()).catch(e => { error.textContent = (e as Error).message; return false })
    busy = false; email.disabled = false; cancel.disabled = false
    if (sent) close()
    else if (sheet.isConnected) { draw(); email.focus() }
  })
  sheet.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); close() }
    if (e.key === 'Tab') {
      const focusable = [...sheet.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
      const first = focusable[0], last = focusable.at(-1)
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
    }
  })
  email.addEventListener('input', draw)
  overlay.replaceChildren(scrim, sheet)
  email.focus()
  void load()
}
