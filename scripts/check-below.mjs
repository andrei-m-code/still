// Checks what is made of the processes below an agent (`readBelow`): which are agents, under whom they stand, and which
// are the commands Antigravity left running, and which agents a command line starts (`startsIn`). A process here is its id, the one it is under, and its words; `*` before
// them says that it has a terminal to itself.
import { join } from 'node:path'
import { build } from 'esbuild'

const root = join(import.meta.dirname, '..')
const alone = { name: 'alone', setup: b => { b.onResolve({ filter: /^\.\/(store|bridge)$/ }, a => ({ path: a.path, namespace: 'none' })); b.onLoad({ filter: /./, namespace: 'none' }, () => ({ contents: 'module.exports = { mobile: true }' })) } }
const { outputFiles: [out] } = await build({ entryPoints: [join(root, 'ui/src/below.ts')], bundle: true, write: false, format: 'esm', logLevel: 'error', plugins: [alone] })
const { isShellOf, readBelow, startsIn } = await import('data:text/javascript;base64,' + Buffer.from(out.contents).toString('base64'))

const mcp = [2, 1, 'node', './mcp-servers/mail/index.js']
const cases = [
  ['Antigravity starts Codex, which starts Claude', 'agy', 0, [[1, 0, '/x/agy', '--settings', '{}'], [3, 1, '*/bin/zsh', '-c', 'codex exec "fix the tests"'], [4, 3, 'codex', 'exec', 'fix the tests'],
    [5, 4, '/bin/zsh', '-lc', 'claude -p "read the docs"'], [6, 5, '/u/.local/bin/claude', '-p', 'read the docs', '--output-format', 'json']],
  ['4<0 codex: fix the tests', '6<4 claude: read the docs']],
  ['its commands, not its servers nor what it waits for', 'agy', 2, [[1, 0, 'agy'], mcp, [3, 1, '*sleep', '77'], [4, 1, '*/bin/zsh', '-c', 'npm run dev'], [5, 4, 'node', 'vite'], [6, 1, '*/bin/zsh', '-c', 'make']],
    ['3<0 $ sleep 77', '4<0 $ npm run dev']],
  ['none left running', 'agy', 0, [[1, 0, 'agy'], mcp, [6, 1, '*/bin/zsh', '-c', 'make']], []],
  ['a command that is an agent is that agent', 'agy', 1, [[1, 0, 'agy'], [3, 1, '*/bin/zsh', '-c', 'codex exec go'], [4, 3, 'codex', 'exec', 'go']], ['4<0 codex: ']],
  ['where terminals say nothing (Windows)', 'agy', 1, [[1, 0, 'C:\\x\\agy.exe'], mcp, [3, 1, 'conhost.exe', '0x4'], [4, 1, 'powershell.exe', '-Command', 'npm run dev']], ['4<0 $ npm run dev']],
  ['one installed as a script that starts the real one', 'claude', 0, [[1, 0, 'claude', '--name', 'Main'], [3, 1, '/bin/zsh', '-c', 'x'], [4, 3, 'node', '/usr/bin/codex.js', 'exec', 'do it all'], [5, 4, '/v/codex', 'exec', 'do it all']], ['4<0 codex: do it all']],
  ['the session itself behind a script', 'codex', 0, [[1, 0, 'cmd.exe', '/c', 'codex'], [2, 1, 'node', 'codex.js', 'resume'], [3, 2, 'codex.exe', 'resume'], [4, 3, 'claude', '-p', 'say hi']], ['4<0 claude: say hi']],
  ['one of its own kind', 'claude', 0, [[1, 0, 'claude', '--name', 'Main'], [3, 1, 'claude', '-p', 'count the files']], ['3<0 claude: count the files']],
  ['agents that only serve', 'claude', 0, [[1, 0, 'claude'], [2, 1, 'codex', 'mcp-server'], [3, 1, 'claude', '--claude-in-chrome-mcp'], [4, 1, 'codex', 'app-server'], [5, 1, 'codex', '--version'], [6, 1, 'vim', 'codex']], []],
  ['Codex’s own helper', 'codex', 0, [[1, 0, 'codex', 'resume', 'x'], [2, 1, 'codex', '--codex-run-as-fs-helper']], []],
  ['a flag that is no such thing', 'claude', 0, [[1, 0, 'claude'], [2, 1, 'agy', '--sandbox', '-p', 'look around'], [3, 1, 'claude', '--mcp-config', 'x.json', '-p', 'look too']], ['2<0 agy: look around', '3<0 claude: look too']],
  ['in the sandbox of one that only serves', 'claude', 0, [[1, 0, 'claude'], [2, 1, 'codex', '-c', 'a="b c"', 'sandbox', '--', 'claude', '-p', 'x'], [3, 2, 'claude', '-p', 'read it all']], ['3<0 claude: read it all']],
  ['serving, after settings', 'codex', 0, [[1, 0, 'codex', 'resume', 'x'], [2, 1, 'codex', '-c', 'features.code_mode_host=true', 'app-server'], [3, 1, 'codex', '--enable', 'x', 'exec-server'], [4, 1, 'claude', 'bg-pty-host', '--', 'x'], [5, 1, 'claude', 'daemon', 'run']], []],
  ['asked by a file', 'claude', 0, [[1, 0, 'claude'], [2, 1, '/bin/zsh', '-c', 'x'], [3, 2, '/A/CodexCLI.app/Contents/MacOS/codex', 'exec', '-s', 'read-only', '-c', 'model_reasoning_effort=high', '-']], ['3<0 codex: ']],
  ['named by a version, or by a kind of computer', 'agy', 0, [[1, 0, 'agy'], [2, 1, '/u/.local/share/claude/versions/2.1.358', '-p', 'one two'], [3, 1, 'node', '--no-warnings', '/n/@anthropic-ai/claude-code/cli.js', '-p', 'three four'], [4, 1, '/n/codex-aarch64-apple-darwin', 'exec', 'five six'], [5, 1, '/x/2.1.358', 'a b']], ['2<0 claude: one two', '3<0 claude: three four', '4<0 codex: five six']],
  ['gone', 'claude', 0, [], []],
]
// What an agent runs as itself: its conversation is told by any of these.
const chain = readBelow('claude', [[1, 0, 'claude'], [3, 1, 'node', '/n/codex.js', 'exec', 'do it all'], [4, 3, '/bin/sh', 'x'], [5, 4, '/v/codex', 'exec', 'do it all'], [6, 5, 'claude', '-p', 'read the docs']].map(([pid, up, ...argv]) => ({ pid, up, argv }))).map(f => f.pids.join(' ')).join(', ')
let bad = 0
if (chain !== '3 5, 6') { bad++; console.error(`what an agent runs as itself\n  read ${chain}`) }
for (const [name, kind, commands, list, want] of cases) {
  const got = readBelow(kind, list.map(([pid, up, first, ...rest]) => ({ pid, up, own: first[0] === '*', argv: [first.replace(/^\*/, ''), ...rest] })), commands).map(f => `${f.pid}<${f.up} ${f.by ? f.by + ':' : '$'} ${f.label}`)
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.error(`${name}\n  read ${JSON.stringify(got)}\n  not  ${JSON.stringify(want)}`) }
}
const lines = [
  ['codex exec "fix it"', 'codex'], ['cd x && agy --sandbox -p "$(cat brief.md)" > out', 'agy'], ['claude --tools "" -p \'one\ntwo\'', 'claude'],
  ["claude -p << 'EOF'\nask codex exec about agy -p\nEOF", 'claude'], ['CX=/A/bin/codex\n( "$CX" exec -C "$PWD" - < b.md ) & ( cd run && time agy -p "x" ) & wait', 'codex agy'],
  ['/A/bin/codex -c a=b -m x exec -', 'codex'], ["zsh -lc 'claude -p hello'", 'claude'], ['echo "$(claude -p hi)"', 'claude'], ['timeout 60 npx codex exec x', 'codex'],
  ['claude --version; agy --help | head', ''], ['codex exec --help', ''], ['which codex claude', ''], ['grep -n "claude -p" x.md', ''], ['git commit -m "Run codex exec; then agy -p"', ''],
  ["python3 - <<'E'\nos.system('claude -p x')\nE", ''], ['# claude -p x\nls ~/.claude/projects', ''], ['codex mcp-server', ''], ['ps ax | grep codex', ''],
]
for (const [text, want] of lines) if (startsIn(text).join(' ') !== want) { bad++; console.error(`${text}\n  starts ${startsIn(text)}\n  not    ${want}`) }
// An agent that a script of its caller's started is known by the shell it runs in, whose command is the task's.
const council = `cd /tmp/council; until [ -s r4.txt ]; do sleep 1; done; ./ask.sh codex r4 $PWD/r4.txt; echo "it's done"`, quoted = `eval '${council.replace(/'/g, `'"'"'`)}' < /dev/null && pwd -P >| /tmp/cwd`
const inShell = readBelow('claude', [[1, 0, 'claude'], [2, 1, '/bin/zsh', '-c', quoted], [3, 2, '/bin/bash', './ask.sh', 'codex'], [4, 3, 'codex', 'exec', '-'], [5, 4, '/bin/sh', '-c', 'claude -p "a b"'], [6, 5, 'claude', '-p', 'a b']].map(([pid, up, ...argv]) => ({ pid, up, argv })))
if (!isShellOf(inShell[0].shell, council) || inShell[1].shell) { bad++; console.error('the shell an agent runs in\n  read', inShell) }
for (const [a, b, want] of [[quoted.slice(0, 60) + '…', council, true], [quoted, council.slice(0, 50) + '…', true], [quoted, council.replace('r4', 'r5'), false], ["eval 'make'", 'make', true], ["eval 'make'", 'ls', false], ["eval 'ls'", 'ls -la /tmp', false], ['', 'x', false]])
  if (isShellOf(a, b) !== want) { bad++; console.error(`isShellOf ${a} | ${b}`) }
if (bad) process.exit(1)
console.log(`${cases.length} process trees, ${lines.length} command lines`)
