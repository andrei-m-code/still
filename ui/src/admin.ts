// Who is on a server and what is shared there, for its super admins. Whoever has an account has every project.

import { failed, accountHost, accountHosts } from './account'
import { activate } from './actions'
import { boot, rpc } from './bridge'
import { invite, isOnline, watch } from './connect'
import { bubble } from './faces'
import { button, card, field, note, row } from './form'
import { type Project, basename, isAdmin, ws } from './store'
import { type MenuItem, alert, h, ibtn, menuAt, prompt, toast } from './ui'
import { tr } from './words'

interface User { id: string; name: string; login?: string; avatar?: string; admin?: boolean; keeper?: boolean; devices: number; here?: boolean }

const me = (host: string): string | undefined => ws.hosts?.[host]?.person
const local = (host: string, id: string): Project | undefined => ws.projects.find(p => p.shared?.host === host && p.shared.id === id)

// ------------------------------------------------------------ people

export function usersPage(host: string): HTMLElement {
  const page = h('div', null, note(tr('Loading…')))
  const people = h('div')
  let users: User[] = []
  const load = async (): Promise<boolean> => {
    try { users = (await rpc<{ users: User[] }>('users.list', { host })).users } catch (e) { page.replaceChildren(note(String((e as Error).message))); return false }
    paint()
    return true
  }
  const change = async (method: 'users.update' | 'users.remove', args: Record<string, unknown>) => {
    try { await rpc(method, { host, ...args }) } catch (e) { failed(e) }
    await load()
  }
  const more = (u: User): MenuItem[] => [
    { label: tr('Rename…'), run: async () => {
      const v = await prompt(tr('Rename'), '', [{ value: u.name }], tr('Rename'))
      if (v?.[0].trim()) void change('users.update', { id: u.id, name: v[0].trim() })
    } },
    ...(u.login ? [{ label: tr('Set New Password…'), run: async () => {
      const v = await prompt(tr('New password for {name}', { name: u.name }), tr('At least 8 characters. Their devices are signed out, and they sign in again with this.'), [{ label: tr('Password'), mono: true }], tr('Set Password'))
      if (v?.[0]) void change('users.update', { id: u.id, password: v[0] })
    } }] : []),
    { label: tr('Super Admin'), note: tr('Adds people and projects on this server'), checked: !!u.admin, disabled: u.keeper, run: () => void change('users.update', { id: u.id, admin: !u.admin }) },
    { sep: true },
    { label: tr('Remove Account…'), disabled: u.keeper || u.id === me(host), run: async () => {
      if (await alert(tr('Remove {name}?', { name: u.name }), tr('They lose the server and everything on it. Their sessions stay, so others can read what was done.'), [tr('Remove'), tr('Cancel')], 0) !== 0) return
      void change('users.remove', { id: u.id })
    } },
  ]
  const paint = (): void => people.replaceChildren(card(tr('People'), ...users.map(u => {
    const about = [u.login || tr('no login yet'), tr('{n} {n#device|devices}', { n: u.devices }), u.here ? tr('here now') : ''].filter(Boolean).join(' · ')
    return row(u.id === me(host) ? tr('{name} (you)', { name: u.name }) : u.name, about, h('span', { class: 'set-acts' },
      u.admin ? h('span', { class: 'badge super' }, tr('Super admin')) : null,
      ibtn('more', tr('More for {name}', { name: u.name }), e => void menuAt(e.currentTarget as Element, more(u)))), bubble(u.name, u.id, u.avatar, '', 'big'))
  })))
  // Someone who joins while the page is open shows in it.
  const known = () => Object.keys(ws.hosts?.[host]?.people ?? {}).sort().join()
  let seen = known()
  watch(() => { if (page.isConnected && known() !== seen) { seen = known(); void load() } })
  // The form is built once: what is typed in it stays while the people above are read again.
  void load().then(ok => { if (ok) page.replaceChildren(people, addForm(host, load)) })
  return page
}

function addForm(host: string, done: () => Promise<boolean>): HTMLElement {
  const login = field(tr('e.g. ann')), password = field(tr('At least 8 characters'), '', false, 'password')
  const admin = h('button', { class: 'toggle', role: 'switch', 'aria-checked': 'false', 'aria-label': tr('Super admin') })
  admin.addEventListener('click', () => admin.setAttribute('aria-checked', String(admin.classList.toggle('on'))))
  const add = button(tr('Add User'), async () => {
    add.disabled = true
    try {
      await rpc('users.add', { host, login: login.value.trim(), password: password.value, admin: admin.classList.contains('on') })
      toast(tr('{name} can sign in now.', { name: login.value.trim() }))
      login.value = password.value = ''
      await done()
    } catch (e) { failed(e) }
    add.disabled = false
  }, true)
  return h('div', { class: 'set-more' },
    card(tr('Add a user'),
      row(tr('Login'), tr('What they sign in with.'), login),
      row(tr('Password'), tr('Give it to them; they can change it.'), password),
      row(tr('Super admin'), tr('Adds people and projects on this server.'), admin),
      row('', null, add)),
    !boot.web ? null : card(tr('Or send a link'), // for a browser or a phone: the app takes none
      row(tr('Invite link'), tr('Makes an account for one person. It works once, within a week.'), button(tr('Copy Link'), () => void invite(host)))))
}

