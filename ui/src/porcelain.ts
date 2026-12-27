// Reads `git status --porcelain=v2 -z`, for the Changes panel and for the phone app's (mobile/web).

export interface Item { path: string; orig?: string; x: string; y: string; kind: 'staged' | 'unstaged' | 'untracked' | 'conflict' }
/** `n`: how many files have something uncommitted. A file changed both in the index and on disk is two items. */
export interface Porcelain { branch: string; oid: string; upstream: boolean; ahead: number; behind: number; items: Item[]; n: number }

/** Git names files from the top of the repository. `under` is where the shown folder lies in it, with a slash
 *  at its end: only the folder's own files are kept, named from the folder, as every Git action here names them. */
export function parse(raw: string, under = ''): Porcelain {
  const out: Porcelain = { branch: '', oid: '', upstream: false, ahead: 0, behind: 0, items: [], n: 0 }
  const f = raw.split('\0')
  for (let i = 0; i < f.length; i++) {
    const e = f[i]
    if (!e) continue
    if (e.startsWith('# branch.head ')) out.branch = e.slice(14)
    else if (e.startsWith('# branch.oid ')) out.oid = e.slice(13)
    else if (e.startsWith('# branch.upstream ')) out.upstream = true
    else if (e.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(e); if (m) { out.ahead = +m[1]; out.behind = +m[2] } }
    else if (e[0] === '1' || e[0] === '2') {
      const parts = e.split(' ')
      const xy = parts[1]
      const path = parts.slice(e[0] === '1' ? 8 : 9).join(' ')
      const orig = e[0] === '2' ? f[++i] : undefined
      if (xy[0] !== '.') out.items.push({ path, orig, x: xy[0], y: xy[1], kind: 'staged' })
      if (xy[1] !== '.') out.items.push({ path, orig, x: xy[0], y: xy[1], kind: 'unstaged' })
    } else if (e[0] === 'u') {
      const parts = e.split(' ')
      out.items.push({ path: parts.slice(10).join(' '), x: 'U', y: 'U', kind: 'conflict' })
    } else if (e[0] === '?') out.items.push({ path: e.slice(2), x: '?', y: '?', kind: 'untracked' })
  }
  if (under) out.items = out.items.filter(i => i.path.startsWith(under)).map(i => ({ ...i, path: i.path.slice(under.length), orig: i.orig?.startsWith(under) ? i.orig.slice(under.length) : i.orig }))
  out.n = new Set(out.items.map(i => i.path)).size
  return out
}
