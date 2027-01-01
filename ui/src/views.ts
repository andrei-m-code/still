// Documents: file previews, with plain editing in place, and Git diffs.

import { goBack, focusActive } from './actions'
import { boot, mobile, mod, rpc, pc } from './bridge'
import { doing, follow } from './chat'
import { esc, highlight } from './highlight'
import { groups, vkey } from './layout'
import { isOnline } from './connect'
import { type Agent, type Canvas, type View, afterRender, basename, hostOf, rootById, sess, ws } from './store'
import { alert, h, icon, toast } from './ui'
import { tr } from './words'

export interface DocView {
  key: string
  el: HTMLElement
  mount(parent: HTMLElement): void
  unmount(): void
  focus(): void
  dispose(): void
  openFind(): void
  refresh(): void
  label(): string
  /** Starts editing in place, where the document can be edited. */
  edit?(): void
  /** Edits not saved yet. */
  dirty?: boolean
  /** Somebody is in the middle of reading it: scrolled up from its end, something selected, or searched. */
  isRead?(): boolean
}

const docs = new Map<string, DocView>()
/** Set by autopage.ts, which a phone has none of. */
type Maker = (id: string, key: string) => DocView
let autoPage: Maker | undefined, connectorPage: Maker | undefined
export const setAutoPage = (f: Maker): void => { autoPage = f }
/** Set by connpage.ts: a connector's page is an own one as well, by `connector:<id>`. */
export const setConnectorPage = (f: Maker): void => { connectorPage = f }
const ownPage = (id: string): Maker | undefined => (id.startsWith('connector:') ? connectorPage : autoPage)

export function docFor(v: Exclude<View, { t: 's' }>): DocView {
  const key = vkey(v)
  let d = docs.get(key)
  if (!d) docs.set(key, (d = v.t === 'f' ? (v.auto && ownPage(v.auto) ? ownPage(v.auto)!(v.auto, key) : v.chat ? new ChatView(v.path, v.name ?? tr('Conversation'), v.chat, v.of) : new FileView(v.root, v.path, v.of)) : new DiffView(v.root, v.path, v.kind)))
  return d
}

export function dropDoc(key: string): void {
  docs.get(key)?.dispose()
  docs.delete(key)
}

/** A canvas is going: the files and diffs it held are let go of with it. */
export function dropDocs(c: Canvas): void {
  for (const v of [...groups(c.tree).flatMap(g => g.tabs), ...(c.gridViews ?? [])]) if (v.t !== 's') dropDoc(vkey(v))
}

/** Asks before a document with unsaved edits is closed. Resolves to whether to go on. */
export async function mayClose(key: string): Promise<boolean> {
  const d = docs.get(key)
  if (!d?.dirty) return true
  return await alert(tr('Discard your changes to {label}?', { label: d.label() }), tr('They haven’t been saved.'), [tr('Discard'), tr('Cancel')], 0) === 0
}

export const isRead = (key: string): boolean => !!docs.get(key)?.isRead?.()
/** Whether the keyboard is in it. */
export const hasKeys = (key: string): boolean => !!docs.get(key)?.el.contains(document.activeElement)

/** Whether a document has edits that aren't saved. */
export const unsaved = (): boolean => [...docs.values()].some(d => d.dirty)

export function refreshDocs(): void {
  for (const d of docs.values()) if (d.el.isConnected) d.refresh()
}

export const absPath = (rootId: string, rel: string): string => {
  if (rootId === '/') return '/' + rel
  const base = rootId === '~' ? boot.home : rootById(rootId)?.root.path
  return base ? (rel ? `${base}/${rel}` : base) : rel
}

