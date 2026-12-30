// Checks how Spotlight reads what is typed (guess.ts): a search, or something to ask. `=` marks what is the name of
// something, or the start of it, and `~` what the search has a close match for.
import { join } from 'node:path'
import { build } from 'esbuild'

const root = join(import.meta.dirname, '..')
const { outputFiles: [out] } = await build({ entryPoints: [join(root, 'ui/src/guess.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const { guess } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))

const search = `
api
=api
=new shell
~dark theme
usage
commit
commit message
src/main.ts
=show sessions
=split
open api
what
why
is api
port 3000
fix login bug
=fix the login bug on mobile
~fix the login bug on mobile safari
>new shell
?
=change workspace
=keep mac awake
тёмная тема
=новая сессия
сессии
modo oscuro
=nouvelle session
深色主题
终端
=打开工作区`
const ask = `
how much of my week is left
switch all sessions to opus
say to this session that the tests pass
tell this session to run the tests
скажи этой сессии запустить тесты
commit and push still
что сейчас работает?
who is waiting for me
what's running
which agents are idle?
which one needs me
? usage
api?? why is it down?
put api on the left and the two tests on the right
stop api
mute everything on the mac mini
invite ann@example.com to this computer
tell the docs session to stop at the introduction
make the terminal font bigger
turn on dark theme
open the web version
show the diff of still
api and tests side by side please
сколько осталось на неделю
переключи все сессии на opus
останови сервер
¿cuánto me queda esta semana?
cambia el tema a oscuro
combien me reste-t-il cette semaine
mets api à gauche
把所有会话切换到 opus
哪个会话在等我
这周还剩多少额度？
提交并推送 still`
let wrong = 0, n = 0
for (const [want, list] of [['search', search], ['ask', ask]]) for (const line of list.split('\n').filter(Boolean)) {
  const mark = '=~'.includes(line[0]) ? line[0] : '', text = mark ? line.slice(1) : line, got = guess(text, mark === '=', !!mark)
  n++
  if (got !== want) { wrong++; console.error(`“${text}” is read as ${got}, not ${want}`) }
}
if (wrong) process.exit(1)
console.log(`${n} ways to type into Spotlight`)
