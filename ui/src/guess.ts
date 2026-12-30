// Whether what is typed in Spotlight is searched for or asked. Decided on every key, here and by rules: asking a model
// would be slow, and would send off what somebody only searches for. The other reading is always one key away, so a
// wrong guess costs little. scripts/check-ask.mjs holds what each kind of words comes to.

export type Reading = 'search' | 'ask'

/** Words that begin a question, and words that tell somebody to do a thing. Of the second kind, those that are just as
 *  often the start of a search ("open api", "commit message") need a word more. In Still's languages, and without accents. */
const QUESTION = new Set(('what whats which who whos whose when where why how is are am was were do does did can could should would will has have any tell explain ' +
  'que cual cuales quien quienes cuando donde cuanto cuanta cuantos cuantas como esta estan hay puedes puede ' +
  'quel quelle quels quelles qui quand ou combien comment pourquoi est-ce peux-tu pouvez-vous peut-on ' +
  'что какой какая какие каков кто когда где сколько как почему зачем есть ли можно можешь можете').split(' '))
const DO = new Set(('switch change set turn make put move arrange rearrange tile split send say reply answer ask message rename mute unmute stop start restart resume archive remove delete close kill invite pause unpause share unshare disconnect kick enable disable summarize write create add bring let please use give increase decrease ' +
  'cambia cambiar pon poner mueve mover ordena organiza envia enviar manda dile di responde pide renombra silencia deten para inicia reanuda archiva quita elimina cierra invita pausa comparte desconecta activa desactiva resume escribe crea anade usa haz por ' +
  'change changer mets mettre deplace range organise envoie envoyer dis reponds demande renomme arrete lance relance reprends archive retire supprime ferme invite partage deconnecte active desactive resume ecris cree ajoute utilise fais passe ' +
  'переключи переключить поменяй измени смени поставь сделай передвинь расставь размести отправь пошли скажи ответь передай спроси попроси переименуй заглуши останови запусти перезапусти возобнови архивируй убери удали закрой пригласи приостанови поделись отключи включи выключи напиши создай добавь используй дай пожалуйста').split(' '))
const WEAK = new Set(('open show find go list new run commit push pull fetch review check ' +
  'abre abrir muestra busca ve lista nuevo ejecuta revisa ' + 'ouvre ouvrir montre affiche cherche va liste nouveau execute verifie ' +
  'открой покажи найди перейди список новый закоммить запушь проверь').split(' '))
const ZH = /^(请|帮我|把|将|给|让|切换|更改|修改|设置|打开|关闭|停止|启动|恢复|发送|告诉|对|跟|说|回复|重命名|静音|归档|移除|删除|邀请|暂停|共享|提交|推送|拉取|排列|移动|放|显示|哪|什么|谁|为什么|怎么|如何|多少|几|有没有|是否|能不能|可以)/

const plain = (s: string): string => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').replace(/[’']/g, '')

/** `named`: what is typed is a name of something, or the start of one: a session, a command, a setting. `found`: the
 *  search has a close match for it. */
export function guess(text: string, named: boolean, found: boolean): Reading {
  const t = text.trim()
  if (!t || t[0] === '>') return 'search'
  if (/^[?？¿]/.test(t)) return t.length > 1 ? 'ask' : 'search'
  const words = plain(t).replace(/[?？!！.,;:]+$/, '').split(/[\s,]+/).filter(Boolean)
  if (/\p{Script=Han}/u.test(t)) return !named && (/[?？]$|[吗呢]$/.test(t) || (ZH.test(t) ? t.length >= 4 : t.length >= 10)) ? 'ask' : 'search'
  if (words.length < 2) return 'search'
  if (/[?？]$/.test(t)) return 'ask'
  if (named) return 'search'
  if (QUESTION.has(words[0])) return words.length > 2 || /^(what|who|how|why|where|when|que|quien|como|donde|qui|comment|что|кто|как|где|сколько)/.test(words[0]) ? 'ask' : 'search'
  if (DO.has(words[0])) return 'ask'
  if (WEAK.has(words[0]) && words.length > 2) return 'ask'
  return words.length >= 5 && !found ? 'ask' : 'search'
}

// How the session in front is addressed: "to session: …", "to current: …", and so in the other languages.
const CURRENT = '(?:to\\s+(?:(?:the|this|my)\\s+)?(?:(?:current|selected|active)(?:\\s+(?:session|agent|one))?|session|agent|this(?:\\s+(?:session|agent|one))?)' +
  '|a\\s+(?:la\\s+|esta\\s+)?(?:sesi[oó]n(?:\\s+actual)?|actual)|[àa]\\s+(?:la\\s+|cette\\s+|l[’\'])?(?:session(?:\\s+(?:actuelle|en\\s+cours))?|actuelle)' +
  '|(?:в\\s+)?(?:(?:текущей|этой|текущую|эту)(?:\\s+сесси[июю])?|сесси[июю])|(?:给|对|跟|发给)?(?:当前|这个|此)?的?会话)'
const TYPED = new RegExp(`^${CURRENT}\\s*[:：]\\s*(.*)$`, 'isu'), SAID = new RegExp(`^${CURRENT}(?:[\\s:：,，.;—-]+|(?<=会话))(.*)$`, 'isu')
const NAMED = /^(?:to|a|à|в|для|给|对)\s*(?<=[\s给对])(.+?)\s*[:：]\s*(.*)$/isu

/** Whether words are addressed to a session: to the one in front (`name` is empty), or to one called by its name. Said
 *  aloud, the one in front needs no colon, which nobody says. */
export function addressed(text: string, spoken = false): { name: string; words: string } | undefined {
  const t = text.trim(), here = (spoken ? SAID : TYPED).exec(t)
  if (here) return { name: '', words: here[1] }
  const to = NAMED.exec(t)
  return to ? { name: to[1], words: to[2] } : undefined
}
