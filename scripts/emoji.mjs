// Writes ui/src/emoji.ts, every emoji to pick an icon from, from Unicode's own list: node scripts/emoji.mjs
import { writeFileSync } from 'node:fs'

const text = await (await fetch('https://unicode.org/Public/emoji/latest/emoji-test.txt')).text()
const groups = []
for (const line of text.split('\n')) {
  const g = /^# group: (.+)/.exec(line), e = /; fully-qualified\s+# (\S+) E[\d.]+ (.+)$/.exec(line)
  if (g) groups.push([g[1], []])
  else if (e && !e[2].includes('skin tone')) groups.at(-1)[1].push(e[1] + e[2])
}
const all = groups.filter(g => g[1].length && g[0] !== 'Component')
if (all.length !== 9 || all.flatMap(g => g[1]).length < 1500) throw new Error('That is not the list it was.')
writeFileSync(new URL('../ui/src/emoji.ts', import.meta.url), `// Made by scripts/emoji.mjs from Unicode's emoji-test.txt, version ${/# Version: (\S+)/.exec(text)[1]}. Don't edit.
/*! Emoji data © ${/© (\d+)/.exec(text)[1]} Unicode, Inc. https://www.unicode.org/license.txt */

/** Every emoji but for its skin tones, by Unicode's groups and in its order: each with its name right behind it. */
export const EMOJI: [group: string, all: string][] = [
${all.map(([name, l]) => `  [${JSON.stringify(name)}, ${JSON.stringify(l.join('|'))}],`).join('\n')}
]
`)
console.log(all.map(g => `${g[0]} ${g[1].length}`).join(', '))