const SECRET_KEY = /(key|token|secret|passw|auth|credential|cookie|session)/i
/** Hides likely secrets in settings files. Returns null when nothing was hidden. */
function redact(path: string, text: string): string | null {
  const name = basename(path)
  if (/^\.env(\..*)?$/.test(name)) {
    let hit = false
    const out = text.replace(/^(\s*(?:export\s+)?[\w.-]+\s*=\s*)(.+)$/gm, (_m, k) => { hit = true; return k + '••••••' })
    return hit ? out : null
  }
  if (!/(^settings(\.local)?\.json$|^\.mcp\.json$|^\.claude\.json$)/.test(name)) return null
  let hit = false
  const walk = (v: any, secret: boolean): any => {
    if (Array.isArray(v)) return v.map(x => walk(x, secret))
    if (v && typeof v === 'object') {
      const o: any = {}
      for (const k in v) o[k] = walk(v[k], secret || SECRET_KEY.test(k) || k === 'env' || k === 'headers')
      return o
    }
    if (secret && typeof v === 'string' && v.length) { hit = true; return '••••••' }
    return v
  }
  try {
    const out = JSON.stringify(walk(JSON.parse(text), false), null, 2)
    return hit ? out + '\n' : null
  } catch { return null }
}

/** Taken out of the page and put in again, as a redraw of the tiles does, whatever scrolls starts at its top. This one
 *  goes back to where it was; asked for as it is put in, before it shows. */
export function keepPlace(el: HTMLElement): () => void {
  let left = 0, top = 0
  el.addEventListener('scroll', () => { if (el.clientHeight) { left = el.scrollLeft; top = el.scrollTop } }, { passive: true })
  const back = () => { el.scrollLeft = left; el.scrollTop = top }
  return () => afterRender(back)
}

