// What a shell or a process has printed, as text that wraps to this window and scrolls for each person alone. It is
// read off the terminal beneath, which has one width for everyone: a line that takes several rows there is one here.

import { type IBufferCell, type ITheme } from '@xterm/xterm'
import { type Around, type Chat, follow } from './chat'
import { inline } from './markdown'
import { ws } from './store'
import { type TermView } from './term'
import { h, setKids, xbtn } from './ui'
import { tr } from './words'

/** The most lines kept in the page. */
const MOST = 3000
const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const

/** A color of the 256 a terminal has: the theme's sixteen, a cube, and grays. */
function indexed(n: number, theme: ITheme): string {
  if (n < 16) return theme[NAMES[n]] ?? ''
  if (n > 231) return `rgb(${Array(3).fill(8 + (n - 232) * 10)})`
  const part = (i: number) => (i ? 55 + i * 40 : 0)
  return `rgb(${[Math.trunc((n - 16) / 36), Math.trunc((n - 16) / 6) % 6, (n - 16) % 6].map(part)})`
}

/** How a cell is drawn, as CSS. */
function ink(c: IBufferCell, theme: ITheme): string {
  if (c.isAttributeDefault()) return ''
  const hex = (n: number) => '#' + n.toString(16).padStart(6, '0')
  let fg = c.isFgRGB() ? hex(c.getFgColor()) : c.isFgPalette() ? indexed(c.getFgColor(), theme) : ''
  let bg = c.isBgRGB() ? hex(c.getBgColor()) : c.isBgPalette() ? indexed(c.getBgColor(), theme) : ''
  if (c.isInverse()) [fg, bg] = [bg || theme.background || '', fg || theme.foreground || '']
  return [fg && `color:${fg}`, bg && `background:${bg}`, c.isBold() && 'font-weight:600', c.isDim() && 'opacity:.6', c.isItalic() && 'font-style:italic',
    c.isUnderline() && 'text-decoration:underline', c.isInvisible() && 'visibility:hidden'].filter(Boolean).join(';')
}

export function lines(t: TermView, around: Around, leave: () => void): Chat {
  const term = t.term
  const list = h('div'), live = h('div'), now = h('div', { class: 'm-now' })
  // A program that holds the whole screen, an editor say, prints no lines: it draws.
  const full = h('div', { class: 'reader-empty', hidden: true }, h('p', null, tr('A full-screen program is running. It shows in the terminal.')), h('button', { class: 'btn', onclick: leave }, tr('Show Terminal')))
  const el = h('div', { class: 'm-chat t-lines' }, list, live, now, full)
  const end = follow(el, around.away)
  /** Where in the terminal the lines begin that may still change: those above are in `list` for good. */
  let mark: ReturnType<typeof term.registerMarker> | undefined
  let on = false, queued = 0, cols = 0, theme: ITheme | undefined

  /** The line that begins at a row, and the row after it. */
  function line(y: number): [HTMLElement, number] {
    const b = term.buffer.normal, rows = [b.getLine(y)!]
    while (b.getLine(y + rows.length)?.isWrapped) rows.push(b.getLine(y + rows.length)!)
    const parts: (Node | string)[] = []
    let text = '', style = '', cell: IBufferCell | undefined
    const flush = () => { if (text) parts.push(style ? h('span', { style }, ...inline(text, true)) : h('span', null, ...inline(text, true))); text = '' }
    rows.forEach((row, i) => {
      const last = i === rows.length - 1, n = last ? row.translateToString(true).length : row.length
      for (let x = 0; x < row.length; x++) {
        cell = row.getCell(x, cell)
        if (!cell || !cell.getWidth()) continue // the second half of a wide character
        const css = ink(cell, theme!)
        if (last && x >= n && !css.includes('background')) break
        if (css !== style) { flush(); style = css }
        text += cell.getChars() || ' '
      }
    })
    flush()
    return [h('div', { class: 't-line' }, ...parts), y + rows.length]
  }

  function draw(): void {
    queued = 0
    if (!on) return
    if (t.replaying) return soon()
    const b = term.buffer.normal, away = term.buffer.active.type === 'alternate'
    full.hidden = !away
    list.hidden = live.hidden = away
    if (away) return
    // From the start again when lines were cleared, or stand elsewhere since a new width, or have other colors.
    if (!mark || mark.isDisposed || cols !== term.cols || theme !== term.options.theme) { mark?.dispose(); mark = undefined; list.replaceChildren() }
    const begun = !!mark
    el.style.setProperty('--term-size', `${ws.settings.fontSize}px`)
    cols = term.cols
    theme = term.options.theme
    let y = mark?.line ?? Math.max(0, b.length - MOST), last = b.baseY + b.cursorY
    while (y > 0 && b.getLine(y)?.isWrapped) y--
    for (let i = b.length - 1; i > last; i--) if (b.getLine(i)?.translateToString(true)) last = i
    const past: HTMLElement[] = [], still: HTMLElement[] = []
    let from = -1
    while (y <= last && b.getLine(y)) {
      const [row, next] = line(y)
      if (next <= b.baseY) past.push(row)
      else { if (from < 0) from = y; still.push(row) }
      y = next
    }
    list.append(...past)
    setKids(live, still)
    mark?.dispose()
    mark = term.registerMarker((from < 0 ? last : from) - b.baseY - b.cursorY)
    if (end.stuck()) while (list.childElementCount > MOST) list.firstChild!.remove()
    end.grew(begun, past.length > 0)
  }
  const soon = (): void => { if (on && !queued) queued = window.setTimeout(draw, 40) }
  term.onWriteParsed(soon)
  term.onResize(soon)
  term.buffer.onBufferChange(soon)

  return {
    el,
    start: () => { on = true; draw(); end.back() },
    stop: () => { on = false; clearTimeout(queued); queued = 0 },
    // What was typed shows as the terminal prints it. Only one that has to wait says so here.
    sent: (text, _pictures, _files, undo) => {
      const note = h('small'), bubble = h('div', { class: 'm-say queued' }, h('span', null, text), note, undo ? xbtn(tr('Cancel'), undo) : null)
      end.toEnd()
      return { say: (...what) => { note.replaceChildren(...what); if (what.length) now.before(bubble); else bubble.remove() }, given: () => {}, drop: () => bubble.remove() }
    },
    foot: (...nodes) => { setKids(now, nodes); end.settle() },
    at: () => '',
    model: () => '',
    toEnd: end.toEnd,
  }
}
