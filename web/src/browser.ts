// What both pages a browser gets have in common, whether a server serves Still or Still Cloud does: what the
// browser keeps, how a terminal's frames reach the page, the requests a browser answers itself, and which page it is:
// the desktop's (ui/), or on a touch screen the phone's (mobile/web).

import { canInstall, install } from './install'

/** The Still this page is of (web/build.mjs). A computer it shows may run another. */
declare const VERSION: string

const w = window as any

export interface Env { name: string; os: string; home: string; shell: string }

export const deviceName = (): string => {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const system = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : apple ? 'iOS' : /Mac/.test(ua) ? 'Mac' : 'Linux'
  return `${browser} on ${system}`
}

/** An iPhone or an iPad, which says it is a Mac, but no Mac has a touch screen. */
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || /Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1

// What the browser keeps. A private window may keep nothing, and then it asks again next time.
export const kept = {
  get(key: string): string { try { return localStorage.getItem(key) ?? '' } catch { return '' } },
  set(key: string, value: string): void { try { localStorage.setItem(key, value) } catch { /* full, or private */ } },
  drop(key: string): void { try { localStorage.removeItem(key) } catch { /* the same */ } },
}

const VIEW = 'still.view'
/** Whether a finger is what points here: a phone's or a tablet's browser. */
const fingers = matchMedia('(pointer: coarse)').matches || /iPhone|iPod|Android.+Mobile/.test(navigator.userAgent) // a phone with a pen or a mouse is one too
/** Whether the page is the phone's. It is for fingers, however wide the screen: the desktop's has menus that open with
 *  a right click and buttons that show under a pointer. Someone who wants that one all the same can have it. */
const phone = fingers && kept.get(VIEW) !== 'desktop' // once: what this page still saves as it goes is its own
export const touch = (): boolean => phone
/** Goes over to the other page. */
function setView(to: 'desktop' | 'phone'): void {
  if (to === 'phone') kept.drop(VIEW)
  else kept.set(VIEW, to)
  leave()
}

export const utf8 = new TextEncoder()
const text = new TextDecoder()
const encode = (bytes: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** The language chosen on Still Cloud's pages or in the app, which this cookie carries between them, before the
 *  browser's own. */
const chosen = (): string | undefined => document.cookie.match(/(?:^|; )still_lang=(\w+)/)?.[1]
export const languages = (): string[] => [chosen() ?? [], navigator.languages].flat()
function language(id?: string): void {
  document.cookie = `still_lang=${id ?? ''}; Path=/; SameSite=Lax; Max-Age=${id ? 31536000 : 0}${location.protocol === 'https:' ? '; Secure' : ''}`
}

/** Hands a terminal's frame to the page, as an app's native side does. */
export function frame(run: string, type: string, p: Uint8Array): void {
  const still = w.__still
  if (type === 'o') still.d(run, encode(p))
  else if (type === 'I') still.info(run, text.decode(p))
  else if (type === 'R' || type === 'T' || type === 'S') still.replay(run, encode(p), type === 'T', type === 'S')
  else if (type === 'r') { if (p.length >= 4) still.size(run, p[0] | (p[1] << 8), p[2] | (p[3] << 8)) }
  else if (type === 'e') still.ev(run, text.decode(p))
  else if (type === 'x') still.exit(run, text.decode(p))
  else if (type === 'c') still.closed(run, text.decode(p))
}

async function copy(s: string): Promise<void> {
  try { await navigator.clipboard.writeText(s); return } catch { /* not allowed here: the old way */ }
  const back = document.activeElement as HTMLElement | null
  const area = document.body.appendChild(document.createElement('textarea'))
  area.value = s
  area.select()
  document.execCommand('copy')
  area.remove()
  back?.focus()
}

function notify(a: { title: string; body: string; sid: string }): void {
  // Permission is asked for in Settings, by a press: a browser turns down a question nobody asked for.
  if (!('Notification' in window) || Notification.permission !== 'granted' || document.hasFocus()) return
  const n = new Notification(a.title, { body: a.body, tag: a.sid, icon: 'icon.png' })
  n.onclick = () => { window.focus(); w.__still.open(a.sid); n.close() }
}

/** Hands a text to the system's own sheet for sharing, or to the clipboard where there is none. */
async function share(text: string): Promise<boolean> {
  try { await navigator.share({ text }); return true } catch (e) { if ((e as Error).name === 'AbortError') return false }
  await copy(text)
  return true
}

/** A page of this site opens in this window where there is only the one, or an installed Still would open a browser that
 *  isn't signed in. So does the account, which leads back here. */
function open(url: string): void {
  if (!/^(https?|mailto):/i.test(url)) return
  const to = new URL(url, location.href)
  if (to.origin === location.origin && (touch() || /^\/account\b/.test(to.pathname))) leave(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

/** The browser's own bars wear the page's color. */
export function tint(color = getComputedStyle(document.body).backgroundColor): void {
  // The page comes with two, one for light and one for dark, for as long as it isn't there yet.
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]')]
  const meta = metas[0] ?? Object.assign(document.createElement('meta'), { name: 'theme-color' })
  for (const other of metas.slice(1)) other.remove()
  meta.removeAttribute('media')
  if (meta.content !== color) meta.content = color
  if (!meta.isConnected) document.head.append(meta)
}

/** How many sessions wait for you: before the page's title, and on the icon of an installed Still. */
export function badge(n: number): void {
  document.title = n ? `(${n}) Still` : 'Still'
  void (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {}) // not installed, or not allowed
}

/** The requests that are about "this computer", which here is a browser. `undefined`: not one of them. */
export async function local(m: string, a: any): Promise<unknown> {
  switch (m) {
    case 'ready': return null
    case 'run.status': return {}
    case 'clip.write': await copy(a.text); return true
    case 'clip.read': return navigator.clipboard.readText().catch(() => '')
    case 'open.url': open(a.url); return true
    case 'share': return share(a.text)
    case 'notify': notify(a); return true
    case 'appearance': tint(a.color); return true
    case 'web.install': return a.go ? install() : canInstall()
    case 'web.view': setView(a.to); return true
    case 'dialog.folder': return null
  }
  return undefined
}

/** What a terminal sends, as the frame it goes out in. `null`: not something for a server. */
export function outgoing(m: string, a: any): [type: string, payload: Uint8Array] | null {
  switch (m) {
    case 'w': return ['i', utf8.encode(a.d)]
    case 'wa': return ['a', utf8.encode(a.d)]
    case 'wb': return ['i', Uint8Array.from(a.d as string, c => c.charCodeAt(0))]
    case 'resize': return ['r', new Uint8Array([a.cols, a.cols >> 8, a.rows, a.rows >> 8])]
    case 'nudge': return ['n', new Uint8Array(0)]
  }
  return null
}

const load = (src: string): Promise<void> => new Promise((resolve, reject) => {
  const style = src.endsWith('.css')
  const node = style ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: src }) : Object.assign(document.createElement('script'), { src })
  node.onload = () => resolve()
  node.onerror = () => reject(new Error(`${src} could not be loaded.`))
  ;(style ? document.head : document.body).append(node)
})

