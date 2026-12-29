// The language Still speaks: the one chosen in Settings, else the first of the system's that it knows, else English.
//
// The English text is the key, so the code reads as what it shows: tr('Stop {name}?', { name }). Its other
// languages stand beside it in words.ts, and the type check fails for a text that isn't there. In a text:
//   {name}            what is given for `name`
//   {n#file|files}    the form that goes with the number `n`, in the order PLURAL gives for the language
//   Open~verb         what follows a ~ tells two uses of one English word apart, and is never shown
// Nothing here is imported: a browser's sign-in page (web/) and the phone (mobile/) use it before the page is there.

export const LANGS = [['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['zh', '简体中文'], ['ru', 'Русский']] as const
export type Lang = (typeof LANGS)[number][0]
/** One text in each language after English, in the order of LANGS. */
export type Row = readonly [es: string, fr: string, zh: string, ru: string]

/** Which of a text's forms goes with a number. */
const PLURAL: Record<Lang, (n: number) => number> = {
  en: n => (n === 1 ? 0 : 1),
  es: n => (n === 1 ? 0 : 1),
  fr: n => (n < 2 ? 0 : 1),
  zh: () => 0,
  ru: n => (n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2),
}

const rows = new Map<string, Row>()
const names: Record<string, () => string> = {}
let now: Lang = 'en', chosen = ''
export const lang = (): Lang => now

/** The system's languages, the one it prefers first. The Mac and phone apps say them; elsewhere the browser does. */
const theirs = (): readonly string[] => (window as any).__STILL_BOOT__?.langs ?? navigator.languages ?? []
const known = (tag: string): Lang | undefined => LANGS.find(([id]) => tag.toLowerCase().split(/[-_]/)[0] === id)?.[0]

/** Takes up a language: one of LANGS, or anything else to follow the system. */
export function speak(choice = ''): Lang {
  chosen = known(choice) ?? ''
  now = known(choice) ?? theirs().map(known).find(x => x) ?? 'en'
  document.documentElement.lang = now === 'zh' ? 'zh-Hans' : now // it picks the shapes of Chinese characters too
  return now
}

/** The language for dates and numbers: the one Still speaks, in the regional kind the system prefers (es-MX stays
 *  es-MX). A system in a language Still doesn't know keeps its own dates beside the English. */
export function locale(): string | undefined {
  const list = theirs(), mine = list.find(t => known(t) === now)
  return mine === list[0] || (!mine && !chosen) ? undefined : mine ?? now
}

/** Sentences that follow one another, as the language sets them: Chinese puts no space between. */
export const sentences = (...s: (string | undefined)[]): string => s.filter(Boolean).join(now === 'zh' ? '' : ' ')

function fill(text: string, v?: Record<string, string | number>): string {
  if (!text.includes('{')) return text
  return text.replace(/( ?)\{(\w+)(?:#([^}]*))?\}( ?)/g, (_, before: string, name: string, forms: string | undefined, after: string) => {
    if (forms !== undefined) { const f = forms.split('|'); return before + f[Math.min(PLURAL[now](Number(v?.[name])), f.length - 1)] + after }
    const said = String(v?.[name] ?? names[name]?.() ?? `{${name}}`)
    // Chinese sets a space beside Latin letters and digits, and none beside its own characters.
    const own = (c: string | undefined): boolean => now === 'zh' && /\p{Script=Han}/u.test(c ?? '')
    return (own(said[0]) ? '' : before) + said + (own(said.at(-1)) ? '' : after)
  })
}

const at = (row: Row | undefined): string | undefined => row?.[LANGS.findIndex(([id]) => id === now) - 1]
const say = (key: string, v?: Record<string, string | number>): string => fill(at(rows.get(key)) ?? key.replace(/~\w+$/, ''), v)

/** What a text wants filled in, but for what is known everywhere (`Known`). */
type Known = 'computer' | 'computerOf' | 'computerIn' | 'fileManager'
type Names<S> = S extends `${string}{${infer N}}${infer Rest}` ? (N extends `${infer A}#${string}` ? A : N) | Names<Rest> : never
type Wants<S> = Exclude<Names<S>, Known>
/** The texts of a table that want nothing filled in: what a constant may hold, to be said later. */
export type Plain<K extends string> = { [S in K]: [Wants<S>] extends [never] ? S : never }[K]
export type Say<K extends string> = <S extends K>(key: S, ...v: [Wants<S>] extends [never] ? [] : [Record<Wants<S>, string | number>]) => string

/** Adds a table of texts, and gives what says them. */
export function teach<K extends string>(table: Record<K, Row>, known: Partial<Record<Known, () => string>> = {}): Say<K> {
  for (const k in table) rows.set(k, table[k])
  Object.assign(names, known)
  return say as Say<K>
}

// Messages that come from under the page, from the app's native side or a server, are in English whoever reads
// them: one server serves people of several languages. They are matched by their text where they are shown
// (heard.ts), whichever apostrophe they were written with.
const heard: [RegExp, string[], Row][] = []
const exact = new Map<string, Row>()
export function teachHeard(table: Record<string, Row>): void {
  for (const k in table) {
    if (!k.includes('{')) { exact.set(k, table[k]); continue }
    const vars: string[] = []
    const re = k.split(/(\{\w+\})/).map(p => /^\{\w+\}$/.test(p) ? (vars.push(p.slice(1, -1)), '([^]+?)') : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/’/g, '[’\']')).join('')
    heard.push([new RegExp(`^${re}$`), vars, table[k]])
  }
}
/** A message from under the page in the language of the moment, or as it is when it isn't one Still knows. */
export function hear(message: unknown): string {
  const text = message instanceof Error ? message.message : String(message ?? '')
  if (now === 'en' || !text) return text
  const row = exact.get(text.replace(/'/g, '’'))
  if (row) return fill(at(row)!)
  for (const [re, vars, r] of heard) {
    const m = re.exec(text)
    if (m) return fill(at(r)!, Object.fromEntries(vars.map((name, i) => [name, hear(m[i + 1])])))
  }
  return text
}
