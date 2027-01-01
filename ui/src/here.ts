// Still says that it is in use: now and then while it is open, to Still Cloud, which keeps when each copy was last
// heard of (its `/admin`). A copy goes by a random id of its own, and by the account when it is signed in. Nothing of
// what is in it goes along, and a switch in Settings (`settings.counted`) turns it off.

import { boot, mobile, rpc } from './bridge'
import { CLOUD, cloudNow } from './connect'
import { save, unreadable, uuid, ws } from './store'

const EVERY = 10 * 60e3
let last = 0

/** Whether this page has anybody to say it to: a server's own page knows of no Still Cloud. */
export const canSay = (): boolean => !boot.web || !!cloudNow().account
export const counted = (): boolean => ws.settings.counted !== false

/** The id stays while it is off: switched on again, this is the copy it was and not one more. */
export function setCounted(on: boolean): void {
  ws.settings.counted = on ? undefined : false
  last = 0
  save()
  say()
}

function say(): void {
  if (!counted() || !canSay() || unreadable() || Date.now() - last < EVERY - 5000) return
  last = Date.now()
  if (!ws.install) { ws.install = uuid(); save() }
  void rpc('cloud.here', { url: cloudNow().url || CLOUD, id: ws.install, os: boot.web ? 'web' : boot.os ?? 'mac', version: boot.version }).catch(() => {})
}

export function startHere(): void {
  setTimeout(say, 10e3) // sessions come back first, and who is signed in is known by then
  setInterval(say, 60e3)
  // A phone lets nothing run out of sight.
  if (mobile) document.addEventListener('visibilitychange', () => { if (!document.hidden) say() })
}
