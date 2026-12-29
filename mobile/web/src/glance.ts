// What a list says of each session beside its name: where its conversation is, and whether its agent works or
// waits. The server reads that from the conversation itself, so it costs a line per session, not a terminal.

import { rpc } from '../../../ui/src/bridge'
import { isOnline } from '../../../ui/src/connect'
import { type Session, isWorking, ws } from '../../../ui/src/store'
import { told } from '../../../ui/src/chat'

export { doing, told } from '../../../ui/src/chat'

export interface Glance {
  state?: 'working' | 'asking'
  who?: 'u' | 'a' | 'tool'
  tool?: string
  text?: string
  at?: number
  model?: string
}

const known = new Map<string, Glance>()
/** Servers too old to tell. */
const old = new Set<string>()

export const glance = (sid: string): Glance | undefined => known.get(sid)

/** Keeps the glances of what a screen lists while it shows: asked every 3 s while an agent among them works, and
 *  four times less often while all rest, when each would only say what it said before. `news` hears of a change.
 *  Returns what stops it. */
export function followGlances(list: () => Session[], news: () => void): () => void {
  let asked = 0
  const ask = () => {
    const all = list()
    const moving = all.some(s => told(s) && (isWorking(s.id) || known.get(s.id)?.state === 'working'))
    if (document.hidden || (!moving && Date.now() - asked < 12_000)) return
    asked = Date.now()
    void readGlances(all).then(any => { if (any) news() })
  }
  ask()
  const timer = setInterval(ask, 3000)
  return () => clearInterval(timer)
}

/** Asks each server about its sessions among these, and says whether anything is new. */
async function readGlances(list: Session[]): Promise<boolean> {
  let news = false
  await Promise.all(Object.keys(ws.hosts ?? {}).map(async host => {
    if (!isOnline(host)) { old.delete(host); return } // it may come back newer
    const sessions = list.filter(s => s.host === host && told(s)).map(s => s.id)
    if (old.has(host) || !sessions.length) return
    try {
      const r = await rpc<Record<string, Glance>>('session.glance', { host, sessions })
      for (const id of sessions) {
        const next = r[id] ?? {}
        if (JSON.stringify(known.get(id) ?? {}) === JSON.stringify(next)) continue
        known.set(id, next)
        news = true
      }
    } catch (e) {
      if (/doesn.t know/.test(String((e as { said?: string }).said))) old.add(host)
    }
  }))
  return news
}
