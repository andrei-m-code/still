// DOM helpers, icons, and thin wrappers over native menus and alerts.

import { rpc } from './bridge'
import { locale } from './lang'
import { tr } from './words'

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

/** Puts `kids` in `el`, keeping each node already there that is the same as the one that would take its place: a
 *  list that redraws often keeps its hover, a press in progress and its animations, and has less to lay out.
 *  A container that `into` names is kept too, and gets its own children the same way. */
export function setKids(el: Element, kids: Node[], into?: (n: Element) => boolean): void {
  const old = [...el.childNodes]
  kids.forEach((k, i) => {
    const o = old[i]
    if (!o) el.append(k)
    else if (o.isEqualNode(k)) return
    else if (into && o instanceof Element && k instanceof Element && into(o) && into(k)) setKids(o, [...k.childNodes], into)
    else o.replaceWith(k)
  })
  for (const o of old.slice(kids.length)) o.remove()
}

/** Puts nodes into an element in this order. One that is there already isn't touched, so what moves on it goes on:
 *  an element taken out and put in again starts no transition. */
export function place(into: Element, nodes: Element[]): void {
  for (const n of [...into.children]) if (!nodes.includes(n)) n.remove()
  nodes.forEach((n, i) => { if (into.children[i] !== n) into.insertBefore(n, into.children[i] ?? null) })
}

/** Makes `old` what `now` is while keeping its elements, so that what CSS moves on them (a bar's width) moves from
 *  where it was. What is kept keeps its own handlers: only for elements whose handlers say the same either way. */
export function morph(old: Element, now: Element): void {
  for (const a of [...old.attributes]) if (!now.hasAttribute(a.name)) old.removeAttribute(a.name)
  for (const a of now.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value)
  const was = [...old.childNodes], want = [...now.childNodes]
  want.forEach((n, i) => {
    const o = was[i]
    if (!o) old.append(n)
    else if (o instanceof Element && n instanceof Element && o.tagName === n.tagName) morph(o, n)
    else if (!o.isEqualNode(n)) o.replaceWith(n)
  })
  for (const o of was.slice(want.length)) o.remove()
}

