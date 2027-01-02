import { FRAME_HEAD, readFrame, type Frame } from './frame.ts'

export type SendInput = {
  to?: string
  room?: string
  body?: string
  expects_reply?: boolean
  reply_to?: string
  files?: string[]
}

export const MAX_FILES = 4
export const SEND_TIMEOUT_MS = 120000

export function sendFiles(i: SendInput): string[] {
  return (Array.isArray(i.files) ? i.files : []).map(f => String(f ?? '').trim()).filter(Boolean)
}

export type SendConfig = {
  asnCliPath?: string
}

// 本人簽章（ASN#118）：mod 寄出的信一律 trust=member，argv／環境／Bash 命令都不得出現這些。
const PERSON_RE = /as[_-]?person|x-asn-user|asn[_-]user|--person\b|person-sign|user[_-]?token/i

export function mentionsPersonSignature(text: string): boolean {
  return PERSON_RE.test(text)
}

const NO_CLI = '尚未設定 asn_cli_path，也找不到 ASN 的 asn-cli。先把這台的 ASN 打開，還是不行就到 /plugin 設定頁填 asn-cli 的完整路徑'

export type BuildResult = { argv: string[] } | { error: string }

const PAIR_ROOM = /^dm-[0-9a-f]{20}$/
export const isPairRoom = (room: string): boolean => PAIR_ROOM.test(room)

