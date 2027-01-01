// What was opened to follow a subagent or a command in the background closes once that is over, be it a tab or a tile.

import { focusActive } from './actions'
import { groups, locate, removeKey, vkey } from './layout'
import { type Canvas, type View, afterRender, cv, invalidate, save, ws } from './store'
import { isOver } from './tasks'
import { dropDoc, hasKeys, isRead } from './views'

type Shown = Exclude<View, { t: 's' }>

/** Takes a file's or a diff's tile off the board. */
export function takeOff(c: Canvas, key: string): void {
  c.gridViews = c.gridViews?.filter(x => vkey(x) !== key)
  if (c.gridCustom) delete c.gridCustom.by[key]
  if (c.gridFocus === key) c.gridFocus = undefined
}

/** Closes one where it shows, and leads back to the session it was opened from. The keyboard goes there only if the
 *  view had it: somebody may be writing elsewhere. */
function close(c: Canvas, v: Shown, sid: string): void {
  const key = vkey(v), keys = c === cv() && hasKeys(key), at = locate(c, key)
  if (at) {
    const front = at.g.tabs[at.g.active] === at.g.tabs[at.i]
    removeKey(c, key)
    const back = at.g.tabs.findIndex(x => x.t === 's' && x.sid === sid)
    if (front && back >= 0) at.g.active = back
  }
  if (c.gridViews?.some(x => vkey(x) === key)) {
    const front = c.gridFocus === key
    takeOff(c, key)
    if (front) c.gridFocus = sid
  }
  dropDoc(key)
  save()
  invalidate('canvas', 'sidebar', 'toolbar', 'explorer')
  if (keys) afterRender(focusActive)
}

function look(): void {
  for (const c of Object.values(ws.canvases)) {
    for (const v of [...groups(c.tree).flatMap(g => g.tabs), ...(c.gridViews ?? [])]) {
      if (v.t !== 'f' || !v.task || !isOver(v.task)) continue
      // One that is being read stays, for good: closed once it was read to its end, it would go under one's eyes.
      if (isRead(vkey(v))) { delete v.task; save() } else close(c, v, v.task[0])
    }
  }
}
setInterval(look, 1000)
