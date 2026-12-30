// A session as text of one's own. A terminal has one size, one place it is scrolled to and one line to type on, for
// everyone who has it open. An agent's conversation is drawn here from what the agent wrote down (chat.ts), and what
// a shell or a process printed from the terminal's own lines (lines.ts): it wraps to this window, scrolls by itself,
// and what is written under it stays this person's until it is sent, whole. The terminal goes on beneath it, a click
// away, for what only it shows. Which of the two shows is each person's choice, for each session.

import { awaitsHelpers, effortName, effortNow, installer, modelNow, openView, promptText, resume, start, suggested } from './actions'
import { boot, type Held, rpc, typed } from './bridge'
import { type Chat, type Sent, asText, chat, told } from './chat'
import { carry, isOnline, through, typist, whyAway, write } from './connect'
import { writing } from './faces'
import { chooseLaunch } from './launch'
import { lines } from './lines'
import { Asking, menuCard, takesWords } from './menu'
import { calm } from './motion'
import { type Command, Offer } from './slash'
import { type Session, afterRender, agentName, canRun, isLive, isWorking, lastRun, person, rt, save, sess, syncSpin } from './store'
import { type TermView, termFor, terms } from './term'
import { h, icon, kindIcon, place, setKids, toast } from './ui'
import { type Listening, canListen, listen } from './voice'
import { tr } from './words'

/** A message on its way: sent once the ones before it are, with nobody typing and no unsent text in the terminal. */
interface Out { text: string; pictures: Held[]; bubble: Sent; /** Whatever stands in the terminal. */ now?: boolean; /** Not tried again before. */ after?: number }

const isPicture = (f: Held) => !f.dir && /\.(png|jpe?g|gif|webp)$/i.test(f.path)
const picture = (f: Held) => h('img', { src: f.src ?? (boot.img ?? 'still-img://') + f.path.split('/').map(encodeURIComponent).join('/'), alt: '', draggable: 'false' })

/** The mode an agent names under its prompt, but for the usual one: "auto mode on (shift+tab to cycle)" in Claude, "Plan mode
 *  (⇧tab to cycle)" in Codex, and "plan · Gemini Neon · high" at the right in Antigravity. */
function modeOf(kind: Session['kind'], line: string): string {
  if (kind === 'agy') { const m = /\s{3}([a-z][a-z-]*) · [^·]+ · [\w-]+$/.exec(line); return m ? m[1].replace(/-/g, ' ') + ' mode' : '' }
  const m = /([a-z][\w-]*(?: [\w-]+)*) \((?:shift\+|⇧)tab to cycle\)/i.exec(line)
  return m ? m[1][0].toLowerCase() + m[1].slice(1).replace(/ on$/, '') : ''
}
/** Pictures alone on the prompt line: they go with the next message. */
const IMAGES = /^(\[Image[^\]]*\]\s*)+$/