abstract class Base implements DocView {
  el: HTMLElement
  protected body: HTMLElement
  protected banner?: HTMLElement
  protected loaded = false
  protected mtime = 0
  private poll = 0
  private find?: HTMLElement
  /** For what grows at its end: stays with it until you scroll up. */
  protected end?: ReturnType<typeof follow>
  private readonly back: () => void
  /** Looks for what Find holds again, where it is: the lines it marked are gone when the view is drawn anew. */
  protected refind?: () => void
  constructor(readonly key: string, readonly root: string, readonly path: string) {
    this.body = h('div', { class: 'code' })
    this.el = h('div', { class: 'doc', tabindex: '-1' }, this.body)
    this.back = keepPlace(this.el)
    this.el.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.metaKey) { e.preventDefault(); goBack(); focusActive() }
      // Find in Pane is Ctrl+Shift+F on Windows, so that it works in a terminal. In a file, Ctrl+F does as well.
      if (pc && mod(e) && !e.shiftKey && e.code === 'KeyF') { e.preventDefault(); this.openFind() }
    })
  }
  abstract load(): Promise<void>
  abstract label(): string
  mount(parent: HTMLElement): void {
    if (this.el.parentElement !== parent) { parent.append(this.el); this.back(); if (this.end) afterRender(this.end.back) }
    if (this.find && this.find.parentElement !== parent) parent.append(this.find) // the find bar sits beside the view
    if (!this.loaded) { this.loaded = true; void this.load() }
    clearInterval(this.poll)
    this.poll = window.setInterval(() => {
      if (this.looking || (mobile ? document.hidden : !document.hasFocus())) return
      this.looking = true
      void Promise.resolve(this.tick()).finally(() => { this.looking = false })
    }, 3000)
  }
  unmount(): void { clearInterval(this.poll); this.el.remove(); this.find?.remove() }
  focus(): void { this.el.focus({ preventScroll: true }) }
  dispose(): void { this.unmount() }
  isRead(): boolean {
    const sel = getSelection()
    return !!this.find || (!!this.end && !this.end.stuck()) || (!!sel && !sel.isCollapsed && this.el.contains(sel.anchorNode))
  }
  refresh(): void { void this.load() }
  /** Every 3 s while it shows and Still is in front. On a slow line the look before may still be on its way. */
  protected tick(): void | Promise<void> { return this.load() }
  private looking = false
  protected setBanner(text: string | null, warn = false, actions: HTMLElement[] = []): void {
    this.banner?.remove()
    this.banner = undefined
    if (!text) return
    // The box is right-to-left so long paths lose their start; the text itself stays left-to-right.
    this.banner = h('div', { class: 'banner' + (warn ? ' warn' : '') }, h('span', { class: 'grow' }, h('bdi', { dir: 'ltr' }, text)), ...actions)
    this.el.prepend(this.banner)
  }
  protected note(text: string): void {
    this.body.innerHTML = ''
    this.body.append(h('div', { class: 'note' }, text))
    this.refind?.()
  }
  openFind(): void {
    if (this.find) { this.find.querySelector('input')!.select(); return }
    const input = h('input', { type: 'text', placeholder: tr('Find'), spellcheck: 'false' }) as HTMLInputElement
    const cnt = h('span', { class: 'cnt' })
    let hits: HTMLElement[] = []
    let i = -1
    const say = () => { cnt.textContent = !hits.length ? (input.value ? tr('No results') : '') : i < 0 ? tr('{n} found', { n: hits.length }) : tr('{i} of {n}', { i: i + 1, n: hits.length }) }
    // A line of code is searched without its number, a conversation message by message. `stay`: the view was
    // drawn again under the same search, which keeps its place and doesn't scroll.
    const run = (stay = false) => {
      hits.forEach(x => x.classList.remove('hit'))
      hits = []
      const q = input.value.toLowerCase(), talk = this.body.classList.contains('talk')
      if (q) for (const el of talk ? this.body.children : this.body.querySelectorAll('.ln')) {
        if (((talk ? el : el.lastElementChild)?.textContent ?? '').toLowerCase().includes(q)) hits.push(el as HTMLElement)
      }
      hits.forEach(x => x.classList.add('hit'))
      if (stay) { i = Math.min(i, hits.length - 1); say() } else { i = -1; step(1) }
    }
    const step = (d: number) => {
      if (hits.length) {
        i = i < 0 && d < 0 ? hits.length - 1 : (i + d + hits.length) % hits.length
        hits[i].scrollIntoView({ block: 'center' })
      }
      say()
    }
    this.refind = () => run(true)
    input.addEventListener('input', () => run())
    input.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
      if (e.key === 'Escape') { e.preventDefault(); hits.forEach(x => x.classList.remove('hit')); this.refind = undefined; this.find?.remove(); this.find = undefined; this.focus() }
    })
    this.find = h('div', { class: 'findbar' }, input, cnt)
    this.el.parentElement?.append(this.find)
    input.focus()
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|tiff?|heic|heif|avif)$/i

