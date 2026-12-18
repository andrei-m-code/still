// Read-only documents: file previews and Git diffs.

import { goBack, focusActive } from './actions'
import { boot, rpc } from './bridge'
import { esc, highlight } from './highlight'
import { vkey } from './layout'
import { type View, basename, rootById } from './store'
import { h, icon, toast } from './ui'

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
}

const docs = new Map<string, DocView>()

export function docFor(v: Exclude<View, { t: 's' }>): DocView {
  const key = vkey(v)
  let d = docs.get(key)
  if (!d) docs.set(key, (d = v.t === 'f' ? (v.chat ? new ChatView(v.path, v.name ?? 'Conversation') : new FileView(v.root, v.path)) : new DiffView(v.root, v.path, v.kind)))
  return d
}

export function dropDoc(key: string): void {
  docs.get(key)?.dispose()
  docs.delete(key)
}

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

abstract class Base implements DocView {
  el: HTMLElement
  protected body: HTMLElement
  protected banner?: HTMLElement
  protected loaded = false
  protected mtime = 0
  private poll = 0
  private find?: HTMLElement
  constructor(readonly key: string, readonly root: string, readonly path: string) {
    this.body = h('div', { class: 'code' })
    this.el = h('div', { class: 'doc', tabindex: '-1' }, this.body)
    this.el.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.metaKey) { e.preventDefault(); goBack(); focusActive() }
    })
  }
  abstract load(): Promise<void>
  abstract label(): string
  mount(parent: HTMLElement): void {
    if (this.el.parentElement !== parent) parent.append(this.el)
    if (!this.loaded) { this.loaded = true; void this.load() }
    clearInterval(this.poll)
    this.poll = window.setInterval(() => { if (document.hasFocus()) this.refresh() }, 3000)
  }
  unmount(): void { clearInterval(this.poll); this.el.remove() }
  focus(): void { this.el.focus({ preventScroll: true }) }
  dispose(): void { this.unmount() }
  refresh(): void { void this.load() }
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
  }
  openFind(): void {
    if (this.find) { this.find.querySelector('input')!.select(); return }
    const input = h('input', { type: 'text', placeholder: 'Find', spellcheck: 'false' }) as HTMLInputElement
    const cnt = h('span', { class: 'cnt' })
    let hits: HTMLElement[] = []
    let i = -1
    const run = () => {
      hits.forEach(x => x.classList.remove('hit'))
      hits = []
      const q = input.value.toLowerCase()
      if (q) for (const ln of this.body.querySelectorAll<HTMLElement>('.ln')) if ((ln.lastElementChild?.textContent ?? '').toLowerCase().includes(q)) hits.push(ln)
      hits.forEach(x => x.classList.add('hit'))
      i = -1
      step(1)
    }
    const step = (d: number) => {
      if (!hits.length) { cnt.textContent = input.value ? 'No results' : ''; return }
      i = (i + d + hits.length) % hits.length
      hits[i].scrollIntoView({ block: 'center' })
      cnt.textContent = `${i + 1} of ${hits.length}`
    }
    input.addEventListener('input', run)
    input.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
      if (e.key === 'Escape') { e.preventDefault(); hits.forEach(x => x.classList.remove('hit')); this.find?.remove(); this.find = undefined; this.focus() }
    })
    this.find = h('div', { class: 'findbar' }, input, cnt)
    this.el.parentElement?.append(this.find)
    input.focus()
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|tiff?|heic|heif|avif)$/i

class FileView extends Base {
  private text = ''
  private reveal = false
  private source = false
  constructor(root: string, path: string) { super(vkey({ t: 'f', root, path }), root, path) }
  label(): string { return basename(this.path) }
  async load(): Promise<void> {
    const abs = absPath(this.root, this.path)
    const st = await rpc<any>('fs.stat', { path: abs }).catch(() => null)
    if (!st?.exists) {
      if (this.text || this.el.classList.contains('pic')) this.setBanner('Deleted from disk. Showing its last content.', true)
      else this.note('This file no longer exists.')
      return
    }
    if (st.mtime === this.mtime) return
    this.mtime = st.mtime
    const image = IMAGE.test(this.path) && !this.source
    this.el.classList.toggle('pic', image)
    if (image) { this.showImage(abs, st.size, st.mtime); return }
    const r = await rpc<any>('fs.read', { path: abs, max: 2 << 20 }).catch((e: Error) => ({ error: e.message }))
    if (r.error) { this.note(r.error === 'Permission denied' ? 'Still can’t read this file. Check its permissions.' : r.error); return }
    if (r.bin) { this.note(`Binary file · ${fmtSize(r.size)}. Open it in another app to view it.`); return }
    // Output logs (root '/') follow their end while the view is scrolled to the bottom.
    const tail = this.root === '/' && (!this.text || this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 4)
    const scroll = this.el.scrollTop
    this.text = r.text
    const hidden = this.reveal ? null : redact(this.path, r.text)
    const shown: string = hidden ?? r.text
    const lines = highlight(shown.endsWith('\n') ? shown.slice(0, -1) : shown, this.path)
    let html = ''
    for (let i = 0; i < lines.length; i++) html += `<div class="ln"><span class="n">${i + 1}</span><span>${lines[i] || ' '}</span></div>`
    this.body.innerHTML = html
    this.el.scrollTop = tail ? this.el.scrollHeight : scroll
    const rt = rootById(this.root)?.root
    const wt = rt?.git?.worktree ? `Worktree ${rt.name}${rt.git.branch ? ' · ' + rt.git.branch : ''}` : null
    if (hidden) {
      this.setBanner('Values that look like secrets are hidden.', false, [h('button', { class: 'btn', onclick: () => { this.reveal = true; this.mtime = 0; void this.load() } }, 'Show')])
    } else if (r.trunc) this.setBanner(`Showing the first ${fmtSize(2 << 20)} of ${fmtSize(r.size)}.`, true)
    else if (IMAGE.test(this.path)) this.setBanner('SVG source', false, [this.toggle('Show Image')])
    else this.setBanner(wt)
  }

