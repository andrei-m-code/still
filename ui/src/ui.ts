// DOM helpers, icons, and thin wrappers over native menus and alerts.

import { rpc } from './bridge'

type Child = Node | string | number | false | null | undefined | Child[]
type Props = Record<string, any>

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (props) {
    for (const k in props) {
      const v = props[k]
      if (v == null || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v)
      else if (k === 'text') el.textContent = v
      else el.setAttribute(k, v === true ? '' : String(v))
    }
  }
  append(el, kids)
  return el
}
function append(el: Element, kids: Child[]): void {
  for (const k of kids) {
    if (k == null || k === false) continue
    if (Array.isArray(k)) append(el, k)
    else el.append(k instanceof Node ? k : String(k))
  }
}

// 16px stroke icons, drawn for this app.
const paths: Record<string, string> = {
  shell: 'M3 4.75 6.25 8 3 11.25M8.25 11.25h4.75',
  process: 'M1.75 8.5h2.5l1.75-4.75 3 8.5 1.75-3.75h3.5',
  file: 'M4 1.75h4.75L12 5v9.25H4zM8.75 1.75V5H12',
  folder: 'M1.75 3.75h4.5l1.5 1.5h6.5v7.5H1.75z',
  chev: 'M6 3.75 10.25 8 6 12.25',
  down: 'M3.75 6 8 10.25 12.25 6',
  plus: 'M8 3v10M3 8h10',
  close: 'M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5',
  pin: 'M8 10v4.25M5 2.25h6M6 2.25v3.5L4.25 8.5v1.5h7.5V8.5L10 5.75v-3.5',
  split: 'M2.25 3.25h11.5v9.5H2.25zM8 3.25v9.5',
  splitDown: 'M2.25 3.25h11.5v9.5H2.25zM2.25 8h11.5',
  sidebar: 'M2.25 3.25h11.5v9.5H2.25zM6.25 3.25v9.5',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  search: 'M7 11.75a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5zM10.5 10.5l3.25 3.25',
  branch: 'M5 2.5v11M5 13.5a1.5 1.5 0 1 0 0 0zM11 2.5v2.75a3 3 0 0 1-3 3H5',
  diff: 'M5.5 2.5v6M2.5 5.5h6M8.5 12.5h5M4 1.75h6.5L13.5 4.75v6',
  gear: 'M12.72 6.69L14.33 7.05L14.33 8.95L12.72 9.31L12.26 10.41L13.14 11.81L11.81 13.14L10.41 12.26L9.31 12.72L8.95 14.33L7.05 14.33L6.69 12.72L5.59 12.26L4.19 13.14L2.86 11.81L3.74 10.41L3.28 9.31L1.67 8.95L1.67 7.05L3.28 6.69L3.74 5.59L2.86 4.19L4.19 2.86L5.59 3.74L6.69 3.28L7.05 1.67L8.95 1.67L9.31 3.28L10.41 3.74L11.81 2.86L13.14 4.19L12.26 5.59zM10.1 8a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 1 1 4.2 0z',
  appearance: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5zM8 2.25v11.5M8 4.5h3.5M8 7h5.5M8 9.5h5.25M8 12h3.25',
  keyboard: 'M1.75 4.25h12.5v7.5H1.75zM4.25 6.75h.01M6.75 6.75h.01M9.25 6.75h.01M11.75 6.75h.01M5 9.25h6',
  disk: 'M2.25 9.5 4 3.25h8l1.75 6.25v3.25H2.25zM2.25 9.5h11.5M11 11.25h.01',
  warn: 'M8 2.25 14.25 13.5H1.75zM8 6.75v3M8 11.75h.01',
  check: 'M3.5 8.5l3 3 6-7',
  zoom: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  refresh: 'M13.25 8A5.25 5.25 0 1 1 11.7 4.3M13.25 2.25v2.5h-2.5',
  stop: 'M4.25 4.25h7.5v7.5h-7.5z',
  trash: 'M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.1 4.25l.65 8.4c.06.8.66 1.35 1.4 1.35h3.7c.74 0 1.34-.55 1.4-1.35l.65-8.4M6.6 7v4.25M9.4 7v4.25',
  play: 'M5 3.25v9.5L12.5 8z',
  eye: 'M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  canvas: 'M2.25 3.25h11.5v9.5H2.25zM2.25 7h11.5M7.5 7v5.75',
  back: 'M10 3.75 5.75 8 10 12.25',
  history: 'M2.25 8a5.75 5.75 0 1 0 1.7-4.1M2.25 2.75v2.5h2.5M8 5v3l2 1.5',
  arrowDown: 'M8 3v10M4 9l4 4 4-4',
  open: 'M9.5 2.25h4.25V6.5M13.75 2.25 7.5 8.5M12 9.5v4.25H2.25V4H6.5',
  sparkle: 'M8 1.75 9.4 6.6l4.85 1.4-4.85 1.4L8 14.25 6.6 9.4 1.75 8 6.6 6.6z',
}

