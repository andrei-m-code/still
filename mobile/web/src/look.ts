// What the computer's own Still shows, so that the phone shows the same: the usage limits, and the colors and
// line spacing of its terminals.

import { boot, rpc } from '../../../ui/src/bridge'
import { nearest } from '../../../ui/src/agy'
import { type AgyUsage, type Usage, online, save, ws } from '../../../ui/src/store'
import { refreshTermThemes, terms } from '../../../ui/src/term'
import { paint } from '../../../ui/src/themes'
import { h, icon } from '../../../ui/src/ui'
import { usageRing } from '../../../ui/src/usage'
import { redraw } from './nav'
import { tr } from './words'

interface Look {
  usage?: Usage; codexUsage?: Usage; agyUsage?: AgyUsage
  style?: { theme: string; lineHeight: number; minContrast: number }
  dark?: boolean
  themes?: Record<string, string> // sessions with colors of their own
}

let look: Look = {}
let at = 0

/** Asks the servers what their computer shows: every half minute, or `soon` after the app comes back. */
export async function refreshLook(soon = false): Promise<void> {
  const hosts = Object.values(ws.hosts ?? {}).filter(x => !x.off && online.has(x.id))
  if (!hosts.length || document.hidden || Date.now() - at < (soon ? 3000 : 30_000)) return
  at = Date.now()
  for (const host of hosts) {
    // Only the person whose computer it is gets an answer with anything in it.
    const l = await rpc<Look>('app.look', { host: host.id }).catch(() => null)
    if (!l || !(l.style || l.usage || l.codexUsage || l.agyUsage)) continue
    const was = JSON.stringify(look)
    look = l
    Object.assign(ws, { usage: l.usage, codexUsage: l.codexUsage, agyUsage: l.agyUsage }) // what asking about them reads
    wear(host.id, l)
    if (JSON.stringify(l) !== was) redraw()
    return
  }
}

function wear(host: string, l: Look): void {
  let changed = false
  for (const s of Object.values(ws.sessions)) {
    if (s.host === host && s.theme !== l.themes?.[s.id]) { s.theme = l.themes?.[s.id]; changed = true }
  }
  const st = l.style
  if (st) {
    // A computer that follows its system is followed by what that is now.
    const theme = st.theme === 'system' && l.dark !== undefined ? (l.dark ? 'dark' : 'light') : st.theme || 'system'
    const next = { theme, lineHeight: st.lineHeight || 1.45, minContrast: st.minContrast || 1 }
    if (Object.entries(next).some(([k, v]) => (ws.settings as any)[k] !== v)) {
      Object.assign(ws.settings, next)
      changed = true
    }
  }
  if (!changed) return
  dress()
  save()
}

let dressed = (): void => {}
export const onDress = (f: () => void): void => { dressed = f }

/** Paints the page, its terminals and the system's bars as the settings say. */
export function dress(): void {
  const look = paint(ws.settings.theme)
  refreshTermThemes()
  for (const t of terms.values()) t.applySettings()
  if (boot.web) dressed() // by the color of the screen in front
  else void rpc('appearance', { theme: look }).catch(() => {})
}

/** The usage limits, as the desktop's compact view draws them: a line under the list, which is what the screen is for. */
export function usageFoot(): HTMLElement | null {
  const now = Date.now()
  const group = (name: string, glyph: string, u?: Usage) => {
    const limits = [...(u?.session ? [{ label: tr('Session'), w: u.session }] : []), ...(u?.week ? [{ label: tr('Week'), w: u.week }] : [])]
    if (!limits.length) return null
    const { ring, figures } = usageRing(limits, now)
    return h('div', { class: 'usage-group' }, h('span', { class: 'usage-who', 'aria-label': name }, ring, icon(glyph)), figures)
  }
  const groups = [group('Claude', 'agent', look.usage), group('Codex', 'codex', look.codexUsage), group('Antigravity', 'agy', nearest(look.agyUsage, now))].filter(Boolean) as HTMLElement[]
  return groups.length ? h('footer', { class: 'usage compact m-usage' }, groups) : null
}