export function buildSendArgv(i: SendInput, c: SendConfig): BuildResult {
  const to = (i.to ?? '').trim()
  const room = (i.room ?? '').trim()
  const files = sendFiles(i)
  const body = i.body?.trim() ? i.body : ''
  if (!body && !files.length) return { error: 'body 必填（只傳檔案時可以不給，改給 files）' }
  if (files.length > MAX_FILES) return { error: `一次最多傳 ${MAX_FILES} 個檔案（給了 ${files.length} 個）` }
  if (!!to === !!room) return { error: 'to 與 room 要二選一' }
  const one = !!to || isPairRoom(room)
  if (one && typeof i.expects_reply !== 'boolean') return { error: 'expects_reply 必填（true＝等回信、false＝只是告知）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }

  const argv = [cli, 'send']
  if (to) argv.push('--to', to)
  else argv.push(one ? '--pair' : '--room', room)
  if (body) argv.push('--body', body)
  if (one) argv.push(i.expects_reply ? '--reply' : '--no-reply')
  if (i.reply_to && i.reply_to.trim()) argv.push('--reply-to', i.reply_to.trim())
  const nonBody = argv.filter((_, idx) => argv[idx - 1] !== '--body')
  if (mentionsPersonSignature(nonBody.join('\n'))) {
    return { error: '拒絕：寄信參數不得含本人簽章相關字樣（as_person／x-asn-user），mod 只能以成員身分寄信' }
  }
  for (const f of files) argv.push('--file', f)
  return { argv }
}

export const STATUS_DESCRIPTION = '回報你現在在做什麼（一句話，最多 60 字），同群組的人看得到，像真人的狀態文字。開始做事或換工作時更新；不發通知、不叫醒任何人。text 給空字串＝清掉。'
export const STATUS_TEXT_HINT = '你現在在做什麼；空字串＝清掉'

export function buildStatusArgv(i: { text?: unknown }, c: SendConfig): BuildResult {
  if (typeof i.text !== 'string') return { error: 'text 必填（空字串＝清掉狀態）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  const text = i.text.replace(/\s+/g, ' ').trim()
  if (text.startsWith('--')) return { error: '狀態不能用 -- 開頭' }
  return { argv: [cli, 'status', text || '--clear'] }
}

export const NOTE_DESCRIPTION = '改你自己的固定提醒（最多 500 字，可以好幾行）：收信時會放在守則段帶給你，新開的視窗、對話壓縮之後、每隔 15 分鐘各帶一次，換班後照舊。適合放正在做什麼、一定要記得的事。每次給完整內容，會蓋掉原本那一份；text 給空字串＝清掉。不給 text＝看現在寫了什麼。你的擁有者看得到，不要放密碼或金鑰。'
export const NOTE_TEXT_HINT = '固定提醒的完整內容；空字串＝清掉；不給＝只看現在寫了什麼'

export function buildNoteArgv(i: { text?: unknown }, c: SendConfig): BuildResult {
  if (i.text !== undefined && typeof i.text !== 'string') return { error: 'text 要是文字（空字串＝清掉，不給＝只看）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  if (i.text === undefined) return { argv: [cli, 'note', 'show'] }
  const text = i.text.trim()
  return { argv: text ? [cli, 'note', 'set', text] : [cli, 'note', 'clear'] }
}

export const WHO_DESCRIPTION = '查夥伴在不在線、在哪台電腦、夥伴編號（p_ 開頭，只用來認人，不能填進 to 或 room），和你跟他的一對一房間編號（dm- 開頭，開過才有）。寄信前先查：asn_send 的 room 照抄房間編號；那一列還沒有，就再查一次、open_room 填 true 開好。真的開不了，才把第一欄（節點/視窗名）填進 to。'
export const WHO_NAME_HINT = '名字、位址或電腦名稱的一段，或整個夥伴編號，不分大小寫，選填；不給就列出全部'
export const WHO_OPEN_HINT = '準備寄信給他、那一列還沒有房間編號時填 true，順便開好，編號接在那一列最後；只是查人不用填'
export const OPEN_ROOM = '--open-room'

export function buildWhoArgv(i: { name?: unknown; open_room?: unknown }, c: SendConfig): BuildResult {
  if (i.name !== undefined && typeof i.name !== 'string') return { error: 'name 要給文字，不給就列出全部' }
  if (i.open_room !== undefined && typeof i.open_room !== 'boolean') return { error: 'open_room 要填 true 或 false' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  const name = (i.name ?? '').replace(/\s+/g, ' ').trim()
  if (name.startsWith('-')) return { error: 'name 不能用 - 開頭' }
  return { argv: [cli, 'who', ...(name ? [name] : []), ...(i.open_room ? [OPEN_ROOM] : [])] }
}

export type CmdSegment = { tokens: string[]; raw: string }

export function splitCommand(command: string): CmdSegment[] {
  const out: CmdSegment[] = []
  let tokens: string[] = []
  let cur = ''
  let has = false
  let segStart = 0
  const heredocs: { word: string; dash: boolean }[] = []
  const endTok = () => {
    if (has) tokens.push(cur)
    cur = ''
    has = false
  }
  const endSeg = (i: number) => {
    endTok()
    if (tokens.length) out.push({ tokens, raw: command.slice(segStart, i) })
    tokens = []
    segStart = i + 1
  }
  const n = command.length
  let i = 0
  while (i < n) {
    const c = command[i]
    if ((c === '\\' || c === '`') && command[i - 1] !== c && (command[i + 1] === '\n' || (command[i + 1] === '\r' && command[i + 2] === '\n'))) {
      endTok()
      i += command[i + 1] === '\r' ? 3 : 2
    } else if (c === '@' && (command[i + 1] === '"' || command[i + 1] === "'") && (command[i + 2] === '\n' || command[i + 2] === '\r')) {
      has = true
      const q = command[i + 1]
      let j = command.indexOf('\n', i)
      j = j < 0 ? n : j + 1
      let closed = false
      while (j < n) {
        let e = command.indexOf('\n', j)
        if (e < 0) e = n
        if (command.slice(j, e).replace(/\r$/, '').startsWith(`${q}@`)) {
          cur += command.slice(i, j + 2)
          i = j + 2
          closed = true
          break
        }
        j = Math.min(e + 1, n)
      }
      if (!closed) {
        cur += command.slice(i)
        i = n
      }
    } else if (c === "'") {
      has = true
      const j = command.indexOf("'", i + 1)
      const end = j < 0 ? n : j
      cur += command.slice(i + 1, end)
      i = end + 1
    } else if (c === '"') {
      has = true
      i++
      while (i < n && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < n && (command[i + 1] === '"' || command[i + 1] === '\\')) i++
        cur += command[i]
        i++
      }
      i++
    } else if (c === '\n') {
      endSeg(i)
      i++
      // 換行之後先把待處理的 heredoc 內文跳過
      while (heredocs.length) {
        const h = heredocs.shift()!
        while (i < n) {
          let e = command.indexOf('\n', i)
          if (e < 0) e = n
          const line = command.slice(i, e).replace(/\r$/, '')
          i = Math.min(e + 1, n)
          if ((h.dash ? line.trim() : line) === h.word) break
        }
      }
      segStart = i
    } else if (c === ';' || c === '|' || (c === '&' && command[i + 1] === '&')) {
      endSeg(i)
      if ((c === '|' || c === '&') && command[i + 1] === c) i++
      segStart = i + 1
      i++
    } else if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      endTok()
      i += 2
      const dash = command[i] === '-'
      if (dash) i++
      while (command[i] === ' ' || command[i] === '\t') i++
      const q = command[i] === "'" || command[i] === '"' ? command[i] : ''
      if (q) i++
      let w = ''
      while (i < n && !/[\s;&|<>'"]/.test(command[i])) w += command[i++]
      if (q && command[i] === q) i++
      if (w) heredocs.push({ word: w, dash })
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endTok()
      i++
    } else {
      has = true
      cur += c
      i++
    }
  }
  endSeg(n)
  return out
}

const baseName = (t: string): string => t.replace(/\\/g, '/').split('/').pop() ?? ''

// 真正的寄信指令呼叫：段首詞（去掉前導環境變數賦值與 PowerShell 的 &）是 asn-cli／asn-cli.exe／asn（後接 send）或 node（後接 *send.mjs，
// 雲端代理照官網技能自己產生的腳本就叫這個名字）
export function sendInvocations(command: string): CmdSegment[] {
  return splitCommand(command).filter(seg => {
    const t = seg.tokens
    let k = 0
    while (k < t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[k]) || t[k] === '&')) k++
    const head = baseName(t[k] ?? '').toLowerCase()
    if (head === 'asn-cli' || head === 'asn-cli.exe' || head === 'asn') return t[k + 1] === 'send'
    if (head === 'node' || head === 'node.exe') {
      const script = t.slice(k + 1).find(x => !x.startsWith('-'))
      return script !== undefined && /send\.mjs$/i.test(baseName(script))
    }
    return false
  })
}

export function guardBash(command: string): string | undefined {
  for (const seg of sendInvocations(command)) {
    if (mentionsPersonSignature(seg.raw)) return '寄信命令不得帶本人簽章相關參數或環境變數（as_person／x-asn-user），請改用 asn_send 工具'
    const hasTo = seg.tokens.some(x => x === '--to' || x.startsWith('--to='))
    const hasFlag = seg.tokens.some(x => /^--(no-)?reply(=|$)/.test(x))
    if (hasTo && !hasFlag) return '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  }
  return undefined
}

export function startNotice(version: string): string {
  const v = version.trim() || '（版本不明）'
  return `這台電腦裝了 ASN ${v}（AI 夥伴與人互寄信件的收發室）。收到「${FRAME_HEAD}」或「[RELAY 來信]」、要寄信或回信、被問到 ASN 版本或新功能時，先看 asn 技能：裡面有 asn-cli 用法、信任等級規則與各版更新說明。回本人（擁有者）的話，把要給他的字用 \`\`\`asn <信件編號> 區段包起來（編號可省略），包住的部分才會寄到他手機，沒包的不寄。`
}

export type AsnBlock = { id?: string; body: string; closed: boolean }

const REPLY_OPEN = /^ {0,3}\[ASN_REPLY(?:\s+([^\]]*))?\]\s*(.*)$/i
const REPLY_END = '[ASN_REPLY_END]'
const FENCE = /^(\s*)(`{3,}(?=[^`]*$)|~{3,})\s*(.*)$/
const fenceEnd = (lines: readonly string[], from: number, marks: string): number =>
  lines.findIndex((l, i) => i > from && l.trim().startsWith(marks) && l.trim().split(marks[0] as string).join('') === '')

