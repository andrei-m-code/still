// Checks how Spotlight reads what is typed (guess.ts): a search, or something to ask. `=` marks what is the name of
// something, or the start of it, and `~` what the search has a close match for.
import { join } from 'node:path'
import { build } from 'esbuild'

const root = join(import.meta.dirname, '..')
const { outputFiles: [out] } = await build({ entryPoints: [join(root, 'ui/src/guess.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const { addressed, guess } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))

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
usage?
which sessions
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
// Who words are addressed to: what is typed, or said (`+`), then the name (`.` for the session in front, `-` for nobody)
// and what is left to say.
const to = `
to session: do this and that|.|do this and that
to current: do this and that|.|do this and that
To the current session: run the tests|.|run the tests
to this:|.|
to Indexer: run the tests|Indexer|run the tests
to fix login: url is http://a.b|fix login|url is http://a.b
to current do this|-|
to session layout|-|
+To session, do this and that|.|do this and that
+To current. Do this and that|.|Do this and that
+To this session run the tests|.|run the tests
+To currently running agents say hi|-|
+Total: five|-|
to nobody here: hello|-|
to Review: api: look again|Review: api|look again
to fix login tests: go on|fix login tests|go on
to indexers: go on|-|
+To Indexer run the tests|Indexer|run the tests
+To indexer, run the tests|Indexer|run the tests
+To fix login tests go on|fix login tests|go on
+To indexers go on|-|
+A reviewer should look at this|-|
+A session is stuck|-|
+给测试运行一遍|测试|运行一遍
a la session en cours : lance les tests|.|lance les tests
a la sesión actual: ejecuta las pruebas|.|ejecuta las pruebas
à la session en cours : lance les tests|.|lance les tests
текущей сессии: запусти тесты|.|запусти тесты
+В текущую сессию запусти тесты|.|запусти тесты
当前会话：运行测试|.|运行测试
+给当前会话运行测试|.|运行测试
src/main.ts: 12|-|`
const names = ['Indexer', 'fix login', 'fix login tests', 'Review: api', '测试', 'reviewer']
for (const line of to.split('\n').filter(Boolean)) {
  const said = line[0] === '+', [text, name, words] = line.slice(said ? 1 : 0).split('|'), a = addressed(text, said, names)
  n++
  if ((a ? a.name || '.' : '-') !== name || (a?.words ?? '') !== words) { wrong++; console.error(`“${text}” is addressed as ${JSON.stringify(a)}`) }
}
// Whatever is pasted, it is read on every key.
for (const [text, said] of [['to ' + ' '.repeat(50_000) + 'x', false], ['to ' + ' '.repeat(50_000) + 'x', true], ['to ' + 'a '.repeat(25_000), true], ['给'.repeat(50_000), true]]) {
  const from = performance.now()
  addressed(text, said, names)
  guess(text, false, false)
  if (performance.now() - from > 100) { wrong++; console.error(`${text.slice(0, 5)}… of ${text.length} characters takes ${Math.round(performance.now() - from)} ms`) }
}
if (wrong) process.exit(1)
console.log(`${n} ways to type into Spotlight`)