let leaving = false
/** Starts the page over, or goes to another. The page does this by itself, so nothing asks first. */
export function leave(to?: string): void {
  leaving = true
  if (to) location.href = to
  else location.reload()
}

/** What a browser keeps of the page's own, under `key`. The phone's page has another place than the desktop's: how
 *  each looks and what is open in it are its own. */
export const wsKey = (key: string): string => touch() ? key + '.phone' : key
export function dropWorkspace(key: string): void { kept.drop(key); kept.drop(key + '.phone') }

/** The workspace a browser starts from when it has kept none. */
export function workspace(key: string): any {
  let saved: any
  try { saved = JSON.parse(kept.get(wsKey(key))) } catch { saved = null }
  return saved ?? { v: 1, projects: [], sessions: {}, canvases: {}, active: null, sidebar: { w: 264, hidden: false, mode: 'sessions' }, explorer: {}, settings: touch() ? { fontSize: 11, lineHeight: 1.3 } : {}, hiddenRecent: [] }
}

/** What shows on a phone until its screens are there: the browser's own page would be a white one. */
export function splash(): void {
  document.documentElement.classList.toggle('touch', touch())
}
const unveil = (): void => document.getElementById('splash')?.remove()

/** Loads the desktop's own page over this one, or the phone's, which stands where an app's native side does. */
export async function boot(saved: any, env: Env, rpc: (m: string, a: any) => Promise<unknown>, send: (m: string, a: any) => void): Promise<void> {
  const ua = navigator.userAgent
  w.__STILL_BOOT__ = {
    // The cookie decides: the language may have been changed since on Still Cloud's pages.
    ws: JSON.stringify({ ...saved, settings: { ...saved.settings, language: chosen() } }), home: env.home, worker: '', runs: '', shell: env.shell, version: VERSION,
    langs: languages(),
    os: phone ? (apple ? 'ios' : 'android') : /Windows/.test(ua) ? 'windows' : /Linux|CrOS|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : '', web: true,
    debug: kept.get('still.debug') === '1', // for driving the page in a test
  }
  w.__STILL_NATIVE__ = {
    rpc: async (m: string, a: any) => { const r = await rpc(m, a ?? {}); return r === undefined ? null : JSON.stringify(r) },
    send: (m: string, a: any) => { if (m === 'language') language(a.language); else if (m === 'badge') badge(a.n); else send(m, a) },
  }
  if (phone) {
    // Nothing of the desktop's page is there: the phone's screens are made by it.
    for (const id of ['sidebar', 'sb-resize', 'main', 'overlay']) document.getElementById(id)?.remove()
    document.querySelector('link[href="platform.css"]')?.remove()
    await load('mobile.css') // before the page, which reads its colors
    await load('phone.js')
  } else {
    await load('shim.js')
    await load('app.js')
  }
  unveil()
  addEventListener('focus', () => w.__still.focus(true))
  addEventListener('blur', () => w.__still.focus(false))
  // Ctrl+W deletes a word in a terminal, and closes a browser's tab. It asks first then.
  addEventListener('beforeunload', e => { if (!leaving && !phone && document.activeElement?.closest('.xterm')) e.preventDefault() })
}