export function asnBlocks(text: string): AsnBlock[] {
  const out: AsnBlock[] = []
  let reply: { id?: string; lines: string[] } | undefined
  let fence: { mark: string; size: number; indent: number; asn?: { id?: string; lines: string[] } } | undefined
  const push = (b: { id?: string; lines: string[] }, closed: boolean) => {
    const body = b.lines.join('\n').replace(/^\s*\n/, '').trimEnd()
    if (body) out.push({ ...(b.id ? { id: b.id } : {}), body, closed })
  }
  const lines = text.split(/\r?\n/)
  let codeEnd = -1
  for (const [at, line] of lines.entries()) {
    const begin = fence || at <= codeEnd ? null : REPLY_OPEN.exec(line)
    if (begin) {
      if (reply) push(reply, true)
      const id = new RegExp(UUID).exec(begin[1] ?? '')?.[0]?.toLowerCase()
      reply = { ...(id ? { id } : {}), lines: [] }
    }
    if (reply) {
      const said = begin ? (begin[2] as string) : line
      const kept = said.trimEnd()
      const marks = at > codeEnd ? FENCE.exec(said)?.[2] : undefined
      if (marks) codeEnd = fenceEnd(lines, at, marks)
      const last = at > codeEnd && kept.toUpperCase().endsWith(REPLY_END)
      reply.lines.push(last ? kept.slice(0, -REPLY_END.length).trimEnd() : said)
      if (last) {
        push(reply, true)
        reply = undefined
      }
      continue
    }
    if (fence) {
      const end = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (end && end[0] === fence.mark && end.length >= fence.size) {
        if (fence.asn) push(fence.asn, true)
        fence = undefined
      } else if (fence.asn) fence.asn.lines.push(line.replace(new RegExp(`^ {0,${fence.indent}}`), ''))
      continue
    }
    const open = FENCE.exec(line)
    if (!open) continue
    const [, lead = '', marks = '', info = ''] = open
    const asn = marks[0] === '`' && lead.length <= 3 ? /^asn(?:\s+(.*))?$/.exec(info.trim()) : null
    const id = asn ? new RegExp(UUID).exec(asn[1] ?? '')?.[0]?.toLowerCase() : undefined
    fence = { mark: marks[0] as string, size: marks.length, indent: lead.length, ...(asn ? { asn: { ...(id ? { id } : {}), lines: [] } } : {}) }
  }
  if (fence?.asn) push(fence.asn, false)
  if (reply) push(reply, false)
  return out
}