// 16px stroke icons, drawn for this app.
const paths: Record<string, string> = {
  shell: 'M3 4.75 6.25 8 3 11.25M8.25 11.25h4.75',
  process: 'M1.75 8.5h2.5l1.75-4.75 3 8.5 1.75-3.75h3.5',
  file: 'M4 1.75h4.75L12 5v9.25H4zM8.75 1.75V5H12',
  folder: 'M1.75 5v6.5c0 .7.55 1.25 1.25 1.25h10c.7 0 1.25-.55 1.25-1.25V6.5c0-.7-.55-1.25-1.25-1.25H8.3c-.35 0-.68-.15-.92-.4l-.76-.8a1.25 1.25 0 0 0-.92-.4H3c-.7 0-1.25.55-1.25 1.25z',
  elbow: 'M4.5 3.25V8.5a1.5 1.5 0 0 0 1.5 1.5h5.75M9.5 7.75 11.75 10 9.5 12.25',
  chev: 'M6 3.75 10.25 8 6 12.25',
  down: 'M3.75 6 8 10.25 12.25 6',
  cup: 'M3 6.5h7.75v3.25a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zM10.75 7.5h.9a1.4 1.4 0 0 1 0 2.8h-.9',
  updown: 'M5 6.25 8 3.25l3 3M5 9.75l3 3 3-3',
  gauge: 'M2.25 11.5a5.75 5.75 0 0 1 11.5 0M8 11.5l2.75-3.75',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  undo: 'M6 3.5 3 6.5l3 3M3.25 6.5h6a3.5 3.5 0 0 1 0 7H7',
  close: 'M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5',
  collapse: 'M5.25 2.75h7c.83 0 1.5.67 1.5 1.5v7M4.25 5.25h5.5c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-5.5c-.83 0-1.5-.67-1.5-1.5v-5.5c0-.83.67-1.5 1.5-1.5zM5 9.5h4',
  split: 'M2.25 3.25h11.5v9.5H2.25zM8 3.25v9.5',
  sidebar: 'M2.25 3.25h11.5v9.5H2.25zM6.25 3.25v9.5',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  spark: 'M6.75 3.25c.45 3 1.75 4.3 4.75 4.75-3 .45-4.3 1.75-4.75 4.75C6.3 9.75 5 8.45 2 8c3-.45 4.3-1.75 4.75-4.75zM12.5 1.75c.2 1.2.7 1.7 1.75 1.9-1.05.2-1.55.7-1.75 1.9-.2-1.2-.7-1.7-1.75-1.9 1.05-.2 1.55-.7 1.75-1.9z',
  search: 'M7 11.75a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5zM10.5 10.5l3.25 3.25',
  branch: 'M5 2.5v11M5 13.5a1.5 1.5 0 1 0 0 0zM11 2.5v2.75a3 3 0 0 1-3 3H5',
  diff: 'M5.5 2.5v6M2.5 5.5h6M8.5 12.5h5M4 1.75h6.5L13.5 4.75v6',
  gear: 'M12.72 6.69L14.33 7.05L14.33 8.95L12.72 9.31L12.26 10.41L13.14 11.81L11.81 13.14L10.41 12.26L9.31 12.72L8.95 14.33L7.05 14.33L6.69 12.72L5.59 12.26L4.19 13.14L2.86 11.81L3.74 10.41L3.28 9.31L1.67 8.95L1.67 7.05L3.28 6.69L3.74 5.59L2.86 4.19L4.19 2.86L5.59 3.74L6.69 3.28L7.05 1.67L8.95 1.67L9.31 3.28L10.41 3.74L11.81 2.86L13.14 4.19L12.26 5.59zM10.1 8a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 1 1 4.2 0z',
  appearance: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5zM8 2.25v11.5M8 4.5h3.5M8 7h5.5M8 9.5h5.25M8 12h3.25',
  phone: 'M5 1.75h6a1 1 0 0 1 1 1v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1zM7 11.75h2',
  computer: 'M2.25 3h11.5v7.75H2.25zM5.5 13.5h5M8 10.75v2.75',
  server: 'M2.75 2.75h10.5v4.25H2.75zM2.75 9h10.5v4.25H2.75zM5 4.9h.01M5 11.15h.01',
  keyboard: 'M1.75 4.25h12.5v7.5H1.75zM4.25 6.75h.01M6.75 6.75h.01M9.25 6.75h.01M11.75 6.75h.01M5 9.25h6',
  disk: 'M2.25 9.5 4 3.25h8l1.75 6.25v3.25H2.25zM2.25 9.5h11.5M11 11.25h.01',
  check: 'M3.5 8.5l3 3 6-7',
  refresh: 'M13.25 8A5.25 5.25 0 1 1 11.7 4.3M13.25 2.25v2.5h-2.5',
  stop: 'M4.25 4.25h7.5v7.5h-7.5z',
  windows: 'M2.75 2.75h4.25v4.25h-4.25zM9 2.75h4.25v4.25h-4.25zM2.75 9h4.25v4.25h-4.25zM9 9h4.25v4.25h-4.25z',
  trash: 'M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.1 4.25l.65 8.4c.06.8.66 1.35 1.4 1.35h3.7c.74 0 1.34-.55 1.4-1.35l.65-8.4M6.6 7v4.25M9.4 7v4.25',
  play: 'M5 3.25v9.5L12.5 8z',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  eye: 'M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  canvas: 'M2.25 3.25h11.5v9.5H2.25zM2.25 7h11.5M7.5 7v5.75',
  back: 'M10 3.75 5.75 8 10 12.25',
  history: 'M2.25 8a5.75 5.75 0 1 0 1.7-4.1M2.25 2.75v2.5h2.5M8 5v3l2 1.5',
  person: 'M8 7.25a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M3.25 13.75c.55-2.5 2.4-3.9 4.75-3.9s4.2 1.4 4.75 3.9',
  lines: 'M2.5 3.75h11M2.5 7.75h8.75a2.1 2.1 0 0 1 0 4.2H8.5m1.75-1.75L8.5 11.95l1.75 1.75M2.5 11.95h3',
  chat: 'M4.25 2.75h7.5a1.75 1.75 0 0 1 1.75 1.75v4.75A1.75 1.75 0 0 1 11.75 11H7.5l-3.25 2.5V11A1.75 1.75 0 0 1 2.5 9.25V4.5a1.75 1.75 0 0 1 1.75-1.75z',
  paperclip: 'M12.75 7.5 8 12.25a2.9 2.9 0 0 1-4.1-4.1L9 3.05a1.9 1.9 0 0 1 2.7 2.7L6.75 10.7a.9.9 0 0 1-1.3-1.3L10 4.9',
  copy: 'M6.75 5.75h5.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-5.5a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1zM3.75 10.25a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1h5.5a1 1 0 0 1 1 1',
  mic: 'M8 1.75a2.1 2.1 0 0 1 2.1 2.1v3.9a2.1 2.1 0 0 1-4.2 0v-3.9A2.1 2.1 0 0 1 8 1.75M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.25',
  arrowUp: 'M8 13V3.5M4 7.25 8 3.25l4 4',
  arrowDown: 'M8 3v10M4 9l4 4 4-4',
  mute: 'M4.5 11.25V7.5a3.5 3.5 0 0 1 7 0v3.75M3.25 11.25h9.5M7 13.25h2M2.75 2.75l10.5 10.5',
  pencil: 'M10.6 2.9l2.5 2.5M2.75 13.25l.6-3.1 7.6-7.6a1.1 1.1 0 0 1 1.55 0l.95.95a1.1 1.1 0 0 1 0 1.55l-7.6 7.6z',
  open: 'M9.5 2.25h4.25V6.5M13.75 2.25 7.5 8.5M12 9.5v4.25H2.25V4H6.5',
  people: 'M6 7.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5ZM1.75 13.25c0-2.2 1.9-3.75 4.25-3.75s4.25 1.55 4.25 3.75M10.75 7.25a2 2 0 0 0 0-4M12 9.75c1.35.45 2.25 1.75 2.25 3.5',
  cloud: 'M4.75 12.75a3 3 0 0 1-.4-5.97 3.9 3.9 0 0 1 7.55.9 2.55 2.55 0 0 1-.4 5.07z',
  info: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 7.5v3.25M8 5.1h.01',
  warn: 'M8 2.25 14.25 13.25H1.75zM8 6.5v3.25M8 11.4h.01',
  lock: 'M4 7.25h8v6H4zM5.75 7.25v-2a2.25 2.25 0 0 1 4.5 0v2',
  gift: 'M2.25 5.75h11.5v2.5H2.25zM3.25 8.25v5.25h9.5V8.25M8 5.75v7.75M8 5.75C6.3 5.75 5 4.9 5 3.85c0-.8.6-1.35 1.35-1.35C7.5 2.5 8 4 8 5.75Zm0 0c1.7 0 3-.85 3-1.9 0-.8-.6-1.35-1.35-1.35C8.5 2.5 8 4 8 5.75Z',
  code: 'M5.25 4.5 1.75 8l3.5 3.5M10.75 4.5l3.5 3.5-3.5 3.5M9.25 3l-2.5 10',
  heart: 'M8 13.4 3 8.5a3.1 3.1 0 0 1 0-4.4 3.1 3.1 0 0 1 4.4 0l.6.6.6-.6a3.1 3.1 0 0 1 4.4 0 3.1 3.1 0 0 1 0 4.4Z',
  clock: 'M14.25 8a6.25 6.25 0 1 1-12.5 0 6.25 6.25 0 0 1 12.5 0ZM8 4.5V8l2.4 1.6',
  key: 'M5.25 7.5a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5M7.6 8.4l5.9-5.9M11 5l2 2M5.25 10.75h.01',
  plug: 'M5.6 2v3.2M10.4 2v3.2M3.8 5.2h8.4v2.6a4.2 4.2 0 0 1-8.4 0ZM8 12v2.2',
  globe: 'M14.25 8a6.25 6.25 0 1 1-12.5 0 6.25 6.25 0 0 1 12.5 0ZM1.75 8h12.5M8 1.75c1.8 1.7 2.7 3.8 2.7 6.25S9.8 12.55 8 14.25C6.2 12.55 5.3 10.45 5.3 8S6.2 3.45 8 1.75Z',
}

