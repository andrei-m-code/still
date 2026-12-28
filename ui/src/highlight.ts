// A small, fast highlighter: comments, strings, numbers, keywords and types. Returns escaped HTML lines.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const KW_C = new Set(('abstract as async await break case catch class const continue debugger declare default defer delete do else enum export extends ' +
  'false final finally fn for from func function go goto if impl implements import in instanceof interface internal let loop match mod module move mut namespace ' +
  'new nil null of override package private protected pub public readonly return select self Self static struct super switch this throw throws trait true try type ' +
  'typeof undefined union unsafe use val var void where while with yield guard extension protocol init deinit inout lazy weak some any is fileprivate open ' +
  'int char float double long short unsigned signed bool string boolean number bigint symbol never unknown object auto register volatile sizeof typedef ' +
  'template typename virtual friend operator using defer chan map range fallthrough elif except lambda def').split(' '))
const KW_HASH = new Set(('and as assert async await break case class continue def del do done elif else end esac except export false fi finally for from function ' +
  'global if import in is lambda local nil None nonlocal not or pass raise return then true True False until while with yield begin rescue ensure module ' +
  'require self unless when echo set unset readonly shift trap source alias null').split(' '))
const KW_SQL = new Set(('select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign ' +
  'references join left right inner outer full on group by order having limit offset as distinct union all null is in exists between like case when then else end ' +
  'begin commit rollback transaction with returning default unique constraint').split(' '))

type Fam = { re: RegExp; kw: Set<string>; ci?: boolean }
// `m` is for the directives, which start a line. With it `$` would end a comment at the end of its first line: one
// that is never closed runs to the end of the text, `(?![\s\S])`.
const C: Fam = { re: /(^[ \t]*#[ \t]*(?:include|import|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|error|warning)\b[^\n]*)|(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S])))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?)|(\b(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b)|([A-Za-z_$][\w$]*)/gm, kw: KW_C }
const HASH: Fam = { re: /((?!))|(#[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_][\w-]*)/g, kw: KW_HASH }
const SQL: Fam = { re: /((?!))|(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:''|[^'])*'?|"[^"\n]*"?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w]*)/g, kw: KW_SQL, ci: true }
const MARKUP: Fam = { re: /((?!))|(<!--[\s\S]*?(?:-->|$))|("[^"\n]*"|'[^'\n]*')|(\b\d+\b)|(<\/?[A-Za-z][\w:-]*)/g, kw: new Set() }

const byExt: Record<string, Fam> = {}
for (const e of 'js mjs cjs jsx ts tsx mts cts java c h cc cpp hpp cs go rs swift kt kts scala dart php css scss less json jsonc json5 zig m mm proto gradle groovy'.split(' ')) byExt[e] = C
for (const e of 'py rb sh bash zsh fish yaml yml toml conf ini cfg mk r pl ps1 env gitignore dockerignore editorconfig'.split(' ')) byExt[e] = HASH
for (const e of 'sql psql'.split(' ')) byExt[e] = SQL
for (const e of 'html htm xml svg vue svelte plist xib storyboard'.split(' ')) byExt[e] = MARKUP

function family(path: string): Fam | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (/^(Makefile|Dockerfile|Gemfile|Rakefile|Procfile|\.env.*|\.zshrc|\.bashrc|\.profile)$/.test(name)) return HASH
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? byExt[name.slice(dot + 1).toLowerCase()] : undefined
}

/** Highlights `text` into one HTML string per line. Large files fall back to plain escaped text. */
export function highlight(text: string, path: string): string[] {
  const fam = text.length < 1_500_000 ? family(path) : undefined
  if (!fam) return text.split('\n').map(esc)
  const lines: string[] = []
  let cur = ''
  const push = (cls: string, s: string) => {
    const parts = s.split('\n')
    parts.forEach((p, i) => {
      if (i > 0) { lines.push(cur); cur = '' }
      if (p) cur += cls ? `<span class="${cls}">${esc(p)}</span>` : esc(p)
    })
  }
  fam.re.lastIndex = 0
  let last = 0
  let m: RegExpExecArray | null
  while ((m = fam.re.exec(text))) {
    if (m.index > last) push('', text.slice(last, m.index))
    const [tok, pre, com, str, num, word] = m
    if (pre) push('tk-p', pre)
    else if (com) push('tk-c', com)
    else if (str) push('tk-s', str)
    else if (num) push('tk-n', num)
    else if (word) {
      if (fam === MARKUP) push('tk-k', word)
      else if (fam.kw.has(fam.ci ? word.toLowerCase() : word)) push('tk-k', word)
      else if (/^[A-Z][a-z0-9]+[A-Za-z0-9]*$/.test(word) && fam !== SQL) push('tk-t', word)
      else push('', word)
    } else push('', tok)
    last = fam.re.lastIndex
    if (tok.length === 0) fam.re.lastIndex++
  }
  if (last < text.length) push('', text.slice(last))
  lines.push(cur)
  return lines
}

export { esc }
