// The phone's side of the bridge (ui/src/bridge.ts). It runs before anything else: it puts the native side
// where the page looks for it, and draws here what a desktop draws natively, alerts, prompts and menus, as
// sheets that rise from the bottom. Nothing of ui/src is imported: bridge.ts reads what this sets as it loads.

type Msg = { m: string; a: any }
const w = window as any

/** Android hands messages over as text and answers with __stillReply. iOS has WebKit's handlers already, and
 *  sets __STILL_BOOT__ itself, before the page loads. */
function androidHost(app: { boot(): string; post(message: string): void }) {
  let seq = 0
  const waiting = new Map<number, [(v: string | null) => void, (e: Error) => void]>()
  w.__stillReply = (id: number, value: string | null, error: string | null) => {
    const p = waiting.get(id)
    waiting.delete(id)
    if (p) error == null ? p[0](value) : p[1](new Error(error))
  }
  w.__STILL_BOOT__ = JSON.parse(app.boot())
  return {
    rpc: {
      postMessage: (msg: Msg) => new Promise<string | null>((ok, fail) => {
        waiting.set(++seq, [ok, fail])
        app.post(JSON.stringify({ ...msg, id: seq }))
      }),
    },
    still: { postMessage: (msg: Msg) => app.post(JSON.stringify(msg)) },
  }
}

/** In a browser the page that signed in (web/src/browser.ts) stands where the app does. */
const page = w.__STILL_NATIVE__
const app = w.StillAndroid ? androidHost(w.StillAndroid)
  : page ? { rpc: { postMessage: (msg: Msg) => page.rpc(msg.m, msg.a) }, still: { postMessage: (msg: Msg) => page.send(msg.m, msg.a) } }
  : w.webkit.messageHandlers

// ------------------------------------------------------------ sheets

function el(tag: string, cls = '', ...kids: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  e.append(...kids)
  return e
}
function button(label: string, cls: string, run: () => void): HTMLButtonElement {
  const b = el('button', cls, label) as HTMLButtonElement
  b.type = 'button'
  b.onclick = run
  return b
}

/** What closes each open sheet as backed out of, the one on top last. */
const open: (() => void)[] = []
/** How many sheets are open, and who hears when that changes. */
export const sheets = (): number => open.length
let changed = (): void => {}
export const onSheet = (f: () => void): void => { changed = f }

/** Backs out of the sheet on top, for Android's back button. */
export function closeSheet(): boolean {
  const top = open[open.length - 1]
  top?.()
  return !!top
}

/** A sheet of the screens' own making: `fill` draws it, and `done` closes it with an answer. */
export function sheet<T>(cancelled: T, fill: (done: (v: T) => void) => Node[]): Promise<T> {
  return new Promise(resolve => {
    const done = (v: T) => {
      const i = open.indexOf(cancel)
      if (i < 0) return // answered already
      open.splice(i, 1)
      scrim.remove()
      changed()
      resolve(v)
    }
    const cancel = () => done(cancelled)
    const card = el('div', 'm-sheet')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    const scrim = el('div', 'm-scrim', card)
    scrim.addEventListener('click', e => { if (e.target === scrim) cancel() })
    open.push(cancel)
    card.append(...fill(done))
    document.body.append(scrim)
    changed()
  })
}

const heading = (title: string, message?: string): Node[] => [el('h2', '', title), ...(message ? [el('p', '', message)] : [])]

/** The first button is the one Return would press and the last the one that backs out, as on the desktop. */
function alert(a: { title: string; message: string; buttons: string[]; destructive: number }): Promise<number> {
  const last = a.buttons.length - 1
  return sheet(last, done => [
    ...heading(a.title, a.message),
    ...a.buttons.map((b, i) => button(b, 'm-choice' + (i === a.destructive ? ' danger' : i === 0 ? '' : i === last ? ' cancel' : ' quiet'), () => done(i))),
  ])
}

function prompt(a: { title: string; message: string; fields: { label?: string; value?: string; placeholder?: string; mono?: boolean }[]; ok: string; cancel: string }): Promise<string[] | null> {
  return sheet<string[] | null>(null, done => {
    const inputs = a.fields.map(f => {
      const i = el('input', 'm-input' + (f.mono ? ' mono' : '')) as HTMLInputElement
      i.value = f.value ?? ''
      i.placeholder = f.placeholder ?? ''
      i.autocapitalize = f.mono ? 'off' : 'sentences'
      i.spellcheck = false
      i.setAttribute('autocorrect', 'off')
      return i
    })
    const form = el('form', '',
      ...inputs.flatMap((i, n) => [el('label', '', a.fields[n].label ?? '', i)]),
      el('button', 'm-choice', a.ok),
      button(a.cancel, 'm-choice cancel', () => done(null))) as HTMLFormElement
    form.onsubmit = e => { e.preventDefault(); done(inputs.map(i => i.value)) }
    setTimeout(() => inputs[0]?.focus(), 60)
    return [...heading(a.title, a.message), form]
  })
}

function menu(a: { items: any[] }): Promise<string | null> {
  return sheet<string | null>(null, done => a.items.map(it => {
    if (it.sep) return el('hr')
    if (it.header) return el('h3', '', it.title ?? '')
    const b = button('', 'm-item', () => done(it.id))
    b.append(el('span', 'm-item-text', el('span', '', it.title ?? ''), ...(it.note ? [el('small', '', it.note)] : [])))
    if (it.checked) b.append(el('span', 'm-check', '✓'))
    b.disabled = it.enabled === false
    return b
  }))
}

// ------------------------------------------------------------ the door

const drawn: Record<string, (a: any) => Promise<unknown>> = { alert, prompt, menu, notify: async () => null }

w.__STILL_HOST__ = {
  rpc: { postMessage: (msg: Msg) => (drawn[msg.m] ? drawn[msg.m](msg.a).then(r => JSON.stringify(r)) : app.rpc.postMessage(msg)) },
  // The rest of what a desktop tells its app (the badge, Keep Awake, drag regions) has no one to hear it here.
  still: { postMessage: (msg: Msg) => { if ((page ? /^(w|wa|wb|resize|nudge|detach|badge|language)$/ : /^(w|wa|wb|resize|nudge|detach)$/).test(msg.m)) app.still.postMessage(msg) } },
}

// The web view's own clipboard wants a tap that is still going on, which one that waited for a server no longer is.
if (!page) Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: (text: string) => app.rpc.postMessage({ m: 'clip.write', a: { text } }).then(() => {}),
    readText: () => app.rpc.postMessage({ m: 'clip.read', a: {} }).then((r: string | null) => (r ? JSON.parse(r) : '')),
  },
})