// Claude's own mark, in its own color, wherever Claude appears.
const CLAUDE = 'M52.4285 162.873L98.7844 136.879L99.5485 134.602L98.7844 133.334H96.4921L88.7237 132.862L62.2346 132.153L39.3113 131.207L17.0249 130.026L11.4214 128.844L6.2 121.873L6.7094 118.447L11.4214 115.257L18.171 115.847L33.0711 116.911L55.485 118.447L71.6586 119.392L95.728 121.873H99.5485L100.058 120.337L98.7844 119.392L97.7656 118.447L74.5877 102.732L49.4995 86.1905L36.3823 76.62L29.3779 71.7757L25.8121 67.2858L24.2839 57.3608L30.6515 50.2716L39.3113 50.8623L41.4763 51.4531L50.2636 58.1879L68.9842 72.7209L93.4357 90.6804L97.0015 93.6343L98.4374 92.6652L98.6571 91.9801L97.0015 89.2625L83.757 65.2772L69.621 40.8192L63.2534 30.6579L61.5978 24.632C60.9565 22.1032 60.579 20.0111 60.579 17.4246L67.8381 7.49965L71.9133 6.19995L81.7193 7.49965L85.7946 11.0443L91.9074 24.9865L101.714 46.8451L116.996 76.62L121.453 85.4816L123.873 93.6343L124.764 96.1155H126.292V94.6976L127.566 77.9197L129.858 57.3608L132.15 30.8942L132.915 23.4505L136.608 14.4708L143.994 9.62643L149.725 12.344L154.437 19.0788L153.8 23.4505L150.998 41.6463L145.522 70.1215L141.957 89.2625H143.994L146.414 86.7813L156.093 74.0206L172.266 53.698L179.398 45.6635L187.803 36.802L193.152 32.5484H203.34L210.726 43.6549L207.415 55.1159L196.972 68.3492L188.312 79.5739L175.896 96.2095L168.191 109.585L168.882 110.689L170.738 110.53L198.755 104.504L213.91 101.787L231.994 98.7149L240.144 102.496L241.036 106.395L237.852 114.311L218.495 119.037L195.826 123.645L162.07 131.592L161.696 131.893L162.137 132.547L177.36 133.925L183.855 134.279H199.774L229.447 136.524L237.215 141.605L241.8 147.867L241.036 152.711L229.065 158.737L213.019 154.956L175.45 145.977L162.587 142.787H160.805V143.85L171.502 154.366L191.242 172.089L215.82 195.011L217.094 200.682L213.91 205.172L210.599 204.699L188.949 188.394L180.544 181.069L161.696 165.118H160.422V166.772L164.752 173.152L187.803 207.771L188.949 218.405L187.294 221.832L181.308 223.959L174.813 222.777L161.187 203.754L147.305 182.486L136.098 163.345L134.745 164.2L128.075 235.42L125.019 239.082L117.887 241.8L111.902 237.31L108.718 229.984L111.902 215.452L115.722 196.547L118.779 181.541L121.58 162.873L123.291 156.636L123.14 156.219L121.773 156.449L107.699 175.752L86.304 204.699L69.3663 222.777L65.291 224.431L58.2867 220.768L58.9235 214.27L62.8713 208.48L86.304 178.705L100.44 160.155L109.551 149.507L109.462 147.967L108.959 147.924L46.6977 188.512L35.6182 189.93L30.7788 185.44L31.4156 178.115L33.7079 175.752L52.4285 162.873Z'

