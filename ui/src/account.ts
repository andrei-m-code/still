// Your account on a server: your picture and name, how you sign in, and your other devices.

import { boot, rpc } from './bridge'
import { isOnline } from './connect'
import { bubble } from './faces'
import { button, card, field, note, row } from './form'
import { type Host, isAdmin, ws } from './store'
import { h, toast } from './ui'
import { tr, type Constant } from './words'

/** The servers there is an account to see on: the one that served this page, or those that answer. */
export const accountHosts = (): Host[] => Object.values(ws.hosts ?? {}).filter(x => !x.off && (boot.web || isOnline(x.id)))

let chosen = ''
export const chooseHost = (id: string): void => { chosen = id }
export const accountHost = (): string | undefined => {
  const all = accountHosts()
  // In a browser a server that doesn't answer is listed too: one that does goes first.
  return (all.find(x => x.id === chosen) ?? all.find(x => isOnline(x.id)) ?? all[0])?.id
}

/** Whether you may open a workspace: on a server that is its owner's to do, and a browser has no folders but those. */
export const mayAdd = (): boolean => !boot.web || accountHosts().some(x => isAdmin(x.id))

export const failed = (e: unknown): void => toast(String((e as Error)?.message ?? e), true)

interface Account { person: string; login: string; name: string; email: string; avatar: string; admin: boolean; fingerprint: string }

export function accountPage(host: string): HTMLElement {
  const page = h('div', null, note(tr('Loading…')))
  const load = async () => {
    let a: Account
    try { a = await rpc<Account>('account', { host }) } catch (e) { page.replaceChildren(note(String((e as Error).message))); return }
    page.replaceChildren(...sections(host, a, load))
  }
  void load()
  return page
}

function sections(host: string, a: Account, load: () => Promise<void>): HTMLElement[] {
  const update = async (patch: Partial<Pick<Account, 'name' | 'email' | 'avatar'>>) => {
    try { await rpc('account.update', { host, ...patch }) } catch (e) { failed(e) }
    await load()
  }
  const name = field(tr('As your team sees you'), a.name), email = field(tr('Optional'), a.email)
  name.addEventListener('change', () => void update({ name: name.value.trim() }))
  email.addEventListener('change', () => void update({ email: email.value.trim() }))

  const picture = h('section', null, h('div', { class: 'set-card' },
    h('div', { class: 'set acct-head' },
      bubble(a.name, a.person, a.avatar, '', 'huge'),
      h('label', null, a.name, h('small', null, [a.login, a.admin ? tr('Owner') : ''].filter(Boolean).join(' · ') || tr('No login yet'))),
      button(tr('Upload Picture…'), () => choosePicture(avatar => void update({ avatar }))),
      a.avatar ? button(tr('Remove'), () => void update({ avatar: '' })) : null),
    h('div', { class: 'set acct-presets', role: 'group', 'aria-label': tr('Pictures to pick from') },
      presets().map((url, i) => h('button', {
        class: 'preset' + (url === a.avatar ? ' on' : ''), title: tr(PRESETS[i][0]), 'aria-label': tr(PRESETS[i][0]), 'aria-pressed': String(url === a.avatar),
        style: `background-image:url("${url}")`, onclick: () => void update({ avatar: url }),
      })))))

  // Signing in: someone who came by an invite has no login yet and picks one.
  const login = field(tr('e.g. ann'), a.login), old = field(tr('Current password'), '', false, 'password'), next = field(tr('At least 8 characters'), '', false, 'password')
  const change = button(a.login ? tr('Change Password') : tr('Set Password'), async () => {
    change.disabled = true
    try {
      await rpc('account.password', { host, login: login.value.trim(), old: old.value, new: next.value })
      toast(a.login ? tr('Password changed.') : tr('You can sign in with it now.'))
      await load()
    } catch (e) { failed(e) }
    change.disabled = false
  }, true)
  next.addEventListener('keydown', e => { if (e.key === 'Enter') change.click() })
  const signin = card(tr('Sign-in'),
    a.login ? row(tr('Login'), null, h('span', { class: 'dim mono' }, a.login)) : row(tr('Login'), tr('What you sign in with, in a browser or the Still app.'), login),
    a.login ? row(tr('Current password'), null, old) : null,
    row(tr('New password'), a.login ? tr('Changing it signs your other devices out.') : null, next),
    row('', null, change))

  const link = h('div', { class: 'set col', hidden: true })
  const apps = card(tr('Still apps'),
    row(tr('Add your phone'), tr('A link for Still on your phone. It works once, within a week.'),
      button(tr('Make Link'), async () => {
        try {
          const r = await rpc<{ link: string }>('account.link', { host })
          const url = field('', r.link, true)
          url.readOnly = true
          link.replaceChildren(h('div', { class: 'acct-link' }, url, button(tr('Copy'), () => void rpc('clip.write', { text: r.link }).then(() => toast(tr('Link copied.')), failed))))
          link.hidden = false
          url.select()
        } catch (e) { failed(e) }
      })),
    link,
    row(tr('Server fingerprint'), tr('An app that signs in with a password shows this before it does. They should match.'), h('span', { class: 'mono fingerprint' }, a.fingerprint)),
    boot.web ? row(tr('Sign out'), tr('This browser forgets its key to the server.'), button(tr('Sign Out'), () => void rpc('web.signout').catch(failed))) : null)

  return [picture, card(tr('Profile'), row(tr('Name'), null, name), row(tr('Email'), tr('Goes on the commits you make on the server.'), email)), signin, apps]
}