  // Fits the pane, never enlarged past its own size. Click for actual size; transparency shows on a soft checkerboard.
  private showImage(abs: string, size: number, mtime: number): void {
    const src = 'still-img://' + abs.split('/').map(encodeURIComponent).join('/') + '?m=' + mtime
    const img = h('img', { src, alt: basename(this.path), draggable: 'false' }) as HTMLImageElement
    const frame = h('div', { class: 'pic-frame', title: 'Click to toggle actual size' }, img)
    frame.addEventListener('click', () => frame.classList.toggle('actual'))
    img.addEventListener('load', () => {
      const svg = /\.svg$/i.test(this.path)
      this.setBanner(`${img.naturalWidth} × ${img.naturalHeight} · ${fmtSize(size)}`, false, svg ? [this.toggle('Show Source')] : [])
    })
    img.addEventListener('error', () => { this.setBanner(null); this.note(`Still can’t show this image · ${fmtSize(size)}`) })
    this.body.replaceChildren(frame)
  }

  private toggle(label: string): HTMLElement {
    return h('button', { class: 'btn', onclick: () => { this.source = !this.source; this.mtime = 0; void this.load() } }, label)
  }
}

// A Claude conversation (a subagent's transcript), read-only and following new messages.
interface ChatEntry { r: 'u' | 'a' | 'tool' | 'res'; t?: string; n?: string; a?: string; err?: boolean }

class ChatView extends Base {
  private next = 0
  private count = 0
  private first = true
  constructor(path: string, private readonly name: string) {
    super(vkey({ t: 'f', root: '/', path }), '/', path)
    this.body.className = 'talk'
  }
  label(): string { return this.name }
  async load(): Promise<void> {
    const r = await rpc<{ entries: ChatEntry[]; next: number; reset: boolean; error?: string }>('claude.chat', { path: '/' + this.path, from: this.next }).catch(() => null)
    if (!r || r.error) { if (!this.count) this.note('This conversation isn’t on disk yet. It appears once the subagent starts writing.'); return }
    const follow = !this.count || this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 12
    if (r.reset || !this.count) { this.body.replaceChildren(); this.count = 0; this.first = true }
    this.next = r.next
    if (!r.entries.length) return
    if (!this.count) this.setBanner('Read-only. It follows the subagent as it works.')
    const frag = document.createDocumentFragment()
    for (const e of r.entries) frag.append(this.entry(e))
    this.body.append(frag)
    this.count += r.entries.length
    if (follow) this.el.scrollTop = this.el.scrollHeight
  }
  private entry(e: ChatEntry): HTMLElement {
    if (e.r === 'tool') return h('div', { class: 'talk-tool', title: e.a ?? '' }, h('b', null, e.n ?? 'Tool'), h('span', null, e.a ?? ''))
    if (e.r === 'res') return h('div', { class: 'talk-res' + (e.err ? ' err' : ''), title: e.t ?? '' }, e.t || '(no output)')
    const cls = e.r === 'a' ? 'talk-msg' : this.first ? 'talk-msg task' : 'talk-msg user'
    if (e.r === 'u') this.first = false
    return h('div', { class: cls }, ...prose(e.t ?? ''))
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

class DiffView extends Base {
  private split = false
  private raw = ''
  constructor(root: string, path: string, readonly kind: 'staged' | 'unstaged' | 'untracked') {
    super(vkey({ t: 'd', root, path, kind }), root, path)
    this.el.classList.add('diff')
    this.el.addEventListener('keydown', e => {
      if (e.key === 'n' || e.key === ']') { e.preventDefault(); this.jump(1) }
      if (e.key === 'p' || e.key === '[') { e.preventDefault(); this.jump(-1) }
    })
  }
  label(): string { return basename(this.path) }
  toggleSplit(): void { this.split = !this.split; this.render() }
  isSplit(): boolean { return this.split }
  async load(): Promise<void> {
    const rt = rootById(this.root)?.root
    if (!rt) { this.note('This root is no longer part of the workspace.'); return }
    const r = await rpc<any>('git.diff', { root: rt.path, path: this.path, kind: this.kind }).catch((e: Error) => ({ error: e.message }))
    if (r.error) { this.note(r.error); return }
    if (r.text === this.raw && this.body.childElementCount) return
    this.raw = r.text
    this.render()
    const what = this.kind === 'staged' ? 'Staged, compared with HEAD' : this.kind === 'untracked' ? 'Untracked file' : 'Unstaged, compared with the index'
    this.setBanner(`${what} · ${rt.name}${rt.git?.branch ? ' · ' + rt.git.branch : ''}`, false, [
      h('button', { class: 'ibtn', title: 'Previous change (p)', onclick: () => this.jump(-1) }, icon('back')),
      h('button', { class: 'ibtn', title: 'Next change (n)', onclick: () => this.jump(1) }, icon('chev')),
      h('button', { class: 'ibtn' + (this.split ? ' on' : ''), title: this.split ? 'Unified view' : 'Split view', onclick: (e: MouseEvent) => { this.toggleSplit(); (e.currentTarget as HTMLElement).classList.toggle('on', this.split) } }, icon('split')),
    ])
  }
  private render(): void {
    const scroll = this.el.scrollTop
    const text = this.raw
    if (!text.trim()) { this.note('No changes.'); return }
    if (/^Binary files /m.test(text)) { this.note('Binary file changed.'); return }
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
  toast('Copied path')
}