class FileView extends Base {
  private text = ''
  /** The text the lines on screen were drawn from. */
  private drawn = ''
  private reveal = false
  private source = false
  // Editing in place: a plain text area over the same text. ⌘S saves, Esc leaves.
  private editable = false
  private area?: HTMLTextAreaElement
  private stale = false
  private crlf = false
  dirty = false
  /** `of` is the session on another computer whose background command writes this file: it is read by way of that. */
  constructor(root: string, path: string, private readonly of?: string) {
    super(vkey({ t: 'f', root, path }), root, path)
    if (root === '/') this.end = follow(this.el) // an output log
  }
  private ask(path: string, max = 0): Promise<any> {
    if (this.of) return rpc<any>('session.output', { host: sess(this.of)?.host, session: this.of, path, max })
    return max ? rpc<any>('fs.read', { path, max, host: hostOf(this.root) }) : rpc<any>('fs.stat', { path, host: hostOf(this.root) })
  }
  label(): string { return basename(this.path) }
  async load(): Promise<void> {
    const abs = absPath(this.root, this.path)
    if (this.of && !isOnline(sess(this.of)?.host)) { if (!this.text) this.note(tr('Offline')); return }
    const st = await this.ask(abs).catch(() => null)
    if (this.area) { // being edited: the text stays, and a change on disk is only pointed out
      if (!this.stale && (!st?.exists || st.mtime !== this.mtime)) { this.stale = true; this.editBanner() }
      return
    }
    if (!st?.exists) {
      this.editable = false
      if (this.text || this.el.classList.contains('pic')) this.setBanner(tr('Deleted from disk. Showing its last content.'), true)
      else this.note(tr('This file no longer exists.'))
      return
    }
    if (st.mtime === this.mtime) return
    this.mtime = st.mtime
    this.editable = false // until the text is read again, whole
    const image = IMAGE.test(this.path) && !this.source
    this.el.classList.toggle('pic', image)
    const host = image ? hostOf(this.root) : undefined
    if (host) { // it comes whole, in one message
      const type = this.path.split('.').pop()!.toLowerCase()
      const r = await rpc<{ data?: string; big?: boolean; error?: string }>('fs.bytes', { path: abs, host }).catch(e => ({ error: String((e as Error).message ?? e) } as { data?: string; big?: boolean; error?: string }))
      if (r.error) this.mtime = 0
      if (r.data) this.showImage(`data:image/${type === 'svg' ? 'svg+xml' : type === 'jpg' ? 'jpeg' : type === 'ico' ? 'x-icon' : type};base64,${r.data}`, st.size)
      else this.note(r.error ?? tr('Still can’t show this image · {size}', { size: fmtSize(st.size) }))
      return
    }
    if (image) { this.showImage((boot.img ?? 'still-img://') + abs.split('/').map(encodeURIComponent).join('/') + '?m=' + st.mtime, st.size); return }
    const r = await this.ask(abs, 2 << 20).catch((e: Error) => ({ error: e.message }))
    // What couldn't be read is read at the next look: a server that was away for a moment is back by then.
    if (r.error) { this.mtime = 0; this.note(r.error === 'Permission denied' ? tr('Still can’t read this file. Check its permissions.') : r.error); return }
    if (r.bin) { this.note(tr('Binary file · {size}. Open it in another app to view it.', { size: fmtSize(r.size) })); return }
    const scroll = this.el.scrollTop
    this.text = r.text
    const hidden = this.reveal ? null : redact(this.path, r.text)
    const shown: string = hidden ?? r.text
    const old = this.body.firstElementChild?.classList.contains('ln') ? this.drawn : ''
    if (shown !== old) { // the same text again (a file touched, a log past what is read of it) leaves what shows alone
      // An output log only grows: its new lines go under the ones that show, from the last line that was whole.
      const from = this.root === '/' && old && shown.startsWith(old) ? old.lastIndexOf('\n') + 1 : 0
      if (from && from < old.length) this.body.lastElementChild!.remove()
      const first = from ? this.body.childElementCount : 0
      const rest = shown.slice(from)
      const lines = highlight(rest.endsWith('\n') ? rest.slice(0, -1) : rest, this.path)
      let html = ''
      for (let i = 0; i < lines.length; i++) html += `<div class="ln"><span class="n">${first + i + 1}</span><span>${lines[i] || ' '}</span></div>`
      if (from) this.body.insertAdjacentHTML('beforeend', html)
      else this.body.innerHTML = html
      this.drawn = shown
      this.refind?.()
    }
    if (this.end?.stuck()) this.end.settle()
    else this.el.scrollTop = scroll
    const rt = rootById(this.root)?.root
    const wt = rt?.git?.worktree ? tr('Worktree {name}', { name: rt.name }) + (rt.git.branch ? ' · ' + rt.git.branch : '') : null
    if (hidden) {
      this.setBanner(tr('Values that look like secrets are hidden.'), false, [h('button', { class: 'btn', onclick: () => { this.reveal = true; this.mtime = 0; void this.load() } }, tr('Show'))])
    } else if (r.trunc) this.setBanner(tr('Showing the first {part} of {size}.', { part: fmtSize(2 << 20), size: fmtSize(r.size) }), true)
    else if (IMAGE.test(this.path)) this.setBanner(tr('SVG source'), false, [this.toggle(tr('Show Image'))])
    else this.setBanner(wt)
    // A text area holds line feeds alone. Windows line endings are put back on save; a file that mixes endings, or
    // isn't UTF-8, can't be written back as it was, so it is only read.
    this.crlf = r.text.includes('\r')
    const lf = this.crlf ? r.text.replace(/\r\n/g, '\n') : r.text
    const same = !this.crlf || (!lf.includes('\r') && lf.replace(/\n/g, '\r\n') === r.text)
    this.editable = !hidden && !r.trunc && !r.lossy && same && this.root !== '/' // whole, as it is on disk, and not an output log
  }