// Claude's own mark, in its own color, wherever Claude appears.
const CLAUDE = 'M52.4285 162.873L98.7844 136.879L99.5485 134.602L98.7844 133.334H96.4921L88.7237 132.862L62.2346 132.153L39.3113 131.207L17.0249 130.026L11.4214 128.844L6.2 121.873L6.7094 118.447L11.4214 115.257L18.171 115.847L33.0711 116.911L55.485 118.447L71.6586 119.392L95.728 121.873H99.5485L100.058 120.337L98.7844 119.392L97.7656 118.447L74.5877 102.732L49.4995 86.1905L36.3823 76.62L29.3779 71.7757L25.8121 67.2858L24.2839 57.3608L30.6515 50.2716L39.3113 50.8623L41.4763 51.4531L50.2636 58.1879L68.9842 72.7209L93.4357 90.6804L97.0015 93.6343L98.4374 92.6652L98.6571 91.9801L97.0015 89.2625L83.757 65.2772L69.621 40.8192L63.2534 30.6579L61.5978 24.632C60.9565 22.1032 60.579 20.0111 60.579 17.4246L67.8381 7.49965L71.9133 6.19995L81.7193 7.49965L85.7946 11.0443L91.9074 24.9865L101.714 46.8451L116.996 76.62L121.453 85.4816L123.873 93.6343L124.764 96.1155H126.292V94.6976L127.566 77.9197L129.858 57.3608L132.15 30.8942L132.915 23.4505L136.608 14.4708L143.994 9.62643L149.725 12.344L154.437 19.0788L153.8 23.4505L150.998 41.6463L145.522 70.1215L141.957 89.2625H143.994L146.414 86.7813L156.093 74.0206L172.266 53.698L179.398 45.6635L187.803 36.802L193.152 32.5484H203.34L210.726 43.6549L207.415 55.1159L196.972 68.3492L188.312 79.5739L175.896 96.2095L168.191 109.585L168.882 110.689L170.738 110.53L198.755 104.504L213.91 101.787L231.994 98.7149L240.144 102.496L241.036 106.395L237.852 114.311L218.495 119.037L195.826 123.645L162.07 131.592L161.696 131.893L162.137 132.547L177.36 133.925L183.855 134.279H199.774L229.447 136.524L237.215 141.605L241.8 147.867L241.036 152.711L229.065 158.737L213.019 154.956L175.45 145.977L162.587 142.787H160.805V143.85L171.502 154.366L191.242 172.089L215.82 195.011L217.094 200.682L213.91 205.172L210.599 204.699L188.949 188.394L180.544 181.069L161.696 165.118H160.422V166.772L164.752 173.152L187.803 207.771L188.949 218.405L187.294 221.832L181.308 223.959L174.813 222.777L161.187 203.754L147.305 182.486L136.098 163.345L134.745 164.2L128.075 235.42L125.019 239.082L117.887 241.8L111.902 237.31L108.718 229.984L111.902 215.452L115.722 196.547L118.779 181.541L121.58 162.873L123.291 156.636L123.14 156.219L121.773 156.449L107.699 175.752L86.304 204.699L69.3663 222.777L65.291 224.431L58.2867 220.768L58.9235 214.27L62.8713 208.48L86.304 178.705L100.44 160.155L109.551 149.507L109.462 147.967L108.959 147.924L46.6977 188.512L35.6182 189.93L30.7788 185.44L31.4156 178.115L33.7079 175.752L52.4285 162.873Z'