// ------------------------------------------------------------ pictures

const SIZE = 96

/** A picture from a file: its middle, square and small, as a server takes it. */
function choosePicture(done: (url: string) => void): void {
  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' }) as HTMLInputElement
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const img = await createImageBitmap(file)
      const side = Math.min(img.width, img.height)
      const g = sheet()
      g.fillStyle = '#fff'
      g.fillRect(0, 0, SIZE, SIZE)
      g.imageSmoothingQuality = 'high'
      g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, SIZE, SIZE)
      img.close()
      done(g.canvas.toDataURL('image/jpeg', .86))
    } catch { toast(tr('That picture can’t be read.'), true) }
  })
  input.click()
}

function sheet(): CanvasRenderingContext2D {
  const c = document.createElement('canvas')
  c.width = c.height = SIZE
  return c.getContext('2d')!
}

type G = CanvasRenderingContext2D
const INK = '#26282b'
const disc = (g: G, x: number, y: number, r: number, color: string, ry = r) => { g.fillStyle = color; g.beginPath(); g.ellipse(x, y, r, ry, 0, 0, Math.PI * 2); g.fill() }
const shape = (g: G, d: string, color: string) => { g.fillStyle = color; g.fill(new Path2D(d)) }
const line = (g: G, d: string, color: string, width: number) => { g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(new Path2D(d)) }
const eyes = (g: G, y: number, gap: number, r = 4.5, color = INK) => { disc(g, 48 - gap, y, r, color); disc(g, 48 + gap, y, r, color) }