  edit(): void {
    if (this.area) { this.area.focus(); return }
    if (!this.editable) { toast(tr('This file can’t be edited here.'), true); return }
    const area = this.area = h('textarea', { class: 'edit', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': tr('Edit {label}', { label: this.label() }) }) as HTMLTextAreaElement
    area.value = this.text
    area.addEventListener('input', () => { if (!this.dirty) { this.dirty = true; this.editBanner() } })
    area.addEventListener('keydown', e => {
      if (mod(e) && !e.shiftKey && !e.altKey && e.code === 'KeyS') { e.preventDefault(); e.stopPropagation(); void this.save() }
      else if (e.key === 'Escape' && !e.metaKey) { e.preventDefault(); e.stopPropagation(); void this.leave() }
      else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '\t') }
    })
    const top = this.el.scrollTop
    this.body.replaceChildren(area)
    this.el.classList.add('editing')
    this.editBanner()
    area.setSelectionRange(0, 0)
    area.scrollTop = top
    area.focus()
  }
  private editBanner(): void {
    const b = (label: string, run: () => void, primary = false) => h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: run }, label)
    if (this.stale) this.setBanner(tr('This file changed on disk while you were editing.'), true, [b(tr('Overwrite'), () => void this.save(true)), b(tr('Reload'), () => this.done())])
    else if (this.dirty) this.setBanner(tr('Edited'), false, [b(tr('Save'), () => void this.save(), true), b(tr('Discard'), () => void this.leave())])
    else this.setBanner(tr('Editing'), false, [b(tr('Done'), () => void this.leave())])
  }
  private async save(over = false): Promise<void> {
    const area = this.area
    if (!area || (!this.dirty && !over)) return
    const typed = area.value
    const text = this.crlf ? typed.replace(/\n/g, '\r\n') : typed
    const r = await rpc<any>('fs.write', { path: absPath(this.root, this.path), text, mtime: over ? undefined : this.mtime, host: hostOf(this.root) }).catch((e: Error) => ({ error: e.message }))
    if (r.conflict) { this.stale = true; this.editBanner(); return }
    if (r.error) { toast(r.error, true); return }
    this.mtime = r.mtime
    this.text = text
    this.stale = false
    this.dirty = area.value !== typed // typed on while it saved
    this.editBanner()
  }
  /** Esc and Done: back to the preview, after asking about edits that aren't saved. */
  private async leave(): Promise<void> {
    if (this.dirty && await alert(tr('Discard your changes to {label}?', { label: this.label() }), tr('They haven’t been saved.'), [tr('Discard'), tr('Keep Editing')], 0) !== 0) { this.area?.focus(); return }
    this.done()
  }
  private done(): void {
    const had = this.el.contains(document.activeElement)
    this.area = undefined
    this.dirty = this.stale = false
    this.el.classList.remove('editing')
    this.mtime = 0
    void this.load()
    if (had) this.focus()
  }

  // Fits the pane, never enlarged past its own size. Click for actual size; transparency shows on a soft checkerboard.
  private showImage(src: string, size: number): void {
    const img = h('img', { src, alt: basename(this.path), draggable: 'false' }) as HTMLImageElement
    const frame = h('div', { class: 'pic-frame', title: tr('Click to toggle actual size') }, img)
    frame.addEventListener('click', () => frame.classList.toggle('actual'))
    img.addEventListener('load', () => {
      const svg = /\.svg$/i.test(this.path)
      this.setBanner(`${img.naturalWidth} × ${img.naturalHeight} · ${fmtSize(size)}`, false, svg ? [this.toggle(tr('Show Source'))] : [])
    })
    img.addEventListener('error', () => { this.setBanner(null); this.note(tr('Still can’t show this image · {size}', { size: fmtSize(size) })) })
    this.body.replaceChildren(frame)
  }

  private toggle(label: string): HTMLElement {
    return h('button', { class: 'btn', onclick: () => { this.source = !this.source; this.mtime = 0; void this.load() } }, label)
  }
}