// ------------------------------------------------------------ projects

export function projectsPage(host: string): HTMLElement {
  const page = h('div')
  const one = (p: Project): HTMLElement => row(p.name, p.roots[0]?.path ?? '', h('span', { class: 'set-acts' },
    button(tr('Rename…'), async () => {
      const v = await prompt(tr('Rename project'), '', [{ value: p.name }], tr('Rename'))
      if (v?.[0].trim()) await rpc('project.update', { host, id: p.shared!.id, name: v[0].trim() }).catch(failed)
    }),
    button(tr('Stop Sharing…'), () => void stopSharing(host, p.shared!.id, p.name))), 'folder')
  const paint = (): void => {
    const all = ws.projects.filter(p => p.shared?.host === host)
    page.replaceChildren(
      all.length ? card(tr('On this server'), ...all.map(one)) : note(tr('No projects yet. Add a workspace on the server to make one.')),
      h('p', null, button(tr('Add Project…'), () => void addProject(host), true)),
      note(tr('Everyone with an account here has every project.')))
  }
  watch(() => { if (page.isConnected) paint() })
  paint()
  return page
}

export async function stopSharing(host: string, id: string, name: string): Promise<void> {
  if (await alert(tr('Stop sharing “{name}”?', { name }), tr('Everyone loses it, and what runs in it is stopped. Its workspace stays as it is.'), [tr('Stop Sharing'), tr('Cancel')], 0) !== 0) return
  try { await rpc('project.remove', { host, id }) } catch (e) { failed(e) }
}

// ------------------------------------------------------------ adding a project

interface Dirs { path: string; parent: string; dirs: string[] }

/** Picks a folder on the server and makes it a project. Answers its id, or nothing when called off. */
export function addProject(host: string): Promise<string | undefined> {
  return new Promise(resolve => {
    const overlay = document.getElementById('overlay')!
    const prev = document.activeElement as HTMLElement | null
    let cur: Dirs | undefined
    const at = field(tr('Workspace on the server'), '', true), name = field(tr('Named after the workspace'))
    const list = h('div', { class: 'folders', role: 'listbox', 'aria-label': tr('Folders') })
    const item = (glyph: string, label: string, path: string) => h('button', { class: 'folder', role: 'option', onclick: () => void go(path) }, h('span', { class: 'glyph' }, glyph), h('span', { class: 'ell' }, label))
    const go = async (path: string) => {
      try { cur = await rpc<Dirs>('host.dirs', { host, path }) } catch (e) { failed(e); return }
      at.value = cur.path
      name.placeholder = basename(cur.path.replace(/\/+$/, '')) || cur.path
      const base = cur.path.replace(/\/+$/, '')
      list.replaceChildren(
        ...(cur.parent ? [item('↑', tr('Up~folder'), cur.parent)] : []),
        ...cur.dirs.map(d => item('›', d, `${base}/${d}`)))
      if (!cur.dirs.length) list.append(h('div', { class: 'empty-side' }, tr('No folders in here.')))
      list.scrollTop = 0
    }
    const close = (id?: string) => { scrim.remove(); sheet.remove(); prev?.focus?.(); resolve(id) }
    const add = button(tr('Add This Workspace'), async () => {
      if (!cur) return
      add.disabled = true
      try {
        const made = await rpc<{ id: string }>('project.add', { host, path: cur.path, name: name.value.trim() })
        close(made.id)
      } catch (e) { failed(e); add.disabled = false }
    }, true)
    at.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void go(at.value.trim()) } })
    const scrim = h('div', { class: 'scrim', onclick: () => close() })
    const sheet = h('div', { class: 'sheet folder-pick', role: 'dialog', 'aria-label': tr('Add a project') },
      h('header', null, h('span', { class: 'grow' }, tr('Add a project')), ibtn('close', tr('Cancel'), () => close())),
      h('div', { class: 'folder-at' }, at),
      list,
      h('div', { class: 'folder-foot' }, name, button(tr('Cancel'), () => close()), add))
    sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } })
    overlay.append(scrim, sheet)
    void go('').then(() => at.focus())
  })
}

/** Adds a project to the server in front, or to the one named, and goes to it: what Open Workspace is there. */
export async function addProjectHere(on?: string): Promise<Project | undefined> {
  let host = on ?? accountHost()
  // With several that answer, as an account's computers on Still Cloud, it is asked which one.
  const able = accountHosts().filter(x => isOnline(x.id) && isAdmin(x.id))
  if (!on && able.length > 1 && able.length <= 4) {
    const i = await alert(tr('Add a project on which computer?'), tr('A project is a workspace there.'), [...able.map(x => x.name), tr('Cancel')])
    if (i < 0 || i >= able.length) return
    host = able[i].id
  }
  if (!host || !isAdmin(host)) { toast(tr('Only a super admin adds projects. Ask one to add yours.'), true); return }
  const id = await addProject(host)
  if (!id) return
  // The server tells of it in a moment.
  for (let i = 0; i < 30 && !local(host, id); i++) await new Promise(done => setTimeout(done, 100))
  const p = local(host, id)
  if (p) activate(p.canvas)
  return p
}