/** Pictures of Still's own, for someone who would rather not be a photo or two letters. */
const PRESETS: [Constant, string, (g: G) => void][] = [
  ['Cat', '#e8915a', g => { shape(g, 'M20 62 22 18 44 34ZM76 62 74 18 52 34Z', '#fff6ee'); disc(g, 48, 57, 30, '#fff6ee', 27); eyes(g, 53, 12); shape(g, 'M43 63h10l-5 6z', '#d9646b') }],
  ['Owl', '#5d6fa8', g => { shape(g, 'M20 22 36 30H60L76 22V60a28 28 0 0 1-56 0Z', '#f4f0e6'); disc(g, 35, 47, 12, '#fff'); disc(g, 61, 47, 12, '#fff'); eyes(g, 47, 13, 6); shape(g, 'M42 58h12l-6 11z', '#e2a33c') }],
  ['Frog', '#4f9d78', g => { disc(g, 30, 36, 14, '#d7f0c9'); disc(g, 66, 36, 14, '#d7f0c9'); disc(g, 48, 61, 32, '#d7f0c9', 24); eyes(g, 35, 18, 6); line(g, 'M34 63q14 11 28 0', INK, 4) }],
  ['Robot', '#7a838d', g => { line(g, 'M48 28V16', '#eef1f4', 4); disc(g, 48, 15, 5, '#f0b24a'); shape(g, 'M24 28h48a7 7 0 0 1 7 7v34a7 7 0 0 1-7 7H24a7 7 0 0 1-7-7V35a7 7 0 0 1 7-7Z', '#eef1f4'); eyes(g, 47, 13, 6, '#3b7dd8'); line(g, 'M36 64h24', INK, 4) }],
  ['Ghost', '#8a6db1', g => { shape(g, 'M22 80V46a26 26 0 0 1 52 0v34l-9-7-8 7-9-7-9 7-8-7Z', '#fbf8ff'); eyes(g, 46, 10, 5.5); disc(g, 48, 60, 5, INK, 7) }],
  ['Bear', '#a3714f', g => { disc(g, 27, 30, 13, '#f3dfc8'); disc(g, 69, 30, 13, '#f3dfc8'); disc(g, 48, 54, 30, '#f3dfc8'); disc(g, 48, 66, 15, '#fff7ee', 12); eyes(g, 49, 13); disc(g, 48, 61, 6, INK, 4.5) }],
  ['Rabbit', '#d9718a', g => { disc(g, 34, 28, 9, '#fff4f6', 22); disc(g, 62, 28, 9, '#fff4f6', 22); disc(g, 34, 29, 4, '#f3a9bb', 15); disc(g, 62, 29, 4, '#f3a9bb', 15); disc(g, 48, 62, 26, '#fff4f6', 23); eyes(g, 59, 11); disc(g, 48, 69, 4, '#d9718a', 3) }],
  ['Penguin', '#3f8fae', g => { disc(g, 48, 56, 31, '#22272e', 34); disc(g, 37, 49, 14, '#fff'); disc(g, 59, 49, 14, '#fff'); disc(g, 48, 68, 19, '#fff', 18); eyes(g, 49, 10); shape(g, 'M41 58h14l-7 9z', '#f0a63a') }],
  ['Fox', '#c9523f', g => { shape(g, 'M14 16 40 34H56L82 16 76 58 48 82 20 58Z', '#f29b4b'); shape(g, 'M20 58 38 54 48 82ZM76 58 58 54 48 82Z', '#fff5ea'); eyes(g, 49, 13); disc(g, 48, 78, 5, INK, 4) }],
  ['Planet', '#2f3f63', g => { disc(g, 48, 48, 22, '#f2c46d'); line(g, 'M16 62C2 74 40 70 66 56S98 28 76 32', '#e9e4ff', 5); disc(g, 20, 22, 2.5, '#fff'); disc(g, 76, 76, 3, '#fff'); disc(g, 30, 80, 1.8, '#fff') }],
  ['Summit', '#6fa8d6', g => { disc(g, 70, 28, 11, '#ffe08a'); shape(g, 'M0 82 32 36 52 66 64 50 96 90V96H0Z', '#3f6b5a'); shape(g, 'M23 49 32 36 41 50 34 47 30 52Z', '#fff') }],
  ['Spark', '#2b2e33', g => { shape(g, 'M54 10 22 52H44L40 86 74 40H51Z', '#f7c844') }],
]

let drawn: string[] | undefined
/** The presets as pictures, drawn when first asked for. */
function presets(): string[] {
  return drawn ??= PRESETS.map(([, ground, draw]) => {
    const g = sheet()
    g.fillStyle = ground
    g.fillRect(0, 0, SIZE, SIZE)
    draw(g)
    return g.canvas.toDataURL('image/png')
  })
}
