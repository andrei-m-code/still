// What is said, as text. On the Mac the app listens and the Mac itself writes it down (native/Voice.swift); in a browser
// the browser does both, where it can. The Windows and Linux apps have nothing to listen with, so no button shows there.

import { boot, native, rpc } from './bridge'
import { lang, locale } from './lang'
import { h, icon, toast } from './ui'
import { tr } from './words'

const Browser = boot.web ? (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition : undefined
export const canListen = !!boot.voice || !!Browser

export interface Listening {
  /** Ends it, and gives all that was said. */
  stop(): Promise<string>
  /** Ends it, whatever was said. */
  cancel(): void
}
type Ear = (heard: (text: string) => void, lost: (why?: string) => void) => Listening

/** The language Still speaks, or the system's own where Still doesn't know it. */
const language = (): string => locale() ?? boot.langs?.[0] ?? navigator.language

// One request after another: a second box begins once the first has let go of the microphone.
let turn: Promise<unknown> = Promise.resolve()
const next = <T>(what: () => Promise<T>): Promise<T> => {
  const p = turn.then(what)
  turn = p.catch(() => {})
  return p
}

const app: Ear = (heard, lost) => {
  const l = language()
  next(() => {
    native.voice = text => (text === null ? lost() : heard(text))
    return rpc<{ asked?: boolean; fetch?: boolean }>('voice.start', { lang: l })
  }).then(r => {
    if (r.asked) lost(tr('Still can hear you now. Press the microphone again and speak.'))
    if (!r.fetch) return
    lost(tr('Getting the language ready for dictation. This happens only once.'))
    rpc('voice.fetch', { lang: l }).then(() => toast(tr('Dictation is ready.')), (e: Error) => toast(e.message, true))
  }).catch((e: Error) => lost(e.message))
  return {
    stop: () => next(() => rpc<{ text: string }>('voice.stop')).then(r => r.text),
    cancel: () => void next(() => rpc('voice.cancel')).catch(() => {}),
  }
}

const browser: Ear = (heard, lost) => {
  const r = new Browser()
  let text = '', done: ((text: string) => void) | undefined
  r.lang = language()
  r.continuous = r.interimResults = true
  r.onresult = (e: any) => heard(text = [...e.results].map(x => x[0].transcript).join(lang() === 'zh' ? '' : ' ').replace(/\s+/g, ' ').trim())
  r.onerror = (e: any) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') lost(tr('This browser may not use the microphone. Allow it for this page.'))
    else if (e.error !== 'no-speech' && e.error !== 'aborted') lost(tr('This browser can’t take dictation right now.'))
  }
  r.onend = () => (done ? done(text) : lost()) // it ends by itself after a long silence
  r.start()
  return { stop: () => new Promise(end => { done = end; r.stop() }), cancel: () => r.abort() }
}

let quiet: (() => void) | undefined

/** Listens, for one box at a time. `heard` is given all that has been said, each time there is more. `lost` says that it
 *  has ended by itself, and why if there is something to say. */
export function listen(heard: (text: string) => void, lost: (why?: string) => void): Listening {
  quiet?.()
  let last = '', over = false
  const end = () => { over = true; if (quiet === drop) quiet = undefined }
  const drop = (why?: string) => { if (over) return; end(); ear.cancel(); lost(why) }
  quiet = drop
  const ear = (boot.voice ? app : browser)(text => { if (!over) heard(last = text) }, drop)
  return {
    // The last words take a moment. Should they never come, what has been heard is what was said.
    stop: () => Promise.race([ear.stop().catch(() => last), new Promise<string>(late => setTimeout(() => late(last), 4000))]).finally(end),
    cancel: () => { if (!over) { end(); ear.cancel() } },
  }
}

/** A button that writes what is said into `box`, where the cursor stands. Held, it ends when it is let go; clicked, it goes
 *  on until the next click. `changed` hears of every change of the words, and `end` that all of them are there. */
export class Mic {
  readonly el = h('button', { class: 'reader-mic', title: tr('Dictate. Hold and let go to send, or click to start and click again to send.'), 'aria-label': tr('Dictate'),
    onpointerdown: (e: PointerEvent) => this.press(e), onclick: (e: MouseEvent) => { if (!e.detail) this.on ? void this.finish() : this.hear() } }, icon('mic'))
  private ear?: Listening
  /** What stood in the box before, which Esc brings back. */
  private unsaid = ''

  constructor(private readonly box: HTMLTextAreaElement | HTMLInputElement, private readonly to: { begins?(): void; changed(): void; end(): void }) {}

  get on(): boolean { return !!this.ear }

  private press(e: PointerEvent): void {
    if (e.button || e.ctrlKey) return
    e.preventDefault() // the box keeps the keyboard
    if (this.ear) { void this.finish(); return }
    this.hear()
    const ear = this.ear, at = Date.now(), over = new AbortController()
    const up = (e: Event) => { over.abort(); if (e.type === 'pointerup' && Date.now() - at > 400 && this.ear === ear) void this.finish() }
    for (const type of ['pointerup', 'pointercancel']) addEventListener(type, up, { capture: true, signal: over.signal })
  }

  private hear(): void {
    const { value } = this.box, from = this.box.selectionStart ?? value.length, before = value.slice(0, from), after = value.slice(this.box.selectionEnd ?? from)
    this.unsaid = value
    this.ear = listen(text => {
      const head = before + (text && before && !/[\s\p{Script=Han}]$/u.test(before) ? ' ' : '') + text
      this.box.value = text ? head + (after && !/^[\s\p{P}]/u.test(after) ? ' ' : '') + after : value
      this.box.setSelectionRange(head.length, head.length)
      this.tell()
    }, why => { this.ear = undefined; this.tell(); if (why) toast(why) })
    this.to.begins?.()
    this.tell()
  }

  /** Stops listening, and says so once the last of the words are there. */
  async finish(): Promise<void> {
    const ear = this.ear
    if (!ear || this.el.classList.contains('ends')) return
    this.el.classList.add('ends')
    const text = await ear.stop()
    this.el.classList.remove('ends')
    if (this.ear !== ear) return // taken back, or written on by hand
    this.ear = undefined
    this.tell()
    if (text) this.to.end()
    else toast(tr('Nothing was heard.'))
  }

  /** Stops listening and ends nothing: the words stay in the box to be written on, or go again (`back`). */
  hush(back = false): void {
    if (!this.ear) return
    this.ear.cancel()
    this.ear = undefined
    if (back) this.box.value = this.unsaid
    this.tell()
  }

  private tell(): void { this.el.classList.toggle('on', this.on); this.to.changed() }
}
