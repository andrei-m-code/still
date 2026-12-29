// Checks the tables of texts (words.ts, heard.ts): every translation takes what its English takes, has the forms its
// language needs, and is still said somewhere. That a text has a row at all is the type check's to say.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = f => readFileSync(join(root, f), 'utf8')
const table = f => new Function(`return {${read(f).split(/^.*(?:table|HEARD)[^\n]*= \{$/m)[1].split(/^\}/m)[0]}}`)()
const LANGS = ['es', 'fr', 'zh', 'ru'], FORMS = { es: 2, fr: 2, zh: 0, ru: 3 }
const ANYWHERE = ['computer', 'computerOf', 'computerIn', 'fileManager'] // what lang.ts calls Known
const names = s => new Set([...s.matchAll(/\{(\w+)/g)].map(m => m[1]).filter(n => !ANYWHERE.includes(n)))
const forms = s => [...s.matchAll(/\{\w+#([^}]*)\}/g)].map(m => m[1].split('|').length)

const wrong = [], say = (f, k, what) => wrong.push(`${f}: '${k}' ${what}`)
const code = ['ui/src', 'mobile/web/src', 'web/src'].flatMap(d => readdirSync(join(root, d)).filter(f => f.endsWith('.ts') && !/^(words|heard)\.ts$/.test(f)).map(f => read(join(d, f)))).join('\n')
const literal = k => [`'${k.replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`, JSON.stringify(k), `\`${k}\``]
const all = {}
for (const f of ['ui/src/words.ts', 'mobile/web/src/words.ts', 'web/src/words.ts', 'ui/src/heard.ts']) {
  const rows = all[f] = table(f)
  for (const [k, row] of Object.entries(rows)) {
    const heard = f.endsWith('heard.ts')
    if (!heard && !literal(k).some(x => code.includes(x))) say(f, k, 'is said nowhere')
    if (row.length !== LANGS.length) { say(f, k, `has ${row.length} translations`); continue }
    if (forms(k).some(n => n !== 2)) say(f, k, 'needs two forms in English')
    row.forEach((t, i) => {
      const l = LANGS[i], a = names(k), b = names(t)
      if (heard && !b.has('here')) a.delete('here') // a Mac, an iPhone: the page's own word for it may stand there
      if (!t || t.includes('~')) say(f, k, `isn’t right in ${l}: ${t}`)
      for (const n of a) if (!b.has(n)) say(f, k, `leaves {${n}} out in ${l}`)
      for (const n of b) if (!a.has(n)) say(f, k, `has an unknown {${n}} in ${l}`)
      if (forms(t).some(n => n !== FORMS[l])) say(f, k, `needs ${FORMS[l]} forms in ${l}`)
    })
  }
}
const [ui, ...rest] = Object.entries(all)
for (const [f, rows] of rest) for (const k in rows) if (ui[1][k] && ui[1][k].join() !== rows[k].join()) say(f, k, `differs from ${ui[0]}`)
if (wrong.length) { console.error(wrong.join('\n')); process.exit(1) }
console.log(`${Object.values(all).reduce((n, t) => n + Object.keys(t).length, 0)} texts in ${LANGS.length + 1} languages`)