// A subagent's conversation, read-only and following new messages.
export interface ChatEntry { r: 'u' | 'a' | 'tool' | 'res' | 'mark'; t?: string; n?: string; a?: string; err?: boolean; agent?: object }

class ChatView extends Base {
  private next = 0
  private count = 0
  private first = true
  private reading = false
  /** `sid` is the session it belongs to when that is on another computer, which finds the conversation by its id. */
  constructor(path: string, private readonly name: string, private readonly of: true | Agent, private readonly sid?: string) {
    super(vkey({ t: 'f', root: '/', path }), '/', path)
    this.body.className = 'talk'
    this.end = follow(this.el)
  }
  label(): string { return this.name }
  async load(): Promise<void> {
    if (this.reading) return // one that is still on its way brings the same
    this.reading = true
    try { await this.read() } finally { this.reading = false }
  }
  private async read(): Promise<void> {
    const host = this.sid && sess(this.sid)?.host
    if (this.sid && !isOnline(host)) { if (!this.count) this.note(tr('Offline')); return }
    let old = false
    const r = await rpc<{ entries: ChatEntry[]; next: number; reset: boolean; error?: string }>(host ? 'session.helper' : this.of === true ? 'claude.chat' : 'session.chat',
      { ...(host ? { host, session: this.sid, id: this.path, kind: this.of === true ? undefined : this.of } : this.of === true ? { path: '/' + this.path } : { kind: this.of, id: this.path }), from: this.next }).catch((e: any) => { old = /doesn.t know/.test(String(e?.said ?? e?.message)); return null })
    if (old) { this.note(tr('{name} needs a newer Still for this. It gets it when Still opens there.', { name: ws.hosts?.[host!]?.name ?? tr('Server') })); return }
    if (!r || r.error) { if (!this.count) this.note(tr('This conversation isn’t on disk yet. It appears once the subagent starts writing.')); return }
    if (r.reset || !this.count) { this.body.replaceChildren(); this.count = 0; this.first = true }
    this.next = r.next
    if (!r.entries.length) return
    if (!this.count) this.setBanner(tr('Read-only. It follows the subagent as it works.'))
    const frag = document.createDocumentFragment()
    for (const e of r.entries) if (e.t || !e.agent) frag.append(this.entry({ ...e, t: e.t?.replace(/\r/g, '') }))
    this.body.append(frag)
    this.count += r.entries.length
    this.refind?.()
    this.end!.settle()
  }
  private entry(e: ChatEntry): HTMLElement {
    if (e.r === 'mark') return h('div', { class: 'talk-mark' }, e.t ?? '')
    if (e.r === 'tool') {
      const { did, what } = doing(e.n ?? tr('Tool'), e.a ?? '')
      return h('div', { class: 'talk-tool', title: e.a ?? '' }, h('b', null, did), h('span', null, what))
    }
    if (e.r === 'res') return h('div', { class: 'talk-res' + (e.err ? ' err' : ''), title: e.t ?? '' }, e.t || tr('(no output)'))
    const cls = e.r === 'a' ? 'talk-msg' : this.first ? 'talk-msg task' : 'talk-msg user'
    if (e.r === 'u') this.first = false
    return h('div', { class: cls, 'data-task': tr('Task') }, ...prose(e.t ?? ''))
  }
}

