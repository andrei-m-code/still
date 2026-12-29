// What both pages a browser gets have in common, whether a server serves Still or Still Cloud does: what the
// browser keeps, how a terminal's frames reach the page, and the requests a browser answers itself.

const w = window as any

export interface Env { name: string; os: string; home: string; shell: string }

export const deviceName = (): string => {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const system = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : 'Linux'
  return `${browser} on ${system}`
}

// What the browser keeps. A private window may keep nothing, and then it asks again next time.
export const kept = {
  get(key: string): string { try { return localStorage.getItem(key) ?? '' } catch { return '' } },
  set(key: string, value: string): void { try { localStorage.setItem(key, value) } catch { /* full, or private */ } },
  drop(key: string): void { try { localStorage.removeItem(key) } catch { /* the same */ } },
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
  else if (type === 'R' || type === 'T') still.replay(run, encode(p), type === 'T')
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

/** The requests that are about "this computer", which here is a browser. `undefined`: not one of them. */
export async function local(m: string, a: any): Promise<unknown> {
  switch (m) {
    case 'ready': return null
    case 'run.status': return {}
    case 'clip.write': await copy(a.text); return true
    case 'open.url': if (/^(https?|mailto):/i.test(a.url)) window.open(a.url, '_blank', 'noopener,noreferrer'); return true
    case 'notify': notify(a); return true
    case 'appearance': return true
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
  const s = document.createElement('script')
  s.src = src
  s.onload = () => resolve()
  s.onerror = () => reject(new Error(`${src} could not be loaded.`))
  document.body.append(s)
})

let leaving = false
/** Starts the page over, or goes to another. The page does this by itself, so nothing asks first. */
export function leave(to?: string): void {
  leaving = true
  if (to) location.href = to
  else location.reload()
}

/** The workspace a browser starts from when it has kept none. */
export function workspace(key: string): any {
  let saved: any
  try { saved = JSON.parse(kept.get(key)) } catch { saved = null }
  return saved ?? { v: 1, projects: [], sessions: {}, canvases: {}, active: null, sidebar: { w: 264, hidden: false, mode: 'sessions' }, explorer: {}, settings: {}, hiddenRecent: [] }
}

/** Loads the desktop's own page over this one, which stands where an app's native side does. */
export async function boot(saved: any, env: Env, version: string, rpc: (m: string, a: any) => Promise<unknown>, send: (m: string, a: any) => void): Promise<void> {
  const ua = navigator.userAgent
  w.__STILL_BOOT__ = {
    // The cookie decides: the language may have been changed since on Still Cloud's pages.
    ws: JSON.stringify({ ...saved, settings: { ...saved.settings, language: chosen() } }), home: env.home, worker: '', runs: '', shell: env.shell, version,
    langs: languages(),
    os: /Windows/.test(ua) ? 'windows' : /Linux|CrOS|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : '', web: true,
    debug: kept.get('still.debug') === '1', // for driving the page in a test
  }
  w.__STILL_NATIVE__ = {
    rpc: async (m: string, a: any) => { const r = await rpc(m, a ?? {}); return r === undefined ? null : JSON.stringify(r) },
    send: (m: string, a: any) => { if (m === 'language') language(a.language); else send(m, a) },
  }
  await load('shim.js')
  await load('app.js')
  addEventListener('focus', () => w.__still.focus(true))
  addEventListener('blur', () => w.__still.focus(false))
  // Ctrl+W deletes a word in a terminal, and closes a browser's tab. It asks first then.
  addEventListener('beforeunload', e => { if (!leaving && document.activeElement?.closest('.xterm')) e.preventDefault() })
}