export function icon(name: string, cls = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', name === 'agent' ? '0 0 248 248' : '0 0 16 16')
  svg.setAttribute('class', `i i-${name} ${cls}`)
  svg.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', name === 'agent' ? CLAUDE : paths[name] ?? '')
  if (name === 'more') p.setAttribute('stroke-width', '2.4')
  svg.append(p)
  return svg
}

export const kindIcon = (k: string): string => (k === 'claude' ? 'agent' : k === 'shell' ? 'shell' : 'process')

export function ibtn(name: string, title: string, onclick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  return h('button', { class: 'ibtn ' + cls, title, 'aria-label': title, onclick: (e: MouseEvent) => { e.stopPropagation(); onclick(e) } }, icon(name))
}

// ------------------------------------------------------------ native menus and alerts

export interface MenuItem {
  label?: string; sep?: boolean; header?: boolean; disabled?: boolean; checked?: boolean; key?: string
  /** SF Symbol name shown before the label. */
  icon?: string
  run?: () => void; sub?: MenuItem[]
}

export async function popup(items: (MenuItem | false | null | undefined)[], x: number, y: number): Promise<void> {
  const actions = new Map<string, () => void>()
  let n = 0
  const ser = (list: (MenuItem | false | null | undefined)[]): any[] =>
    list.filter(Boolean).map(it => {
      const m = it as MenuItem
      if (m.sep) return { sep: true }
      const id = String(n++)
      if (m.run) actions.set(id, m.run)
      return { id, title: m.label, enabled: !m.disabled, checked: m.checked, key: m.key, header: m.header, icon: m.icon, sub: m.sub ? ser(m.sub) : undefined }
    })
  const picked = await rpc<string | null>('menu', { items: ser(items), x, y }).catch(() => null)
  if (picked != null) actions.get(picked)?.()
}

export function menuAt(el: Element, items: (MenuItem | false | null | undefined)[]): Promise<void> {
  const r = el.getBoundingClientRect()
  return popup(items, r.left, r.bottom + 4)
}

export function alert(title: string, message: string, buttons: string[] = ['OK'], destructive = -1): Promise<number> {
  return rpc<number>('alert', { title, message, buttons, destructive }).catch(() => buttons.length - 1)
}

export interface Field { label?: string; value?: string; placeholder?: string; mono?: boolean }
export function prompt(title: string, message: string, fields: Field[], ok = 'OK'): Promise<string[] | null> {
  return rpc<string[] | null>('prompt', { title, message, fields, ok }).catch(() => null)
}

let toastEl: HTMLElement | null = null
let toastTimer = 0
let toastDone: (() => void) | undefined
/** A short message at the bottom. An action adds a button; `done` runs once the toast goes without it. */
export function toast(msg: string, err = false, act?: { label: string; run: () => void; done?: () => void }): void {
  closeToast()
  toastEl = h('div', { class: 'toast' + (err ? ' err' : ''), role: 'status' }, msg)
  if (act) {
    toastEl.append(h('button', { class: 'toast-act', onclick: () => { toastDone = undefined; closeToast(); act.run() } }, act.label))
    toastDone = act.done
  }
  document.body.append(toastEl)
  toastTimer = window.setTimeout(closeToast, act ? 6000 : err ? 5000 : 2600)
}
function closeToast(): void {
  clearTimeout(toastTimer)
  toastEl?.remove()
  toastEl = null
  const done = toastDone
  toastDone = undefined
  done?.()
}

export function timeAgo(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 50) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
export function clock(t: number): string {
  const d = new Date(t)
  const today = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return today ? time : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

/** Middle-truncates a path, keeping its distinguishing tail. */
export function midTrunc(s: string, max: number): string {
  if (s.length <= max) return s
  const tail = Math.ceil(max * 0.6)
  return s.slice(0, max - tail - 1) + '…' + s.slice(-tail)
}