// OpenAI's Blossom for Codex, with the original proportions and clear space.
// Source: https://cdn.openai.com/brand/OpenAI-Logos-2025.zip (OpenAI trademark).
const OPENAI = 'M304.246 294.611V249.028C304.246 245.189 305.687 242.309 309.044 240.392L400.692 187.612C413.167 180.415 428.042 177.058 443.394 177.058C500.971 177.058 537.44 221.682 537.44 269.182C537.44 272.54 537.44 276.379 536.959 280.218L441.954 224.558C436.197 221.201 430.437 221.201 424.68 224.558L304.246 294.611ZM518.245 472.145V363.224C518.245 356.505 515.364 351.707 509.608 348.349L389.174 278.296L428.519 255.743C431.877 253.826 434.757 253.826 438.115 255.743L529.762 308.523C556.154 323.879 573.905 356.505 573.905 388.171C573.905 424.636 552.315 458.225 518.245 472.141V472.145ZM275.937 376.182L236.592 353.152C233.235 351.235 231.794 348.354 231.794 344.515V238.956C231.794 187.617 271.139 148.749 324.4 148.749C344.555 148.749 363.264 155.468 379.102 167.463L284.578 222.164C278.822 225.521 275.942 230.319 275.942 237.039V376.186L275.937 376.182ZM360.626 425.122L304.246 393.455V326.283L360.626 294.616L417.002 326.283V393.455L360.626 425.122ZM396.852 570.989C376.698 570.989 357.989 564.27 342.151 552.276L436.674 497.574C442.431 494.217 445.311 489.419 445.311 482.699V343.552L485.138 366.582C488.495 368.499 489.936 371.379 489.936 375.219V480.778C489.936 532.117 450.109 570.985 396.852 570.985V570.989ZM283.134 463.99L191.486 411.211C165.094 395.854 147.343 363.229 147.343 331.562C147.343 294.616 169.415 261.509 203.48 247.593V356.991C203.48 363.71 206.361 368.508 212.117 371.866L332.074 441.437L292.729 463.99C289.372 465.907 286.491 465.907 283.134 463.99ZM277.859 542.68C223.639 542.68 183.813 501.895 183.813 451.514C183.813 447.675 184.294 443.836 184.771 439.997L279.295 494.698C285.051 498.056 290.812 498.056 296.568 494.698L417.002 425.127V470.71C417.002 474.549 415.562 477.429 412.204 479.346L320.557 532.126C308.081 539.323 293.206 542.68 277.854 542.68H277.859ZM396.852 599.776C454.911 599.776 503.37 558.513 514.41 503.812C568.149 489.896 602.696 439.515 602.696 388.176C602.696 354.587 588.303 321.962 562.392 298.45C564.791 288.373 566.231 278.296 566.231 268.224C566.231 199.611 510.571 148.267 446.274 148.267C433.322 148.267 420.846 150.184 408.37 154.505C386.775 133.392 357.026 119.958 324.4 119.958C266.342 119.958 217.883 161.22 206.843 215.921C153.104 229.837 118.557 280.218 118.557 331.557C118.557 365.146 132.95 397.771 158.861 421.283C156.462 431.36 155.022 441.437 155.022 451.51C155.022 520.123 210.682 571.466 274.978 571.466C287.931 571.466 300.407 569.549 312.883 565.228C334.473 586.341 364.222 599.776 396.852 599.776Z'

