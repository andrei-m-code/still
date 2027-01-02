// Checks that what each agent asks is still read off its screen (`menuIn`): `menus.txt` has some of their dialogs as
// they were drawn, each headed by its agent, the terminal's width, and what is to be read of it. With --write the
// headings are written anew, to be looked through.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const root = join(import.meta.dirname, '..'), file = join(import.meta.dirname, 'menus.txt')
// Nothing else of the page is needed to read a screen.
const alone = { name: 'alone', setup: b => { b.onResolve({ filter: /^\.\/(store|term|ui|words)$/ }, a => ({ path: a.path, namespace: 'none' })); b.onLoad({ filter: /./, namespace: 'none' }, () => ({ contents: 'module.exports = {}' })) } }
const { outputFiles: [out] } = await build({ entryPoints: [join(root, 'ui/src/menu.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error', plugins: [alone] })
const { menuIn, trustKeys } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))
const all = readFileSync(file, 'utf8').split(/^=== /m).slice(1).map(s => {
  const [top, want, ...lines] = s.replace(/\n+$/, '').split('\n'), [kind, cols] = top.split(' ')
  const m = menuIn(lines, kind, Number(cols))
  // Still says yes to these for an agent that another had it start: to them alone, and to nothing that only mentions trust.
  const asks = /^\s*(Trust this folder\?|Do you trust the contents)/m.test(lines.join('\n')), yes = trustKeys(m)
  if (asks !== !!yes || (yes && !/trust/i.test(m.options[yes.includes('\r') ? m.at - 1 + (yes.match(/\x1b\[B/g)?.length ?? 0) - (yes.match(/\x1b\[A/g)?.length ?? 0) : yes - 1].label))) { console.error(`${top}\n  trust ${JSON.stringify(yes)}`); process.exitCode = 1 }
  return { top, want, lines, got: JSON.stringify(m && [m.head, m.title, m.body.map(p => (p.code ? '$ ' : '') + p.t), m.options.map(o => o.label + (o.note && ` (${o.note})`)), m.at]) }
})
if (process.argv[2] === '--write') writeFileSync(file, all.map(x => `=== ${x.top}\n${x.got}\n${x.lines.join('\n')}\n`).join('\n'))
const bad = all.filter(x => x.got !== x.want)
for (const x of bad) console.error(`${x.top}\n  read ${x.got}\n  not  ${x.want}`)
if (bad.length && process.argv[2] !== '--write') process.exit(1)
console.log(`${all.length} dialogs of 3 agents`)