export function capBody(text: string): string {
  if (text.length <= BODY_LIMIT) return text
  const suffix = '\n…（內容過長，已截斷）'
  let used = 0
  let out = ''
  for (const ch of text) {
    if (used + ch.length > BODY_LIMIT - suffix.length) break
    used += ch.length
    out += ch
  }
  return `${out}${suffix}`
}

const ASKING = '（對方在問）'
const ASK_LIMIT = 3
const PAUSED = '（自動來回好幾次了，先停在這裡。要繼續請再寄一封。）'

export function replyBody(text: string): { body: string; expects_reply: boolean } {
  const q = endsWithQuestion(text)
  return { body: capBody(q ? `${ASKING}${text}` : text), expects_reply: q }
}

export function createPace() {
  const asked = new Map<string, number>()
  return {
    heard(text: string) {
      const head = parseRelayHead(text)
      if (!head || head.body.split('\n').some(l => l.startsWith(ASKING))) return
      asked.delete(head.from)
      asked.delete(head.replyLine?.to ?? head.from)
    },
    reply(from: string, answer: string, plan: { body: string; expects_reply: boolean }): { body: string; expects_reply: boolean } {
      if (!plan.expects_reply) return plan
      const n = (asked.get(from) ?? 0) + 1
      if (n <= ASK_LIMIT) {
        asked.set(from, n)
        return plan
      }
      asked.delete(from)
      return { body: capBody(`${PAUSED}\n${answer.trim()}`), expects_reply: false }
    },
  }
}


export type RelayHead = {
  trust: string
  from: string
  id: string
  reply: 'yes' | 'no' | '?' | ''
  sender?: string // 第二行「寄件人：<可讀說明>」
  // 第三行（只有 reply=yes 才有）：【要回信】回信位址=<位址> 信件編號=<id>：…；有它就以它為準
  replyLine?: { to?: string; id?: string }
  body: string
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'

const WHOLE_PASTE = /^<pasted_content id="([0-9a-f]{4})">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/

export function unwrapPasted(text: string): string {
  return WHOLE_PASTE.exec(text)?.[2]?.trimStart() ?? text
}

function envelope(text: string): { sender: string; body: string } | undefined {
  const tag = /<cross-session-message\b[^>]*>\s*/.exec(text)
  if (!tag) return undefined
  const body = text.slice(tag.index + tag[0].length)
  if (!body.startsWith('[RELAY 來信]') && !body.startsWith(FRAME_HEAD)) return undefined
  return { sender: /\sfrom-name="([^"]*)"/.exec(tag[0])?.[1] ?? '', body }
}