// Google Antigravity's mark, from its site's icon, in the blue it stands on.
const ANTIGRAVITY = 'M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z'

/** The agents' own marks, each with the square it is drawn in. The rest are Still's, 16 by 16. */
const MARKS: Record<string, [string, string]> = { agent: ['0 0 248 248', CLAUDE], codex: ['0 0 721 721', OPENAI], agy: ['8 9 96 96', ANTIGRAVITY] }
// What style.css says of them, for where no stylesheet reaches: the color of a mark that has its own, and how much
// OpenAI's is enlarged.
const INK: Record<string, string> = { agent: '#d97757', agy: '#3186ff' }
const GROW: Record<string, number> = { codex: 1.415 }

const pictures = new Map<string, string>()
/** A mark as a picture, for a menu, which draws no SVG: 16 points at three times that, as a `data:` URL. One with no
 *  color of its own is black, to be drawn in the color of the text (`mono`). */
function picture(name: string): string | undefined {
  let url = pictures.get(name)
  const d = MARKS[name]?.[1] ?? paths[name]
  if (url == null && d) {
    const [x, y, w, hgt] = (MARKS[name]?.[0] ?? '0 0 16 16').split(' ').map(Number), c = document.createElement('canvas'), g = c.getContext('2d'), k = GROW[name] ?? 1
    if (!g) return undefined
    c.width = c.height = 48
    g.translate(24, 24); g.scale(k * 48 / w, k * 48 / hgt); g.translate(-x - w / 2, -y - hgt / 2)
    if (MARKS[name]) { g.fillStyle = INK[name] ?? '#000'; g.fill(new Path2D(d)) }
    else { g.lineWidth = 1.5; g.lineCap = g.lineJoin = 'round'; g.stroke(new Path2D(d)) }
    pictures.set(name, (url = c.toDataURL('image/png')))
  }
  return url
}