export class Reader {
  private body?: HTMLElement
  private readonly talk: Chat
  private readonly asking: Asking
  private readonly box = h('textarea', { rows: '1', autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off' }) as HTMLTextAreaElement
  /** What stands in the box, out of sight and as tall as it is: the box takes its height, and never has to shrink to be
   *  measured, which would pull the conversation along at every key. */
  private readonly shape = h('div', { class: 'reader-shape', 'aria-hidden': 'true' })
  /** The agent's commands, over the box while one is typed. */
  private readonly offer: Offer
  /** What Claude suggests to write next, for Tab to take, and what the box says while it is empty otherwise. */
  private idea = ''
  private says = ''
  /** Sends, or stops the agent while it works and there is nothing to send. */
  private readonly go = h('button', { class: 'reader-go', onclick: () => { if (this.stops) this.halt(); else this.submit(); this.focus() } }, icon('arrowUp'), icon('stop'))
  private stops = false
  /** Writes down what is said: held, it sends when it is let go; pressed, it goes on until it is pressed again. */
  private readonly mic = h('button', { class: 'reader-mic', title: tr('Dictate. Hold and let go to send, or click to start and click again to send.'), 'aria-label': tr('Dictate'),
    onpointerdown: (e: PointerEvent) => this.press(e), onclick: (e: MouseEvent) => { if (!e.detail) this.voice ? void this.sayIt() : this.hear() } }, icon('mic'))
  private voice?: Listening
  /** What stood in the box before, which Esc brings back. */
  private unsaid = ''
  private sentAt = 0
  /** Files that go with the next message. */
  private held: Held[] = []
  /** The names of those still on their way to the session's computer, and whether the message goes once they are there. */
  private coming: string[] = []
  private eager = false
  private readonly files = h('div', { class: 'reader-files' })
  private readonly el: HTMLElement
  /** Which of the two shows, at the same place over both. */
  private readonly flip: HTMLElement
  /** The way to one's own place in the text, for who tried to scroll a screen that is somebody else's. */
  private readonly apart = h('button', { class: 'reader-apart', onclick: () => this.turn(false) }, icon('chat'), tr('Scroll in the Conversation'))
  private apartTimer = 0
  /** An agent's conversation can be read. What anything else shows is what its terminal printed. */
  private readonly agent: boolean
  /** Back to the newest, once you have scrolled away from it. */
  private readonly latest = h('button', { class: 'reader-latest', onclick: () => this.talk.toEnd() }, icon('arrowDown'), h('span', null, tr('New messages')))
  private readonly company = h('div', { class: 'reader-with' })
  private readonly greeting = h('div', { class: 'reader-empty' })
  private find?: Find
  private out: Out[] = []
  private sending = false
  /** Over the box: what waits for its turn, everybody's, and the way to have it read now. */
  private readonly now = h('button', { onclick: () => { this.halt(); this.focus() } }, tr('Read Now'))
  private readonly queue = h('div', { class: 'reader-queue' })
  private readonly rows = h('div', { class: 'q-rows' })
  private waits = false
  /** When the agent was stopped from here, whether that was for what waits to be read, and what was sent last. */
  private stopped = 0
  private again = false
  private given?: Out
  private timer = 0
  private seen = ''
  /** The server is too old to tell a conversation. */
  private old = false
  /** What is typed and unsent in the terminal, and since when its prompt doesn't show at all. */
  private prompt: string | null | undefined
  private without = 0
  /** In the box, under the words: the agent's mode, as its own screen names it, and a picture pasted into its terminal; at
   *  the right the model and effort, where they are chosen. */
  private readonly notes = h('div', { class: 'reader-mode' })
  private readonly launcher = h('div', { class: 'reader-model' })
  /** The model last named there, which stays while the name of another is looked up. */
  private model = ''
  /** What was sent from here, and which earlier message ↑ has brought back. */
  private said: string[] = []
  private past = 0

  /** A subagent's own conversation. Claude keeps those in a folder beside the session's, of the same name. */
  private async helper(id: string, name: string): Promise<void> {
    const s = sess(this.sid), kind = s?.kind
    if (s?.host) return openView({ t: 'f', root: '/', path: id, name, chat: kind === 'codex' || kind === 'agy' ? kind : true, of: s.id })
    if (kind === 'codex' || kind === 'agy') return openView({ t: 'f', root: '/', path: id, name, chat: kind })
    const path = await rpc<string | null>('claude.transcript', { id: sess(this.sid)?.claudeId }).catch(() => null)
    if (path) openView({ t: 'f', root: '/', path: `${path.replace(/^\/+|\.jsonl$/g, '')}/subagents/agent-${id}.jsonl`, name, chat: true })
  }

  constructor(private readonly sid: string, private readonly t: TermView) {
    const s = sess(sid), agent = this.agent = told(s)
    const away = (on: boolean, news: boolean) => { this.latest.classList.toggle('on', on); this.latest.classList.toggle('news', news && agent) }
    this.talk = agent
      ? chat(sid, why => { if (/doesn.t know/.test(why)) { this.old = true; this.paint() } }, { empty: this.greeting, away, brief: true, queue: (rows, given) => this.next(rows, given), helper: (id, name) => void this.helper(id, name) })
      : lines(t, { away }, () => this.turn(true))
    const show = (glyph: string, name: string, title: string, terminal: boolean) => h('button', { title, 'aria-label': name, onclick: () => this.turn(terminal) }, icon(glyph))
    this.flip = h('div', { class: 'seg reader-flip' },
      agent ? show('chat', tr('Conversation'), tr('The conversation: it scrolls and wraps for you alone'), false) : show('lines', tr('Text'), tr('The text: it scrolls and wraps for you alone'), false),
      show('shell', tr('Terminal'), s && through(s) ? tr('The terminal: everyone shares it') : tr('Terminal'), true))
    this.asking = new Asking(sid, d => this.type(d), () => this.watch())
    this.offer = new Offer(sid, this.box, () => typeof this.prompt === 'string', (c, from, go) => this.command(c, from, go))
    this.box.addEventListener('input', () => { this.hush(); this.grow(); write(sid, !!this.box.value.trim()); if (agent) this.offer.look() })
    this.box.addEventListener('keyup', e => { if (this.offer.open && /^(Arrow(Left|Right)|Home|End)$/.test(e.key)) this.offer.look() })
    this.box.addEventListener('keydown', e => {
      // Ctrl+C stops what a shell runs, as in the terminal, but where text is marked for copying.
      if (!agent && e.ctrlKey && e.code === 'KeyC' && !e.metaKey && !e.altKey && this.box.selectionStart === this.box.selectionEnd && getSelection()?.isCollapsed) { e.preventDefault(); this.type('\x03') }
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      if (this.voice && e.key === 'Escape') { e.preventDefault(); this.hush(this.unsaid); return }
      if (this.offer.key(e)) { e.preventDefault(); return }
      if (e.key === 'Tab' && !e.shiftKey && this.idea && !this.box.value) { e.preventDefault(); this.insert(this.idea); return }
      if (agent && e.key === 'Escape' && !e.shiftKey) { e.preventDefault(); this.escape(); return }
      if (agent && e.key === 'Tab' && e.shiftKey) { e.preventDefault(); this.type('\x1b[Z'); return }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && this.recall(e.key === 'ArrowUp' ? 1 : -1)) { e.preventDefault(); return }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.submit() }
      // With nothing written, a choice's number takes it, and the page keys turn the pages above.
      else if (!this.box.value && /^[1-9]$/.test(e.key) && !e.shiftKey) {
        const pick = this.talk.el.querySelectorAll<HTMLButtonElement>('.m-ask:not(.sent) .m-option')[Number(e.key) - 1]
        if (pick) { e.preventDefault(); pick.click() }
      } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault()
        this.talk.el.scrollBy({ top: (e.key === 'PageUp' ? -.85 : .85) * this.talk.el.clientHeight, behavior: calm() ? 'auto' : 'smooth' })
      }
    })
    // A picture off the clipboard, or files copied in Finder, whose names come along as text.
    this.box.addEventListener('paste', e => {
      const d = e.clipboardData, files = [...d?.files ?? []].filter(f => f.type.startsWith('image/')), text = d?.getData('text') ?? ''
      if (!agent || !files.length || (text && !files.some(f => text.includes(f.name)))) return
      e.preventDefault()
      void this.paste(files)
    })
    // A press beside the words puts the keyboard in the box.
    const compose = h('div', { class: 'reader-box', onclick: (e: Event) => { if (!(e.target as Element).closest('button')) this.box.focus() } },
      this.offer.el, this.files, h('div', { class: 'reader-text' }, this.shape, this.box),
      h('div', { class: 'reader-tools' }, agent ? h('button', { class: 'reader-plus', title: tr('Add Files'), 'aria-label': tr('Add Files'), onclick: () => void this.choose() }, icon('plus')) : null, this.notes, this.launcher, agent && canListen ? this.mic : null, this.go))
    compose.hidden = s?.kind === 'process' // it reads no commands: what it does read is the terminal's
    this.el = h('div', { class: agent ? 'reader' : 'reader plain' }, this.talk.el, h('div', { class: 'reader-foot' }, this.latest, this.queue, compose, this.company))
  }

  /** Whether the text is what shows, and has the keyboard. */
  get on(): boolean { return !!this.body && !this.old && asText(sess(this.sid)) }

  mount(body: HTMLElement): void {
    this.body = body
    body.append(this.el, this.flip)
    this.paint()
    clearInterval(this.timer)
    this.timer = window.setInterval(() => this.watch(), 400)
  }

  unmount(): void {
    this.talk.stop()
    clearInterval(this.timer)
    this.closeFind()
    this.el.remove()
    this.flip.remove()
    this.apart.remove()
    this.body = undefined
    setTimeout(() => { if (!this.body) this.hush() }) // it may only be moving to another pane
  }

  /** Someone scrolls the terminal of a session that isn't theirs, which would move it for everyone: their own place is
   *  in the text. Says so for a moment. */
  aside(): void {
    if (!this.body || this.old || !this.agent) return
    if (!this.apart.isConnected) this.body.append(this.apart)
    clearTimeout(this.apartTimer)
    this.apartTimer = window.setTimeout(() => this.apart.remove(), 3500)
  }

  /** Puts words where one writes, such as the paths of files dropped here. */
  insert(text: string): void {
    this.box.focus()
    if (!document.execCommand('insertText', false, text)) this.box.setRangeText(text, this.box.selectionStart, this.box.selectionEnd, 'end') // the first can be undone
    this.grow()
    this.focus()
  }

  /** The button for speaking goes down. Let go soon after, it was a click, and what is said is written until the next. */
  private press(e: PointerEvent): void {
    if (e.button || e.ctrlKey) return
    e.preventDefault() // the box keeps the keyboard
    if (this.voice) { void this.sayIt(); return }
    this.hear()
    const voice = this.voice, at = Date.now(), over = new AbortController()
    const up = (e: Event) => { over.abort(); if (e.type === 'pointerup' && Date.now() - at > 400 && this.voice === voice) void this.sayIt() }
    for (const type of ['pointerup', 'pointercancel']) addEventListener(type, up, { capture: true, signal: over.signal })
  }

  /** Listens, and writes what is said where the cursor stands. */
  private hear(): void {
    const { value, selectionStart, selectionEnd } = this.box, before = value.slice(0, selectionStart), after = value.slice(selectionEnd)
    this.offer.shut()
    this.unsaid = value
    this.voice = listen(text => {
      const head = before + (text && before && !/[\s\p{Script=Han}]$/u.test(before) ? ' ' : '') + text
      this.box.value = text ? head + (after && !/^[\s\p{P}]/u.test(after) ? ' ' : '') + after : value
      this.box.setSelectionRange(head.length, head.length)
      write(this.sid, !!this.box.value.trim())
      this.grow()
    }, why => { this.voice = undefined; this.grow(); if (why) toast(why) })
    this.focus()
    this.grow()
  }

  /** Stops listening and sends what was said, once the last of it is there. */
  private async sayIt(): Promise<void> {
    const voice = this.voice
    if (!voice || this.mic.classList.contains('ends')) return
    this.mic.classList.add('ends')
    const text = await voice.stop()
    this.mic.classList.remove('ends')
    if (this.voice !== voice) return // taken back, or written on by hand
    this.voice = undefined
    this.grow()
    if (text) this.submit()
    else toast(tr('Nothing was heard.'))
  }

  /** Stops listening and sends nothing: the words stay in the box to be written on, unless others are to stand there. */
  private hush(words = this.box.value): void {
    if (!this.voice) return
    this.voice.cancel()
    this.voice = undefined
    this.box.value = words
    write(this.sid, !!words.trim())
    this.grow()
  }

  /** Takes files along with the next message. Says whether it does: a shell is given their paths. */
  attach(files: (Held | File)[]): boolean {
    if (!this.agent) return false
    const s = sess(this.sid)
    if (s?.host) void this.carry(files)
    else this.held.push(...(files as Held[]).filter(f => !this.held.some(x => x.path === f.path)))
    this.showFiles()
    this.focus()
    return true
  }

  /** Takes files to the computer the session runs on, one after another. */
  private async carry(files: (Held | File)[]): Promise<void> {
    const name = (f: Held | File) => (f instanceof File ? f.name : f.path.split('/').pop()) || 'image'
    this.coming.push(...files.map(name))
    this.showFiles()
    for (const f of files) {
      const s = sess(this.sid)
      try { if (s) this.held.push(await carry(s, f)) } catch (e) { this.eager = false; toast(String((e as Error).message ?? e), true) }
      this.coming.splice(this.coming.indexOf(name(f)), 1)
      this.showFiles()
    }
    if (this.eager && !this.coming.length) { this.eager = false; this.submit() }
  }

  private async choose(): Promise<void> {
    if (boot.web) { // a browser's own dialog, whose files have no paths
      const pick = h('input', { type: 'file', multiple: '' }) as HTMLInputElement
      pick.addEventListener('change', () => { if (pick.files?.length) void this.carry([...pick.files]); this.focus() })
      return pick.click()
    }
    const files = await rpc<Held[] | null>('dialog.files', { message: tr('Choose files to send') })
    if (files?.length) this.attach(files)
    else this.focus()
  }

  private async paste(files: File[]): Promise<void> {
    if (sess(this.sid)?.host) { await this.carry(files); this.focus(); return }
    for (const f of files) {
      if (f.size > 20 << 20) { toast(tr('This picture is too large.')); continue }
      const data = await new Promise<string>((done, no) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(f) })
      const kept = await rpc<{ path?: string; error?: string }>('attach', { name: f.name || `image.${f.type.slice(6)}`, data })
      if (kept.path) this.attach([{ path: kept.path }])
      else toast(kept.error ?? '')
    }
  }

  private showFiles(): void {
    this.files.replaceChildren(...this.coming.map(name => h('div', { class: 'reader-file', title: tr('Sending {name}', { name }) }, h('span', { class: 'spinner' }), h('span', null, name))), ...this.held.map(f => {
      const name = f.path.split('/').filter(Boolean).pop() ?? f.path
      return h('div', { class: isPicture(f) ? 'reader-file pic' : 'reader-file', title: name }, isPicture(f) ? picture(f) : [icon(f.dir ? 'folder' : 'file'), h('span', null, name)],
        h('button', { title: tr('Remove'), 'aria-label': tr('Remove'), onclick: () => { this.held = this.held.filter(x => x !== f); this.showFiles(); this.focus() } }, icon('close')))
    }))
    this.grow()
  }

  focus(): void {
    const sel = getSelection()
    if (sel && !sel.isCollapsed && this.el.contains(sel.anchorNode)) return // a text being copied
    this.box.focus({ preventScroll: true })
  }

  openFind(): void {
    if (this.find) this.find.focus()
    else this.el.append((this.find = new Find(this.talk.el, () => this.closeFind())).el)
    this.find.focus()
  }

  private closeFind(): void {
    if (!this.find) return
    this.find.close()
    this.find = undefined
    this.focus()
  }

  turn(terminal: boolean): void {
    this.apart.remove()
    const s = sess(this.sid)
    if (!s) return
    s.asTerminal = undefined
    if (asText(s) === terminal) s.asTerminal = terminal
    save()
    this.paint()
    this.t.focus()
  }

  paint(): void {
    const on = this.on, s = sess(this.sid)
    this.body?.classList.toggle('reading', on)
    this.el.hidden = !on
    this.flip.hidden = this.old
    this.el.classList.toggle('shared', !!s && !!through(s)) // with room under the box for who else writes
    this.flip.classList.toggle('over', !on)
    this.flip.classList.toggle('own', !s?.host) // over a terminal of one's own it waits for the pointer
    ;[...this.flip.children].forEach((b, i) => b.classList.toggle('on', on === !i))
    const agent = agentName(s?.kind ?? 'claude')
    const [lack, get] = s && rt(this.sid).setup === 'missing' ? installer(s, 'btn primary') : ['', '']
    this.greeting.replaceChildren(icon(kindIcon(s?.kind ?? 'claude')), h('b', null, s?.name ?? ''), h('p', null, lack ? lack : s && through(s) ? tr('Write to {agent} below. Only you see it until you send it.', { agent }) : tr('Write to {agent} below.', { agent })), get)
    this.says = this.agent ? tr('Message {agent}', { agent }) : tr('Type a command')
    this.box.setAttribute('aria-label', this.says)
    // A pane is put together before it is in the page, where nothing scrolls yet.
    if (on) afterRender(() => { if (this.on) this.talk.start() })
    else { this.talk.stop(); this.hush() }
    this.seen = ''
    this.watch()
    this.grow()
  }

  /** The terminal is looked at while the conversation shows: a dialog that opens or closes, an agent that comes to rest. */
  private watch(): void {
    if (!this.on) return
    const s = sess(this.sid)
    if (!s) return
    if (this.agent) { this.asking.look(); this.beside(s.kind) }
    const theme = this.t.el.style.cssText // of its own, when the session has one
    if (this.el.style.cssText !== theme) this.el.style.cssText = theme
    setKids(this.company, writing(this.sid) as HTMLElement[])
    this.ready()
    const r = rt(this.sid)
    const key = JSON.stringify([this.asking.menu, this.asking.waits(), this.asking.unread(), this.hidden(), r.state, r.setup, this.greeting.hidden, isLive(this.sid), isWorking(this.sid), s.host && [isOnline(s.host), whyAway(s.host)], r.attn?.msg])
    if (key !== this.seen) { this.seen = key; this.talk.foot(...this.standing(s)); syncSpin() }
    this.now.hidden = !this.waits || !this.turning() || Date.now() - this.stopped < 3000
    if (this.stopped && this.prompt && !this.turning() && Date.now() - this.stopped < 10_000) this.back(this.prompt)
    void this.pump()
  }

  /** What stands under the conversation: that the agent works, waits for an answer, or has ended. */
  private standing(s: Session): Node[] {
    const line = (...kids: (Node | string)[]) => h('div', { class: 'm-state' }, ...kids)
    if (s.host && (rt(this.sid).state === 'unreachable' || !isOnline(s.host))) return [line(whyAway(s.host))]
    if (!isLive(this.sid) && rt(this.sid).setup === 'missing') return this.greeting.hidden ? [line(...installer(s))] : [] // else the greeting says it
    if (!isLive(this.sid)) return [line(tr('Not running'), canRun(s) ? h('button', { class: 'btn', onclick: () => void (this.agent ? resume : start)(this.sid) }, this.agent ? tr('Resume') : tr('Start')) : '')]
    if (!this.agent) return []
    if (this.asking.menu) return [menuCard(this.asking.menu, { press: this.asking.press, words: () => this.box.focus() }, this.asking.waits())]
    if (this.asking.unread()) {
      return [h('div', { class: 'm-ask' }, h('b', null, rt(this.sid).attn?.msg || tr('Waiting for your answer')), h('button', { class: 'btn', onclick: () => this.turn(true) }, tr('Answer in Terminal')))]
    }
    if (this.hidden()) return [h('div', { class: 'm-ask' }, h('b', null, tr('{agent} shows something that only the terminal has.', { agent: agentName(s.kind) })), h('button', { class: 'btn', onclick: () => this.turn(true) }, tr('Show Terminal')), this.prompt === null ? h('button', { class: 'btn', onclick: () => this.type('\x1b') }, tr('Close')) : null)]
    if (!isWorking(this.sid)) return []
    return [line(h('span', { class: 'm-spark' }, icon(kindIcon(s.kind))), h('span', { class: 'm-what' }, this.talk.at() || tr('Working')))]
  }

  /** Whether the agent's screen has neither its prompt nor a dialog that can be read, for a while now: a login, say, or a
   *  page of its own settings. */
  private hidden(): boolean { return !!this.without && Date.now() - this.without > (this.prompt === null ? 300 : 5000) && !isWorking(this.sid) }

  /** Looks at the agent's prompt, and at the mode it names under it. */
  private beside(kind: Session['kind']): void {
    const t = this.t, reads = isLive(this.sid) && t.live && !t.replaying
    this.prompt = reads ? promptText(t) : undefined
    this.without = !reads || this.prompt != null || this.asking.menu ? 0 : this.without || Date.now()
    const idea = kind === 'claude' && this.prompt === '' && !this.asking.menu && !this.out.length && !this.turning() ? suggested(t) : ''
    if (idea !== this.idea) { this.idea = idea; this.grow() }
    const b = t.term.buffer.active
    let mode = '', left = 5 // of the lines that have words: rows may stand empty under them
    for (let y = b.length - 1; reads && !mode && left && y >= b.baseY; y--) {
      const line = b.getLine(y)?.translateToString(true) ?? ''
      if (line) { left--; mode = modeOf(kind, line) }
    }
    const kids: Node[] = []
    if (IMAGES.test(this.prompt ?? '') && !this.sending) kids.push(h('button', { title: tr('Remove'), 'data-is': 'image', onclick: () => this.type('\x15') }, icon('paperclip'), tr('Image attached'), icon('close')))
    if (mode) kids.push(h('button', { title: tr('Next mode (Shift+Tab)'), 'data-is': mode, onclick: () => this.type('\x1b[Z') }, mode))
    setKids(this.notes, kids as HTMLElement[])
    const s = sess(this.sid)!, effort = effortNow(s), what = [this.model = modelNow(s) || this.model || tr('Model'), effort && effortName(effort)].filter(Boolean).join(' · '), waits = rt(this.sid).pendingModel
    setKids(this.launcher, [canRun(s) ? h('button', { class: 'launch-chip', title: waits ? tr('It switches as soon as {agent} is at rest.', { agent: agentName(kind) }) : tr('Model and Effort'), 'data-is': `${what} ${waits ?? ''}`, onclick: () => this.launch() }, h('span', null, what), waits ? h('small', null, tr('after this turn')) : icon('chev'))
      : h('span', { class: 'launch-chip' }, h('span', null, what))])
  }

  /** The panel for the model and effort: over where they are named, or by the switch while the terminal shows. */
  launch(): void {
    const s = sess(this.sid)
    if (s && this.agent && canRun(s) && this.body) void chooseLaunch(s, [this.launcher].find(e => this.on && e.offsetWidth) ?? this.flip, () => this.t.focus())
  }

  /** Esc, as in the terminal: takes a question back, stops the agent, or closes a page it shows over its prompt. */
  private escape(): void {
    if (this.asking.holds) this.asking.press('\x1b', true)
    else if (this.turning()) this.halt()
    else if (this.prompt == null) this.type('\x1b')
  }

  /** ↑ and ↓ bring back what was sent before, as long as nothing else is written. */
  private recall(back: number): boolean {
    if (this.voice) return false
    const all = this.agent ? [...this.talk.el.querySelectorAll('.m-talk .m-say:not(.other)')].map(e => (e as HTMLElement).dataset.said ?? e.textContent ?? '').filter(Boolean) : this.said
    if (this.box.value !== (this.past ? all[all.length - this.past] : '')) { this.past = 0; return false }
    const to = this.past + back
    if (to < 0 || to > all.length) return !!this.past
    this.past = to
    this.box.value = to ? all[all.length - to] : ''
    this.box.setSelectionRange(this.box.value.length, this.box.value.length)
    this.grow()
    return true
  }

  /** Presses keys in the terminal, unless they wouldn't get there. */
  private type(keys: string): boolean {
    const other = typist(this.sid)
    if (other) { toast(tr('{name} is typing. Try again in a moment.', { name: person(sess(this.sid)?.host, other) })); return false }
    if (!isLive(this.sid) || !this.t.live || this.t.replaying) return false
    this.t.term.input(keys, true)
    return true
  }

  /** Puts a chosen command in the box, or sends it when Return chose it and it takes nothing more. The model and the
   *  effort are chosen in Still's own panel: Claude would keep what is picked in its own for every later session. */
  private command(c: Command, from: number, go: boolean): void {
    const s = sess(this.sid), end = this.box.selectionEnd, all = !from && end === this.box.value.length && c.name[0] === '/'
    if (go && all && !c.hint || all && s && canRun(s) && /^\/(model|effort)$/.test(c.name)) {
      const panel = /^\/(model|effort)$/.test(c.name) && s && canRun(s)
      this.box.value = panel ? '' : c.name
      this.box.dispatchEvent(new Event('input'))
      this.offer.shut()
      if (panel) this.launch()
      else this.submit()
      return
    }
    this.box.setSelectionRange(from, end)
    this.insert(c.name + (/^\s/.test(this.box.value.slice(end)) ? '' : ' '))
  }

  private grow(): void {
    // In gray, after what is written: what a command takes, or in an empty box what Claude suggests.
    const idea = !this.box.value && !this.held.length && !this.voice ? this.idea : '', more = idea || (this.agent ? this.offer.hint(this.box.value) : '')
    this.shape.replaceChildren(h('span', null, this.box.value + '\u200b'), more ? h('span', { class: 'reader-more' }, more, idea ? h('kbd', null, 'Tab') : null) : '') // a last, empty line counts too
    this.shape.parentElement?.classList.toggle('idea', !!idea)
    const says = this.voice ? tr('Listening…') : idea || this.says
    if (this.box.placeholder !== says) this.box.placeholder = says
    if (this.box.selectionEnd === this.box.value.length) this.box.scrollTop = this.box.scrollHeight // what is put in by a script isn't followed
    rt(this.sid).draft = !!this.box.value || !!this.held.length || !!this.coming.length || !!this.voice || this.out.length > 0 // Still doesn't restart for an update over it
    this.ready()
  }

  /** What the button does now: sends what is written, or stops the agent. */
  private ready(): void {
    const some = !!this.box.value.trim() || !!this.held.length || !!this.coming.length, s = sess(this.sid)
    this.mic.classList.toggle('on', !!this.voice)
    this.stops = this.agent && !some && !this.voice && !!s && this.turning() && !this.asking.holds
    this.go.classList.toggle('ready', some)
    this.go.classList.toggle('stops', this.stops)
    const does = this.stops ? tr('Interrupt') : tr('Send')
    if (this.go.title !== does) { this.go.title = does; this.go.setAttribute('aria-label', does) }
  }

  /** Whether there is a turn to stop: more than subagents at work. */
  private turning(): boolean { return isWorking(this.sid) && rt(this.sid).agent === 'working' && !awaitsHelpers(this.t) }

  /** Not by the second press of a double click that has just sent something. */
  private halt(): void {
    // A second press would stop what the first has just let it read.
    if (Date.now() - Math.max(this.sentAt, this.stopped) < 800 || !this.type('\x1b')) return
    this.again = this.waits || (this.again && Date.now() - this.stopped < 5000)
    this.stopped = Date.now()
  }

  /** A stopped agent may put what it hasn't answered back on its prompt, where it would keep every later message
   *  waiting: Antigravity what waits, Claude what it had just read. What waited is sent again. Otherwise the prompt is
   *  wiped, and a message of your own that was the only one is in your box again, as it would be in the terminal. */
  private back(words: string): void {
    const whose = this.talk.back?.(words), was = this.given
    if (!whose) return
    this.stopped = 0
    if (this.again) { this.type('\r'); return }
    this.type('\x03')
    if (whose !== 'mine' || !was) return
    this.hush()
    this.held = [...was.pictures, ...this.held]
    this.box.value = [was.text, this.box.value].filter(Boolean).join('\n')
    this.showFiles()
    this.focus()
  }

  /** What waits for its turn, on a shelf over the box. It opens and closes softly, and the conversation goes along. */
  private next(rows: HTMLElement[], given: boolean): void {
    const was = this.queue.offsetHeight, more = rows.length > this.rows.childElementCount
    place(this.rows, rows)
    this.waits = given
    this.now.hidden = !given || !this.turning()
    if (rows.length && !this.queue.firstChild) this.queue.append(h('div', { class: 'q-head' }, h('span', null, tr('Up next')), this.now), this.rows)
    else if (!rows.length) this.queue.replaceChildren()
    this.now.title = tr('Stops {agent}, which then reads these at once', { agent: agentName(sess(this.sid)?.kind ?? 'claude') })
    if (more) this.rows.scrollTop = this.rows.scrollHeight
    const is = this.queue.offsetHeight
    if (was !== is && this.el.isConnected && !calm()) this.queue.animate([{ height: `${was}px` }, { height: `${is}px` }], { duration: 200, easing: 'cubic-bezier(.3, .8, .3, 1)' })
  }

  private submit(): void {
    if (this.voice) { void this.sayIt(); return }
    if (this.coming.length) { this.eager = true; return } // it goes once its files are there
    const menu = this.asking.holds, held = menu ? [] : this.held, pictures = held.filter(isPicture)
    // Of a file that is no picture the agent gets the path, and reads it if it needs to.
    const text = this.agent ? [this.box.value.trim(), ...held.filter(f => !isPicture(f)).map(f => typed(f.path))].filter(Boolean).join('\n') : this.box.value
    if (!text && !pictures.length) { if (IMAGES.test(this.prompt ?? '')) this.type('\r'); return }
    if (!isLive(this.sid)) { toast(tr('Not running')); return }
    // Return at a dialog takes the choice its cursor is on: only words for a choice that asks for them go to one.
    const words = !!menu && takesWords(menu)
    if ((menu || this.asking.unread()) && !words) {
      toast(menu ? tr('Choose one of the answers above first.') : tr('Answer in the terminal first.'))
      return
    }
    this.box.value = ''
    this.offer.shut()
    if (held.length) this.held = []
    this.past = 0
    this.sentAt = Date.now()
    this.said.push(text)
    write(this.sid, false)
    this.out.push({ text, pictures, bubble: this.talk.sent(text, pictures.map(picture)), now: words })
    this.showFiles()
    void this.pump()
  }

  /** Sends what was written, one message after another, each once it would get there whole. */
  private async pump(): Promise<void> {
    const m = this.out[0], s = sess(this.sid), run = s && lastRun(s), t = this.t
    if (!m || !run || this.sending || Date.now() < (m.after ?? 0)) return
    const back = h('button', { onclick: () => this.takeBack(m) }, tr('Take Back'))
    if (!isLive(this.sid)) return m.bubble.say(tr('Not running'), back)
    if (s.host && !isOnline(s.host) || !t.live || t.replaying) return m.bubble.say(tr('Waits for the connection'), back)
    if (!m.now && this.agent) {
      if (this.asking.holds || this.asking.unread()) return m.bubble.say(tr('Waits for the question to be answered'), back)
      // Sent now, it would take along what somebody has half written there.
      const there = promptText(t)
      if (there == null) return m.bubble.say(tr('Waits for {agent}', { agent: agentName(s.kind) }), back)
      if (there && !IMAGES.test(there)) return m.bubble.say(tr('Waits: there is unsent text in the terminal'), h('button', { onclick: () => { m.now = true; void this.pump() } }, tr('Send Now')), back)
    }
    const joins = m.now && this.agent && !this.asking.holds && !!promptText(t)
    const held = (who: string) => { m.after = Date.now() + 500; m.bubble.say(tr('Waits while {name} types', { name: person(s.host, who) }), back) }
    this.sending = true
    try {
      m.bubble.say()
      if (joins && !typist(this.sid)) { // what stands there stays a line of its own
        t.term.paste('\n')
        await new Promise(done => setTimeout(done, 150))
      }
      const host = this.agent && !m.pictures.length ? through(s) : undefined // pictures go in here, and the words after them
      let sent = false
      if (host) {
        try {
          const r = await rpc<{ held?: string }>('session.say', { host, session: this.sid, run: run.id, text: m.text })
          if (r.held) return held(r.held)
          sent = true
        } catch (e) {
          // This computer's own needs no server, and one from before it could takes a paste.
          if (s.host && !/doesn.t know/.test(String((e as { said?: string }).said))) {
            m.after = Date.now() + 3000
            return m.bubble.say(String((e as Error).message ?? e), back)
          }
        }
      }
      if (!sent) { // as a paste of one's own, then Return once that has landed
        const other = typist(this.sid)
        if (other) return held(other)
        // An agent takes a path that is pasted alone for the picture itself, and says so on its prompt line.
        for (const [i, f] of m.pictures.entries()) {
          t.term.paste(typed(f.path))
          for (let n = 0; n < 40 && ((promptText(t) ?? '').match(/\[Image/g)?.length ?? 0) <= i; n++) await new Promise(done => setTimeout(done, 60))
          t.term.input(' ', true)
        }
        if (m.text) t.term.paste(m.text)
        await new Promise(done => setTimeout(done, 150))
        t.term.input('\r', true)
        // The server that shares this session has not seen it go by: it is told whose it was.
        const on = s.host ? undefined : through(s)
        if (on && m.text) void rpc('session.said', { host: on, session: this.sid, run: run.id, text: m.text }).catch(() => {}) // one from before it
      }
    } finally {
      this.sending = false
    }
    this.out.shift()
    this.given = m
    m.bubble.given()
    // A command of the agent's own is not always written into the conversation, so nothing would take its place there.
    if (this.agent && /^\/[\w:.-]+(\s|$)/.test(m.text)) setTimeout(() => m.bubble.drop(), 1500)
    rt(this.sid).turn = true
    this.grow()
  }

  private takeBack(m: Out): void {
    if (this.sending && this.out[0] === m) return
    this.out = this.out.filter(x => x !== m)
    m.bubble.drop()
    this.hush()
    this.box.value = [m.text, this.box.value].filter(Boolean).join('\n')
    this.held.unshift(...m.pictures)
    this.showFiles()
    this.box.focus()
  }
}

