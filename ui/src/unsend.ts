// Taking back a message that an agent has been given and hasn't read. Claude and Antigravity keep what waits for its
// turn themselves, and ↑ on an empty prompt puts all of it back there: so the prompt is wiped, and what is still to be
// read is given again. Codex takes a message into the turn at once, and has nothing to give back.

import { promptText } from './actions'
import { type Held, typed } from './bridge'
import { type Session, agentName, sess } from './store'
import { type TermView, terms } from './term'
import { toast } from './ui'
import { tr } from './words'

/** A message an agent has: its words, and the pictures that went with it. */
export interface Given { text: string; files?: Held[] }

export const handsBack = (s: Session | undefined): boolean => s?.kind === 'claude' || s?.kind === 'agy'

const pause = (ms: number) => new Promise(done => setTimeout(done, ms))
async function until(is: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; !is(); await pause(40)) if (Date.now() > end) return false
  return true
}

/** Gives an agent a message through its terminal, as a paste of one's own and then Return once that has landed. */
export async function give(t: TermView, m: Given): Promise<void> {
  // An agent takes a path that is pasted alone for the picture itself, and says so on its prompt line.
  for (const [i, f] of (m.files ?? []).entries()) {
    t.term.paste(typed(f.path))
    await until(() => ((promptText(t) ?? '').match(/\[Image/g)?.length ?? 0) > i, 2400)
    t.term.input(' ', true)
  }
  if (m.text) t.term.paste(m.text)
  await pause(150)
  t.term.input('\r', true)
}

/** All that stands on the prompt, however many lines it takes, unless it is something said long ago that ↑ brought up. */
function onPrompt(t: TermView): string[] | null {
  const b = t.term.buffer.active, words = (y: number) => b.getLine(y)?.translateToString(true) ?? ''
  let y = b.length - 1
  while (y >= 0 && !/^[❯>]/.test(words(y))) y--
  if (y < 0 || /^─+ History /.test(words(y - 1))) return null
  const all = [words(y).slice(1)]
  while (++y < b.length && !/^\s*─{5}/.test(words(y))) all.push(words(y))
  return all
}

const squash = (s: string) => s.replace(/\s+/g, '')

/** Whether what came back to the prompt is what waited, and nothing besides: somebody may have typed a message there that
 *  Still knows nothing of. A long paste stands there as "[Pasted text #1 +5 lines]" and a picture as "[Image #1]", and of
 *  a prompt that takes many rows a part may be out of sight. */
export function isAll(prompt: string[] | null, all: Given[]): boolean {
  if (!prompt) return false
  const shows = prompt.join('\n'), want = squash(all.map(m => m.text).join('\n'))
  if ((shows.match(/\[Image[^\]]*\]/g)?.length ?? 0) !== all.reduce((n, m) => n + (m.files?.length ?? 0), 0)) return false
  const parts = shows.replace(/\[Image[^\]]*\]/g, '').split(/\[Pasted text[^\]]*\]/).map(squash)
  let at = 0
  for (const part of parts) {
    const i = want.indexOf(part, at)
    if (i < 0) return false
    at = i + part.length
  }
  return parts.length > 1 || prompt.length > 8 || parts[0].length === want.length
}

/** Takes one of the messages an agent has back, out of all that it has, in order. The keys go through `type`, which says
 *  so when they don't get there. */
export async function unsend(sid: string, one: Given, all: Given[], type: (keys: string) => boolean): Promise<boolean> {
  const t = terms.get(sid), agent = agentName(sess(sid)?.kind ?? 'claude'), free = t && promptText(t)
  if (!t || free === undefined) return false
  if (free !== '') { toast(free === null ? tr('{agent} shows something that only the terminal has.', { agent }) : tr('There is unsent text in the terminal')); return false }
  const arrow = (c: string) => (t.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + c
  if (!type(arrow('A'))) return false
  const came = await until(() => !!promptText(t), 1500)
  if (came) await pause(120) // the rest of it is drawn
  if (!came || !isAll(onPrompt(t), all)) {
    // It has read them meanwhile and ↑ brought up an old one, which ↓ puts away, or there is more than is known here,
    // which goes back as it came.
    if (came && type(arrow('B')) && !await until(() => promptText(t) === '', 500)) type('\r')
    toast(tr('{agent} has already read it, or can’t give it back now.', { agent }))
    return false
  }
  // ⌃U takes a line at a time. ⌃C would stop the turn.
  for (let i = 0; i < 20 && promptText(t) !== ''; i++) { if (!type('\x15'.repeat(40))) return false; await pause(80) }
  for (const m of all) {
    if (m === one) continue
    await give(t, m)
    await until(() => promptText(t) === '', 1500)
  }
  return true
}
