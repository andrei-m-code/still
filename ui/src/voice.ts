// What is said, as text. On the Mac the app listens and the Mac itself writes it down (native/Voice.swift); in a browser
// the browser does both, where it can. The Windows and Linux apps have nothing to listen with, so no button shows there.

import { boot, native, rpc } from './bridge'
import { lang, locale } from './lang'
import { toast } from './ui'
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