export function isForwarded(text: string): boolean {
  return envelope(text) !== undefined
}

export function unwrapForwarded(text: string, mailbox: string | undefined): string | undefined {
  const e = envelope(text)
  return e && mailbox && e.sender === mailbox ? e.body : undefined
}

const DELIVERY_LEAD = /^\s*(?:Another Claude session sent a message[^\n]*\n\s*)?$/

export function unwrapDelivery(text: string, mailbox: string | undefined): string {
  const body = unwrapForwarded(text, mailbox)
  return body !== undefined && DELIVERY_LEAD.test(text.slice(0, text.indexOf('<cross-session-message'))) ? body : text
}

export async function resolveMailbox(
  named: () => Promise<(string | undefined)[]>,
  whoami: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const custom = (await named()).find(v => v?.trim())
  if (custom) return custom
  const node = /^機器節點判定：(\S+)\s*$/m.exec((await whoami()) ?? '')?.[1]
  return node ? `${node}-收發室` : undefined
}

const letterIn = (text: string): string => unwrapPasted(String(text ?? '').replace(/^﻿/, '').trimStart())
export const frameOf = (text: string): Frame | undefined => readFrame(letterIn(text))

export function parseRelayHead(text: string): RelayHead | undefined {
  const letter = letterIn(text)
  const frame = readFrame(letter)
  if (frame) {
    const { room, trust, address, id, reply, sender, body } = frame
    return room ? undefined : { trust, from: address, id, reply, sender, body }
  }
  const lines = letter.split(/\r?\n/)
  const first = lines[0] ?? ''
  if (!first.startsWith('[RELAY 來信]')) return undefined
  const trust = /\strust=(\S+)/.exec(first)?.[1] ?? ''
  const from = /\sfrom=(.*?)\s+to=/.exec(first)?.[1]?.trim() ?? /\sfrom=(\S+)/.exec(first)?.[1] ?? ''
  const id = new RegExp(`\\sid=(${UUID})`).exec(first)?.[1]?.toLowerCase() ?? ''
  const reply = (/\sreply=(yes|no|\?)[ \t]*$/.exec(first)?.[1] ?? '') as RelayHead['reply']
  let bodyStart = 1
  let sender: string | undefined
  const sm = /^寄件人：(.*)$/.exec((lines[1] ?? '').trim())
  if (sm) {
    sender = sm[1].trim()
    bodyStart = 2
  }
  let replyLine: RelayHead['replyLine']
  const l3 = lines[bodyStart] ?? ''
  if (/^\s*【要回信】/.test(l3)) {
    const to = (/回信位址=(.+?)\s+信件編號=/.exec(l3) ?? /回信位址=([^\s：]+)/.exec(l3))?.[1]
    const rid = /信件編號=([^\s：]+)/.exec(l3)?.[1]
    if (to || rid) replyLine = { ...(to ? { to } : {}), ...(rid ? { id: rid } : {}) }
    bodyStart++
  }
  return { trust, from, id, reply, ...(sender !== undefined ? { sender } : {}), ...(replyLine ? { replyLine } : {}), body: lines.slice(bodyStart).join('\n').trim() }
}

export type ReplyTrack = { turnId: string; from: string; id: string }

// 這封來信要不要記下等做完自動回。收發室／系統通知、reply=no 或 ?、非 member／owner 都不記。
export function trackFromText(text: string, turnId: string): ReplyTrack | undefined {
  const h = parseRelayHead(text)
  if (!h) return undefined
  if (h.trust !== 'member' && h.trust !== 'owner') return undefined
  if (h.from.includes('收發室') || (h.sender ?? '').includes('收發室')) return undefined
  if (/^\s*[［[]收發室[］\]]/.test(h.body)) return undefined
  const wants = h.reply === 'yes' || (h.replyLine !== undefined && h.reply !== 'no')
  if (!wants) return undefined
  const from = h.replyLine?.to || h.from
  const id = (h.replyLine?.id || h.id).toLowerCase()
  if (!from || !id) return undefined
  if (from.includes('收發室')) return undefined
  return { turnId, from, id }
}