/** Plain text with ``` fences as code blocks and `spans` as inline code. Never parses HTML. */
function prose(text: string): Node[] {
  const out: Node[] = []
  text.split(/```[^\n]*\n?/).forEach((part, i) => {
    if (i % 2) { out.push(h('pre', { class: 'talk-code' }, part.replace(/\n$/, ''))); return }
    const p = h('div', { class: 'talk-p' })
    part.split(/`([^`\n]+)`/).forEach((s, j) => p.append(j % 2 ? h('code', null, s) : s))
    if (part.trim()) out.push(p)
  })
  return out
}

const LIVE = ['staged', 'unstaged', 'untracked']

class DiffView extends Base {
  private split = false
  private raw = ''
  /** The file's time on disk when its diff was last read, and when that was. */
  private stamp = ''
  private readAt = 0
  constructor(root: string, path: string, readonly kind: string) {
    super(vkey({ t: 'd', root, path, kind }), root, path)
    this.el.classList.add('diff')
    this.el.addEventListener('keydown', e => {
      if (e.key === 'n' || e.key === ']') { e.preventDefault(); this.jump(1) }
      if (e.key === 'p' || e.key === '[') { e.preventDefault(); this.jump(-1) }
    })
  }
  label(): string { return basename(this.path) }
  toggleSplit(): void { this.split = !this.split; this.render() }
  private async onDisk(): Promise<string> {
    const st = await rpc<any>('fs.stat', { path: absPath(this.root, this.path), host: hostOf(this.root) }).catch(() => null)
    return st?.exists ? String(st.mtime) : ''
  }
  /** A diff is read again when the status changed (`refreshDocs`). Between those, one of the working tree can
   *  only have changed with the file, so its time on disk is asked, which is small, and the diff when that
   *  moved. The index may move with nobody reading the status, so the diff is read anyway now and then: less
   *  often from a server, where it is a download each time. */
  protected async tick(): Promise<void> {
    const late = !LIVE.includes(this.kind) || Date.now() - this.readAt > (hostOf(this.root) ? 30_000 : 10_000) // a commit is read once
    if (late || (this.kind !== 'staged' && await this.onDisk() !== this.stamp)) await this.load()
  }
  async load(): Promise<void> {
    const rt = rootById(this.root)?.root
    if (!rt) { this.note(tr('This root is no longer part of the workspace.')); return }
    const live = LIVE.includes(this.kind)
    if (this.raw && this.body.childElementCount && !live) return // a commit doesn't change
    // The time is asked for first, beside the diff: a change that lands while the diff is read shows as a newer
    // time at the next look.
    if (live && this.kind !== 'staged') void this.onDisk().then(t => { this.stamp = t })
    this.readAt = Date.now()
    const r = await rpc<any>('git.diff', { root: rt.path, path: this.path, kind: this.kind, host: rt.host }).catch((e: Error) => ({ error: e.message }))
    if (r.error) { this.note(r.error); return }
    if (r.text === this.raw && this.body.childElementCount) return
    this.raw = r.text
    this.render()
    const what = this.kind === 'staged' ? tr('Staged, compared with HEAD') : this.kind === 'untracked' ? tr('Untracked file') : this.kind === 'unstaged' ? tr('Unstaged, compared with the index') : tr('Commit {hash}', { hash: this.kind.slice(0, 7) })
    this.setBanner(`${what} · ${rt.name}${rt.git?.branch ? ' · ' + rt.git.branch : ''}`, false, [
      h('button', { class: 'ibtn', title: tr('Previous change (p)'), onclick: () => this.jump(-1) }, icon('back')),
      h('button', { class: 'ibtn', title: tr('Next change (n)'), onclick: () => this.jump(1) }, icon('chev')),
      h('button', { class: 'ibtn' + (this.split ? ' on' : ''), title: this.split ? tr('Unified view') : tr('Split view'), onclick: (e: MouseEvent) => { this.toggleSplit(); (e.currentTarget as HTMLElement).classList.toggle('on', this.split) } }, icon('split')),
    ])
  }
  private render(): void {
    const scroll = this.el.scrollTop
    const text = this.raw
    if (!text.trim()) { this.note(tr('No changes.')); return }
    if (/^Binary files /m.test(text)) { this.note(tr('Binary file changed.')); return }
    type Row = { t: 'h' | 'a' | 'd' | 'c'; o?: number; n?: number; s: string }
    const rows: Row[] = []
    let o = 0, n = 0, inHunk = false
    for (const line of text.split('\n')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
      if (m) { o = +m[1]; n = +m[2]; inHunk = true; rows.push({ t: 'h', s: line }); continue }
      if (!inHunk) continue
      if (line.startsWith('+')) rows.push({ t: 'a', n: n++, s: line.slice(1) })
      else if (line.startsWith('-')) rows.push({ t: 'd', o: o++, s: line.slice(1) })
      else if (line.startsWith(' ')) rows.push({ t: 'c', o: o++, n: n++, s: line.slice(1) })
      else if (line.startsWith('\\')) continue
    }
    let html = ''
    if (!this.split) {
      for (const r of rows) {
        if (r.t === 'h') { html += `<div class="ln hunk"><span class="n2"></span><span class="n2"></span><span class="t">${esc(r.s)}</span></div>`; continue }
        const cls = r.t === 'a' ? 'add' : r.t === 'd' ? 'del' : ''
        html += `<div class="ln ${cls}"><span class="n2">${r.o ?? ''}</span><span class="n2">${r.n ?? ''}</span><span class="t">${esc(r.s) || ' '}</span></div>`
      }
      this.el.classList.remove('sbs')
      this.body.innerHTML = html
    } else {
      let left = '', right = ''
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        if (r.t === 'h') { const x = `<div class="ln hunk"><span class="n2"></span><span class="t">${esc(r.s)}</span></div>`; left += x; right += x; continue }
        if (r.t === 'c') { const x = (k: number) => `<div class="ln"><span class="n2">${k}</span><span class="t">${esc(r.s) || ' '}</span></div>`; left += x(r.o!); right += x(r.n!); continue }
        const dels: Row[] = [], adds: Row[] = []
        while (i < rows.length && rows[i].t === 'd') dels.push(rows[i++])
        while (i < rows.length && rows[i].t === 'a') adds.push(rows[i++])
        i--
        const max = Math.max(dels.length, adds.length)
        for (let k = 0; k < max; k++) {
          const d = dels[k], a = adds[k]
          left += d ? `<div class="ln del"><span class="n2">${d.o}</span><span class="t">${esc(d.s) || ' '}</span></div>` : `<div class="ln"><span class="n2"></span><span class="t"> </span></div>`
          right += a ? `<div class="ln add"><span class="n2">${a.n}</span><span class="t">${esc(a.s) || ' '}</span></div>` : `<div class="ln"><span class="n2"></span><span class="t"> </span></div>`
        }
      }
      this.el.classList.add('sbs')
      this.body.innerHTML = `<div class="side">${left}</div><div class="side">${right}</div>`
    }
    this.el.scrollTop = scroll
    this.refind?.()
  }
  private cur = -1
  private jump(d: number): void {
    const marks = [...this.body.querySelectorAll<HTMLElement>(this.split ? '.side:first-child .ln.hunk' : '.ln.hunk')]
    if (!marks.length) return
    this.cur = (this.cur + d + marks.length) % marks.length
    marks.forEach(m => m.classList.remove('cur'))
    marks[this.cur].classList.add('cur')
    marks[this.cur].scrollIntoView({ block: 'start' })
  }
}

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1 << 20) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1 << 20)).toFixed(1)} MB`
}

export async function copyPath(rootId: string, rel: string, relative = false): Promise<void> {
  await rpc('clip.write', { text: relative ? rel : absPath(rootId, rel) })
  toast(tr('Copied path'))
}