export function icon(name: string, cls = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', MARKS[name]?.[0] ?? '0 0 16 16')
  svg.setAttribute('class', `i i-${name} ${cls}`)
  svg.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', MARKS[name]?.[1] ?? paths[name] ?? '')
  if (name === 'more') p.setAttribute('stroke-width', '2.4')
  svg.append(p)
  return svg
}

export const kindIcon = (k: string): string => (k === 'claude' ? 'agent' : k === 'codex' || k === 'agy' ? k : k === 'shell' ? 'shell' : 'process')

// A list that redraws between press and release replaces the button under the pointer, and the click is lost.
// The release then goes to the button that took its place, when it is the same one.
let pressed: { el: Element; title: string; x: number; y: number } | null = null
document.addEventListener('pointerdown', e => {
  const b = e.button === 0 ? (e.target as Element | null)?.closest?.('.ibtn') : null
  pressed = b ? { el: b, title: b.getAttribute('title') ?? '', x: e.clientX, y: e.clientY } : null
}, true)
document.addEventListener('pointerup', e => {
  const p = pressed
  pressed = null
  if (!p || p.el.isConnected || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) return
  const now = document.elementFromPoint(e.clientX, e.clientY)?.closest('.ibtn')
  if (now && now.getAttribute('title') === p.title) (now as HTMLElement).click()
}, true)

export function ibtn(name: string, title: string, onclick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  return h('button', { class: 'ibtn ' + cls, title, 'aria-label': title, onclick: (e: MouseEvent) => { e.stopPropagation(); onclick(e) } }, icon(name))
}

/** The circled X that closes a tile and removes a session, drawn as the ring that counts a removal down, which takes
 *  its place. A soft disc, which fills with the theme's own ink under the pointer. */
export function xbtn(title: string, onclick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = ibtn('close', title, onclick, 'shut')
  b.innerHTML = '<svg viewBox="0 0 16 16" class="i" aria-hidden="true"><circle cx="8" cy="8" r="7"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/></svg>'
  return b
}

// ------------------------------------------------------------ native menus and alerts

