// Antigravity's CLI (`agy`): reading what it says of itself. How its sessions start and move is in actions.ts.

import { b64 } from './bridge'
import { type AgyLimits, type AgyUsage, type Usage, type UsageWindow } from './store'

export interface Model { id: string; name: string; efforts?: string[]; effort?: string }

/** Where it is, as it reports to its terminal (OSC 7501, `state=blocked:kind=question:app=…:title=…:msg=…`, the
 *  last two in base64): idle, working, blocked on you, done or stopped by an error. */
export interface AgyStatus { state: string; kind: string; title: string; msg: string }

export function readStatus(d: string): AgyStatus | null {
  const f: Record<string, string> = {}
  for (const part of d.split(':')) { const i = part.indexOf('='); if (i > 0) f[part.slice(0, i)] = part.slice(i + 1) }
  if (!f.state) return null
  const text = (v = '') => { try { return new TextDecoder().decode(b64(v)).replace(/\s+/g, ' ').trim() } catch { return '' } }
  return { state: f.state, kind: f.kind ?? '', title: text(f.title), msg: text(f.msg) }
}

const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']

/** It lists a model once an effort (gemini-4-neon-high). Taken apart: the model's own id, and the effort if any. */
export function splitModel(id: string): [string, string] {
  const m = /^(.+)-(none|low|medium|high|xhigh|max)$/.exec(id)
  return m ? [m[1], m[2]] : [id, '']
}

/** Its list with each model once, and the efforts it comes in. */
export function groupModels(list: { id: string; name: string }[]): Model[] {
  const out = new Map<string, Model>()
  for (const x of list) {
    const [id, effort] = splitModel(x.id)
    let m = out.get(id)
    if (!m) out.set(id, (m = { id, name: effort ? x.name.replace(/\s*\([^()]*\)$/, '') : x.name, efforts: [] }))
    if (effort) m.efforts!.push(effort)
  }
  for (const m of out.values()) m.efforts!.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b))
  return [...out.values()]
}

/** An effort `model` takes: the one asked for, else the nearest below it, else its lowest. It won't start with
 *  one it doesn't know. Empty for a model that has none; unchanged for a model that isn't in the list. */
export function fitEffort(effort: string, model: Model | undefined): string {
  if (!effort || !model?.efforts || model.efforts.includes(effort)) return effort
  const at = EFFORTS.indexOf(effort)
  return [...model.efforts].reverse().find(e => EFFORTS.indexOf(e) < at) ?? model.efforts[0] ?? ''
}

/** Its limits, by bucket: `gemini-5h`, `gemini-weekly`, and `3p-…` for the other makers' models. It counts what is
 *  left, and gives no time to a window nothing was used of. */
export function readQuota(q: any): AgyLimits {
  const win = (b: any): UsageWindow | undefined => {
    if (typeof b?.remaining_fraction !== 'number' || b.disabled) return
    return { pct: Math.max(0, Math.min(100, Math.round((1 - b.remaining_fraction) * 1000) / 10)), resets: Date.parse(b.reset_time ?? '') || 0 }
  }
  const pair = (k: string) => { const session = win(q?.[k + '-5h']), week = win(q?.[k + '-weekly']); return session || week ? { session, week } : undefined }
  return { gemini: pair('gemini'), other: pair('3p') }
}

export const GROUPS = [['gemini', 'Gemini models'], ['other', 'Claude and GPT models']] as const

/** The group of models whose limit is nearest, which is the one worth a place in the sidebar. */
export function nearest(u: AgyUsage | undefined, now = Date.now()): (Usage & { of: (typeof GROUPS)[number][1] }) | undefined {
  const full = (w?: UsageWindow) => (w && w.resets > now ? w.pct : 0)
  let best: (Usage & { of: (typeof GROUPS)[number][1] }) | undefined, most = -1
  for (const [k, of] of GROUPS) {
    const g = u?.[k], n = Math.max(full(g?.session), full(g?.week))
    if (g && n > most) { best = { at: u!.at, ...g, of }; most = n }
  }
  return best
}
