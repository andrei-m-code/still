// Motion that explains a change: something came, went or moved. The new state is real on the first frame, laid out
// and clickable, and what is here only draws the way there.

/** Reduce Motion is on in the system: everything goes straight to its end state. */
export const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

// `--move` in the style sheet, and the curve small things arrive on.
const MOVE = { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' }
const POP = { duration: 260, easing: 'cubic-bezier(.3, 1.4, .6, 1)' }

/** A dot or a check that has just come pops in, once. */
export function pop(el?: Element | null): void {
  if (el && !calm()) el.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], POP)
}
/** Words that have just come fade in. */
export function fade(el?: Element | null): void {
  if (el && !calm()) el.animate([{ opacity: 0 }, { opacity: 1 }], MOVE)
}

/** One thing a list shows, by its key: where it stands and how tall it is. What stands in a block (`in`, the key of a
 *  spot with `block`) is measured against it, since a block moves as one. `open` is whether it is unfolded, with the
 *  `arrow` that says so, and `state` anything else about it whose change is worth showing. */
export interface Spot {
  key: string; el: HTMLElement; x: number; y: number; h: number
  in?: string; block?: boolean; round?: string; open?: boolean; arrow?: Element | null; state?: string
}
type Was = Pick<Spot, 'x' | 'y' | 'in' | 'open' | 'state'>
interface Flight { el: Element; frames: Keyframe[]; start: number; anim: Animation }
const lists = new Map<string, { was: Map<string, Was>; flying: Map<string, Flight> }>()

/** What `name` showed is forgotten: drawn again it stands there with nothing moving, as the first time. */
export function forget(name: string): void {
  lists.get(name)?.flying.forEach(f => f.anim.cancel())
  lists.delete(name)
}

/** Asked for once a list has been drawn, with all of it measured (`null`: it doesn't show). Against the last time,
 *  what stands elsewhere glides there from where it was, and what is new fades in where it stands, or is uncovered
 *  from its top edge when its own arrow was pressed (`asked`). What is gone is only forgotten: a ghost of it would
 *  lie under the rows that close the gap. Returns the spots whose `state` is another than it was.
 *
 *  A list is drawn again often, and a row may be replaced in mid-flight: each motion is kept by key with when it
 *  began, and goes on from there on the node that has taken its place. */
export function glide(name: string, spots: Spot[] | null, asked = false): Spot[] {
  if (!spots) { forget(name); return [] }
  const had = lists.get(name), t = document.timeline.currentTime as number | null
  const flying = had?.flying ?? new Map<string, Flight>()
  lists.set(name, { flying, was: new Map(spots.map(({ key, x, y, in: at, open, state }) => [key, { x, y, in: at, open, state }])) })
  const els = new Map<string, Element>()
  for (const s of spots) { els.set(s.key, s.el); if (s.arrow) els.set(s.key + '>', s.arrow) }
  for (const [k, f] of flying) {
    const el = els.get(k), over = t == null || t - f.start >= MOVE.duration
    if (el === f.el && !over) continue
    f.anim.cancel() // also on a node that was kept for something else
    if (!el || over) flying.delete(k)
    else { f.el = el; f.anim = el.animate(f.frames, MOVE); f.anim.startTime = f.start }
  }
  if (!had || t == null || calm() || document.hidden) return []
  const old = (s: Spot) => { const w = had.was.get(s.key); return w && w.in === s.in ? w : undefined }
  const fresh = spots.filter(s => !old(s)), came = new Set(fresh.map(s => s.key))
  // A large change is quiet: a server that connects, an import, a workspace that opens from elsewhere.
  if (!asked && (fresh.length > 12 || fresh.some(s => s.block))) return []
  const fly = (k: string, el: Element, frames: Keyframe[]) => {
    flying.get(k)?.anim.cancel()
    const anim = el.animate(frames, MOVE)
    anim.startTime = t // all of a frame's motion keeps one pace
    flying.set(k, { el, frames, start: t, anim })
  }
  for (const s of spots) {
    const w = old(s)
    if (!w) continue
    let dx = w.x - s.x, dy = w.y - s.y
    if (dx || dy) {
      // Moved again on its way: from where it is seen, not from where it was going.
      if (flying.has(s.key)) { const m = new DOMMatrix(getComputedStyle(s.el).transform); dx += m.e; dy += m.f }
      fly(s.key, s.el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }])
    }
    if (s.arrow && w.open !== undefined && w.open !== s.open) fly(s.key + '>', s.arrow, [{ transform: `rotate(${s.open ? 0 : 90}deg)` }, { transform: `rotate(${s.open ? 90 : 0}deg)` }])
  }
  // What is new. A block's rows come with their block.
  const runs = new Map<string, Spot[]>()
  for (const s of fresh) {
    if (s.in && came.has(s.in)) continue
    if (!asked) fly(s.key, s.el, [{ opacity: 0 }, { opacity: 1 }])
    else runs.set(s.in ?? '', [...runs.get(s.in ?? '') ?? [], s])
  }
  // Unfolded, they are uncovered as one, at the pace at which what is below makes room.
  for (const run of runs.values()) {
    const y0 = Math.min(...run.map(s => s.y)), all = Math.max(...run.map(s => s.y + s.h)) - y0
    for (const s of all > 0 ? run : []) {
      const r = s.round ? ` round ${s.round}` : '', shut = `inset(0 0 100% 0${r})`, open = `inset(0 0 0 0${r})`
      fly(s.key, s.el, [{ clipPath: shut, offset: 0 }, { clipPath: shut, offset: (s.y - y0) / all }, { clipPath: open, offset: (s.y + s.h - y0) / all }, { clipPath: open, offset: 1 }])
    }
  }
  return spots.filter(s => { const w = had.was.get(s.key); return !!w && w.state !== s.state })
}