export interface MenuItem {
  label?: string; sep?: boolean; header?: boolean; disabled?: boolean; checked?: boolean; key?: string
  /** SF Symbol name shown before the label. */
  icon?: string
  /** One of the page's own marks shown before the label, as an agent's logo: `agent`, `codex`, `agy`, `shell`. */
  mark?: string
  /** Six colors drawn before the label as a small picture of a terminal: background, text, accent, then three of its colors. */
  swatch?: string[]
  run?: () => void; sub?: MenuItem[]
  /** A second, smaller line under the label, saying what the item means. */
  note?: string
  /** A slider over named stops instead of an item: `value` is the stop it starts at, `slide` gets the one it's let go at. */
  slider?: string[]; value?: number; slide?: (stop: number) => void
  /** Pictures to pick from, laid out as a grid: `value` is the chosen one, and `slide` gets the one clicked. */
  grid?: { title: string; swatch: string[] }[]
}

export async function popup(items: (MenuItem | false | null | undefined)[], x: number, y: number): Promise<void> {
  const actions = new Map<string, (stop: number) => void>()
  let n = 0
  const ser = (list: (MenuItem | false | null | undefined)[]): any[] =>
    list.filter(Boolean).map(it => {
      const m = it as MenuItem
      if (m.sep) return { sep: true }
      const id = String(n++)
      if (m.run) actions.set(id, m.run)
      if (m.slide) actions.set(id, m.slide)
      return { id, slider: m.slider, grid: m.grid, value: m.value, title: m.label, enabled: !m.disabled, checked: m.checked, key: m.key, header: m.header, note: m.note, icon: m.icon,
        image: m.mark ? picture(m.mark) : undefined, mono: m.mark ? !INK[m.mark] : undefined, swatch: m.swatch, sub: m.sub ? ser(m.sub) : undefined }
    })
  const picked = await rpc<string | null>('menu', { items: ser(items), x, y }).catch(() => null)
  if (picked != null) { const [id, stop] = picked.split(':'); actions.get(id)?.(Number(stop)) }
}

export function menuAt(el: Element, items: (MenuItem | false | null | undefined)[]): Promise<void> {
  const r = el.getBoundingClientRect()
  return popup(items, r.left, r.bottom + 4)
}

export function alert(title: string, message: string, buttons: string[] = ['OK'], destructive = -1): Promise<number> {
  return rpc<number>('alert', { title, message, buttons, destructive, cancel: buttons.lastIndexOf(tr('Cancel')) }).catch(() => buttons.length - 1)
}

export interface Field { label?: string; value?: string; placeholder?: string; mono?: boolean }
export function prompt(title: string, message: string, fields: Field[], ok = 'OK'): Promise<string[] | null> {
  return rpc<string[] | null>('prompt', { title, message, fields, ok, cancel: tr('Cancel') }).catch(() => null)
}

let toastEl: HTMLElement | null = null
let toastTimer = 0
/** `action` puts a button after the message, and keeps it there longer. */
export function toast(msg: string, err = false, action?: { label: string; run: () => void }): void {
  toastEl?.remove()
  toastEl = h('div', { class: 'toast' + (err ? ' err' : ''), role: 'status' }, msg,
    action ? h('button', { onclick: () => { toastEl?.remove(); toastEl = null; action.run() } }, action.label) : null)
  document.body.append(toastEl)
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { toastEl?.remove(); toastEl = null }, action ? 10000 : err ? 5000 : 2600)
}

export function timeAgo(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 50) return tr('just now')
  if (s < 3600) return tr('{n} min ago', { n: Math.round(s / 60) })
  if (s < 86400) return tr('{n} h ago', { n: Math.round(s / 3600) })
  return new Date(t).toLocaleDateString(locale(), { month: 'short', day: 'numeric' })
}
export function clock(t: number): string {
  const d = new Date(t)
  const today = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
  return today ? time : `${d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' })}, ${time}`
}

/** Middle-truncates a path, keeping its distinguishing tail. */
export function midTrunc(s: string, max: number): string {
  if (s.length <= max) return s
  const tail = Math.ceil(max * 0.6)
  return s.slice(0, max - tail - 1) + '…' + s.slice(-tail)
}