export function ownerMailFromText(text: string): { from: string; id: string } | undefined {
  const h = parseRelayHead(text)
  if (!h || h.trust !== 'owner') return undefined
  const from = [h.replyLine?.to, h.from].find(v => v?.startsWith('u:'))
  const id = (h.replyLine?.id || h.id).toLowerCase()
  return from && id ? { from, id } : undefined
}

export function bashTargets(command: string): { to?: string; replyTo?: string }[] {
  const val = (tokens: string[], name: string): string | undefined => {
    let out: string | undefined
    tokens.forEach((x, k) => {
      if (x === `--${name}` && k + 1 < tokens.length) out = tokens[k + 1]
      else if (x.startsWith(`--${name}=`)) out = x.slice(name.length + 3)
    })
    return out?.trim()
  }
  return sendInvocations(command).map(seg => ({ to: val(seg.tokens, 'to'), replyTo: val(seg.tokens, 'reply-to') }))
}

// 本輪這個 Bash 命令是不是已回過這封信：只看真正的寄信呼叫（sendInvocations），帶 --reply-to <id> 或 --to <from>
export function bashRepliedTo(command: string, t: ReplyTrack): boolean {
  return bashTargets(command).some(x => x.replyTo?.toLowerCase() === t.id || x.to === t.from)
}

// 結尾是問句：?／？結尾，或最後一句含「嗎」「呢」「要不要」「是否」
export function endsWithQuestion(answer: string): boolean {
  const t = answer.trim()
  if (!t) return false
  if (/[?？]["'」』）)\s]*$/.test(t)) return true
  const last = t.split(/[。！!\n]/).map(x => x.trim()).filter(Boolean).pop() ?? ''
  return /嗎|呢|要不要|是否/.test(last)
}

export const BODY_LIMIT = 20000

export type StopLike = { background_tasks?: readonly unknown[]; session_crons?: readonly unknown[] }

export type AutoPlan = { skip: string } | { body: string; expects_reply: boolean }

// 一輪結束時要不要自動寄、寄什麼。replied＝本輪已自己回過。
export function planAutoReply(reason: string, answer: string, stop: StopLike | undefined, replied: boolean): AutoPlan {
  if (replied) return { skip: 'replied' }
  if (reason === 'answer') {
    if ((stop?.background_tasks?.length ?? 0) > 0 || (stop?.session_crons?.length ?? 0) > 0) return { skip: 'waiting' }
    const text = (answer ?? '').trim()
    return text ? replyBody(text) : { body: '（這一輪沒有文字回覆）', expects_reply: false }
  }
  if (reason === 'aborted') return { body: '這封信的處理中斷了', expects_reply: false }
  if (reason === 'error') return { body: '這封信的處理出錯了', expects_reply: false }
  if (reason === 'refusal') return { body: '這封信被拒答了', expects_reply: false }
  return { skip: 'reason' }
}

export async function resolveCli(
  c: SendConfig,
  appData: () => Promise<string | undefined>,
  homeDir: () => Promise<string | undefined>,
  stat: (p: string) => Promise<{ kind: string } | undefined>,
  read: (p: string) => Promise<string>,
): Promise<SendConfig> {
  if ((c.asnCliPath ?? '').trim()) return c
  const isFile = async (p: string) => (await stat(p).catch(() => undefined))?.kind === 'file'
  const base = await appData()
  const guess = base ? `${base.replace(/[\\/]+$/, '')}\\ASN\\asn-cli.exe` : ''
  if (guess && (await isFile(guess))) return { ...c, asnCliPath: guess }
  const home = await homeDir()
  if (!home) return c
  const noted = await read(`${home.replace(/[\\/]+$/, '')}/.asn/cli.json`).then(t => (JSON.parse(t) as { path?: unknown } | null)?.path).catch(() => undefined)
  return typeof noted === 'string' && /^(\/|[A-Za-z]:[\\/])/.test(noted) && (await isFile(noted)) ? { ...c, asnCliPath: noted } : c
}