/** Finds words in a conversation, one place after another. */
class Find {
  readonly el: HTMLElement
  private readonly input = h('input', { type: 'text', placeholder: tr('Find'), spellcheck: 'false' }) as HTMLInputElement
  private readonly count = h('span', { class: 'cnt' })
  private at = -1
  private asked = ''

  constructor(private readonly body: HTMLElement, close: () => void) {
    this.input.addEventListener('input', () => { this.at = -1; this.next(true) })
    this.input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); this.next(!e.shiftKey) }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
    })
    this.el = h('div', { class: 'findbar' }, this.input, this.count,
      h('button', { class: 'ibtn', title: tr('Previous'), onclick: () => this.next(false) }, icon('back')),
      h('button', { class: 'ibtn', title: tr('Close'), onclick: close }, icon('close')))
  }

  focus(): void { this.input.focus(); this.input.select() }

  close(): void { this.mark([]); this.el.remove() }

  /** Every place that has the words, in what shows. They may run across bold or code, but not from one paragraph into the next. */
  private places(q: string): Range[] {
    const out: Range[] = []
    for (const block of this.body.querySelectorAll<HTMLElement>('.m-reply > *, .m-reply .m-li > p, .m-reply td, .m-code > pre, .m-say, .m-did-line, .m-asked, .m-plan > .m-reply > *, .t-line')) {
      if (!block.offsetParent || block.matches('.m-li, .m-code, .m-table, .m-copy, .m-from')) continue
      const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), nodes: [Text, number][] = []
      let text = ''
      for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) { nodes.push([n, text.length]); text += n.data }
      const all = text.toLowerCase()
      if (all.length !== text.length) continue // a letter that grows in lower case: places would be off
      const spot = (i: number): [Text, number] => { let k = nodes.length - 1; while (nodes[k][1] > i) k--; return [nodes[k][0], i - nodes[k][1]] }
      for (let i = all.indexOf(q); i >= 0; i = all.indexOf(q, i + q.length)) {
        const r = document.createRange(), [a, from] = spot(i), [b, to] = spot(i + q.length - 1)
        r.setStart(a, from)
        r.setEnd(b, to + 1)
        out.push(r)
      }
    }
    return out
  }

  private next(on: boolean): void {
    const q = this.input.value.toLowerCase(), found = q ? this.places(q) : []
    if (q !== this.asked) { this.asked = q; this.at = on ? -1 : 0 }
    // The newest is looked at first, as it is what shows: from the end up, and Return goes on upwards.
    const n = found.length
    this.at = n ? (this.at < 0 ? n - 1 : (this.at + (on ? -1 : 1) + n) % n) : -1
    this.count.textContent = n ? tr('{i} of {n}', { i: this.at + 1, n }) : q ? tr('No results') : ''
    this.mark(found)
    const box = found[this.at]?.getBoundingClientRect(), view = this.body.getBoundingClientRect()
    if (box && (box.top < view.top + 50 || box.bottom > view.bottom - 40)) this.body.scrollTop += box.top - view.top - view.height / 3
  }

  /** Marks the places without touching the text (the CSS Custom Highlight API; a system from before it scrolls only). */
  private mark(found: Range[]): void {
    const marks = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights, Highlight = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
    if (!marks || !Highlight) return
    marks.delete('found')
    marks.delete('found-now')
    if (!found.length) return
    marks.set('found', new Highlight(...found.filter((_, i) => i !== this.at)))
    marks.set('found-now', new Highlight(found[this.at]))
  }
}

/** Turns a session to its terminal, or to its text. */
export function turnSession(sid: string, terminal: boolean): void {
  const s = sess(sid)
  if (s) (terms.get(sid)?.front ?? (termFor(sid).front = new Reader(sid, termFor(sid)))).turn(terminal)
}

/** Opens the panel for the model and effort of an agent that shows. */
export const launchSession = (sid: string): void => (terms.get(sid)?.front as Reader | undefined)?.launch()

/** Puts a session into a pane: its terminal, and before it its text. */
export function showSession(sid: string, body: HTMLElement): { unmount(): void } {
  const t = termFor(sid)
  t.mount(body)
  const r = (t.front ??= new Reader(sid, t))
  r.mount(body)
  return { unmount: () => { r.unmount(); t.unmount() } }
}
