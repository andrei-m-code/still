// What an export takes along of a Claude conversation, so that it goes on elsewhere: what Claude works from, which is
// what was said since the conversation was last summarized (`chat.tail`), without pictures, and without what Claude
// notes for itself in between, the account among it. An import takes it through the same sieve, as it may come from
// anybody, and writes it where Claude looks (`chat.keep`), never over one that is there.

import { rpc, windows } from './bridge'

type Rec = Record<string, unknown>
const KINDS = ['user', 'assistant', 'attachment', 'system']
const FIELDS = ['type', 'subtype', 'uuid', 'parentUuid', 'logicalParentUuid', 'timestamp', 'isMeta', 'isCompactSummary',
  'isVisibleInTranscriptOnly', 'compactMetadata', 'content', 'level', 'message', 'attachment', 'userType', 'version', 'sourceToolAssistantUUID']
/** Longer than any conversation Claude can hold at once: such a one is left out. */
const MOST = 12e6

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

/** A value without its pictures, nor who the account belongs to. */
function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain)
  if (!isRec(v)) return v
  if (v.type === 'image') return { type: 'text', text: '[A picture was here]' }
  return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('preCompactOrganization')).map(([k, x]) => [k, plain(x)]))
}

/** The records of a conversation, known fields only. */
export function sift(list: unknown): Rec[] | undefined {
  if (!Array.isArray(list)) return
  const out = list.filter((o): o is Rec => isRec(o) && KINDS.includes(String(o.type)) && !o.isSidechain && /^[\w-]{1,64}$/.test(String(o.uuid)))
    .map(o => Object.fromEntries(FIELDS.filter(k => o[k] !== undefined).map(k => [k, plain(o[k])])))
  return out.some(o => o.type === 'user' || o.type === 'assistant') ? out : undefined
}

export async function takeAlong(id: string): Promise<Rec[] | undefined> {
  const text = await rpc<string>('chat.tail', { id }).catch(() => '')
  const out = sift(text.split('\n').map(l => { try { return JSON.parse(l) } catch { return null } })) // the last may be half written
  return out && JSON.stringify(out).length <= MOST ? out : undefined
}

export function putDown(id: string, folder: string, talk: Rec[]): Promise<boolean> {
  const cwd = windows ? folder.replaceAll('/', '\\') : folder
  const text = talk.map(o => JSON.stringify({ ...o, isSidechain: false, cwd, sessionId: id }) + '\n').join('')
  return rpc('chat.keep', { id, cwd, text }).then(() => true, () => false)
}
