export const FRAME_HEAD = '[ASN_HEAD]'
export const MAIL_FORMAT = 2

const HEAD_END = '[ASN_HEAD_END]'
const BODY = '[ASN_BODY]'
const BODY_END = '[ASN_BODY_END]'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export type Frame = {
  room: boolean
  trust: string
  address: string
  pairRoom: string
  pairSeq: number
  id: string
  reply: 'yes' | 'no' | '?'
  sender: string
  body: string
}

export function readFrame(text: string): Frame | undefined {
  const lines = text.split(/\r?\n/).map(l => l.trimEnd())
  if (lines[0] !== FRAME_HEAD) return undefined
  const headEnd = lines.indexOf(HEAD_END)
  if (headEnd < 0) return undefined
  const fields = new Map<string, string>()
  for (const line of lines.slice(1, headEnd)) {
    const at = line.indexOf('：')
    if (at > 0 && !fields.has(line.slice(0, at))) fields.set(line.slice(0, at), line.slice(at + 1).trim())
  }
  const field = (name: string) => fields.get(name) ?? ''
  const bodyAt = lines.indexOf(BODY, headEnd)
  const bodyEnd = bodyAt < 0 ? -1 : lines.indexOf(BODY_END, bodyAt)
  const trust = field('信任等級')
  const wants = field('要回信')
  return {
    room: fields.has('群組'),
    trust: trust === 'owner' || trust === 'member' ? trust : '',
    address: field('回信位址'),
    pairRoom: field('房間編號'),
    pairSeq: Number(field('房間序號')) || 0,
    id: UUID.exec(field('信件編號'))?.[0]?.toLowerCase() ?? '',
    reply: wants.startsWith('是') ? 'yes' : wants.startsWith('否') ? 'no' : '?',
    sender: field('寄件人'),
    body: bodyAt < 0 ? '' : lines.slice(bodyAt + 1, bodyEnd < 0 ? undefined : bodyEnd).join('\n').trim(),
  }
}

export function carriesFrame(text: string): boolean {
  const at = text.indexOf(FRAME_HEAD)
  const frame = at < 0 ? undefined : readFrame(text.slice(at))
  return frame !== undefined && !frame.room
}
