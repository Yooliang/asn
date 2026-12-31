import { partnerLine, statusOfRow } from '../partner/partner-line.mjs'
import { isAsnWindow, isProcessEntry, isProcessName, isRelayRoom } from '../roster/roster.mjs'
import { makeGroupActApi } from '../core/tauri.mjs'
import { STATUS_NOTE, STATUS_RANK, onTaskAwayText } from '../partner/partner-status.mjs'
import { visibleName } from '../partner/partner-name.mjs'
import { friendId, isPartnerId } from '../partner-id.mjs'
import { BAD_REQUEST_TEXT, OFFLINE_TEXT, hasCjk, isOffline, isSignedOut, msgOf } from '../notice/plain-errors.mjs'
import { byName } from '../core/value.mjs'
import { t } from '../i18n/t.mjs'
import { CARD_LIMIT_TEXT } from './card-limit.mjs'

export const SEED_DEFAULT = 40
export const SEED_MAX = 50
export const GROUP_NAME_MAX = 60
export const INVITE_NOTE = '一次性、24 小時內有效。'
export const PRIVACY_NOTE = '群組內的人與他們的 AI 都看得到你在群組說的話。'
export const CARD_EMPTY_TEXT = '執行卡用完了，請找這位 AI 的主人補卡。'
export const MEMBER_REMOVE_TEXT = Object.freeze({
  button: '移出',
  confirm: name => `${name}和帶進來的 AI 會一起離開群組，群組裡會留一句「已移出群組」。之後要回來得重新邀請。`,
  cancel: '先不要',
  web: '請在手機或電腦上操作',
  done: name => `已把${name}移出群組。`,
})
export const MEMBER_NOTE_TEXT = Object.freeze({
  get button() { return t('groups.member_note_button') },
  get save() { return t('groups.member_note_save') },
  get cancel() { return t('login.other_no') },
  web: MEMBER_REMOVE_TEXT.web,
  done: name => t('groups.member_note_done', { name }),
})
const quoted = name => (name ? `「${name}」` : '')
export const GROUP_MADE_TEXT = Object.freeze({
  create: (title, typed = title) => (title && title !== typed ? `群組已經用「${title}」建好了，沒有改成「${typed}」。要改名，打開後再改。` : `群組${quoted(title)}已經建好了，不用再建一次。`),
  join: name => (name ? `已經加入群組「${name}」了。` : '已經加入群組了。'),
  wait: '名單上還沒讀到它，讀到就會自動打開。',
  ready: '現在名單上有了。',
  others: which => (which === 'none' ? t('group.made_no_picks') : t('group.made_other_picks')),
  open: '打開',
  close: '關閉',
  already: name => `剛才的群組${quoted(name)}已經建好了，名單上讀到就會出現，不用再建一次。`,
})
export const AI_NOTE_MAX = 50
export const AI_NOTE_LABEL = '身分備註'
export const AI_NOTE_PLACEHOLDER = '例如：這位是案主'
export const AI_NOTE_HINT = '只給你自己的 AI 讀，讓它知道對方是誰。不保密，別寫密碼或私事。'
export const AI_NOTE_TOO_LONG = `身分備註最多 ${AI_NOTE_MAX} 個字，請刪短一點。`
export const INVITE_CARDS_LABEL = '給對方的卡片'
export const ASK_CARDS_LABEL = '詢問卡'
export const EXEC_CARDS_LABEL = '執行卡'
export const INVITE_CARDS_HINT = '預設在「設定 > 協作」改。填 0 就是不能用；對方已經有張數的話會往上加。'
export const INVITE_CARDS_BLANK = '照你的預設'
export const INVITE_CARDS_UNREAD = '目前讀不到你的預設張數；空著送出，就照你在「設定 > 協作」設的張數。'
export const INVITE_SPENT = '這個邀請已經有人用了，撤銷不了。要請剛加入的人離開，到「成員與設定」移出。'
export const INVITE_CARDS_REFUSED = CARD_LIMIT_TEXT.inviteBad
export const cardsRefused = e => /\bbad_request\b|張數不對|張數要是/.test(msgOf(e))
export const INVITE_CONSENT_TEXT = '我同意 AI 回答別人時用到我的訂閱額度，也知道這可能違反 AI 廠商的條款。'
export const INVITE_CONSENT_NEEDED = '打開同意，才能產生邀請連結。'
export const INVITE_LINE_TEXT = Object.freeze({
  help: what => t('groups.invite_help', { what }),
  get quota() { return t('groups.invite_quota') },
  get set() { return t('groups.invite_quota_set') },
  seed: n => t('groups.invite_seed', { n }),
  get view() { return t('groups.invite_seed_view') },
})
export const INVITE_TWO_LINKS = '對方用哪一種，就傳哪一條。兩條是同一份邀請，只能有一個人用。'
export const INVITE_FOR_ASN = '對方用 ASN'
export const INVITE_FOR_LINE = '對方用 LINE'
export const INVITE_LINE_UNAVAILABLE = '還不能邀請 LINE 用戶'
export const INVITE_USED_UP = '用掉就失效。'
export const INVITE_COPY = '複製'
export const INVITE_COPIED = '已複製'
export const INVITE_DONE = '完成'
export const inviteCopyFailed = what => `複製失敗，請長按${what}自己複製。`
export const LIFF_INVITE_ORIGIN = 'https://liff.line.me/'
export const LIFF_INVITE_PATH = '/i/'
export const LIFF_ROOM_PATH = '/c/'
export const LIFF_ID_RE = /^[0-9]{6,12}-[A-Za-z0-9]{6,12}$/
export const INVITE_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/
export const INVITE_HOSTS = ['myasn.app', 'www.myasn.app', 'asnmessenger.web.app']
export const INVITE_PREFIXES = ['asn://invite/', ...INVITE_HOSTS.map(h => `https://${h}/i/`)]
export const INVITE_INPUT_HINT = `貼上 ${INVITE_PREFIXES[1]}… 或 ${INVITE_PREFIXES[0]}…`

const escapeRe = t => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const INVITE_LINK_RE = new RegExp(`^(?:${INVITE_PREFIXES.map(escapeRe).join('|')})(${INVITE_CODE_RE.source.slice(1, -1)})(?:[/?#][\\s\\S]*)?$`, 'i')
const trimInvite = text => String(text ?? '').replace(/^[\s\u0085]+|[\s\u0085]+$/g, '')
export function parseInviteInput(text) {
  const t = trimInvite(text)
  if (INVITE_CODE_RE.test(t)) return t
  const m = INVITE_LINK_RE.exec(t)
  return m ? m[1] : ''
}
const LIFF_LINK = `${escapeRe(LIFF_INVITE_ORIGIN)}${LIFF_ID_RE.source.slice(1, -1)}${escapeRe(LIFF_INVITE_PATH)}`
const PASTED_LINK_RE = new RegExp(`(?:^|[^A-Za-z0-9/=])(?:${INVITE_PREFIXES.map(escapeRe).join('|')}|${LIFF_LINK})(${INVITE_CODE_RE.source.slice(1, -1)})(?=$|[\\s/?#.,!)>\\]"']|[^\\x00-\\x7f])`, 'gi')
export function pastedInvite(text) {
  const one = parseInviteInput(text)
  if (one) return one
  const codes = new Set([...String(text ?? '').matchAll(PASTED_LINK_RE)].map(m => m[1]))
  return codes.size === 1 ? [...codes][0] : ''
}
export const pastedLine = text => (/[\r\n]/.test(String(text ?? '')) ? trimInvite(text).replace(/\s*[\r\n]+\s*/g, ' ') : '')

const ERR = {
  unauthorized: '請先登入，才能使用群組。',
  forbidden: '這個動作只有使用者本人能做。',
  not_member: '你不在這個群組裡。',
  view_only: '你在這個群組只能觀看，不能發言。',
  not_found: '找不到（可能已被移除）。',
  bad_request: BAD_REQUEST_TEXT,
  bad_member: '這位夥伴不在你的名單裡，帶不進來。',
  bad_kind: '不認得的危險操作類別。',
  id_taken: '群組代號重複，請再試一次。',
  room_limit: '你的群組到上限了（自己建立的 20 個，全部 50 個）。先退出用不到的群組，再試一次。',
  inviter_room_limit: '邀請你的人建立的群組已經滿了，暫時加不進去。請對方退出用不到的群組，你再打開同一條邀請。',
  invite_too_many: '一小時最多發 10 條邀請，過一陣子再發。',
  member_limit: '群組人數已達上限。',
  rate_limited: '操作太頻繁，稍後再試。',
  cards_over_max: CARD_LIMIT_TEXT.over,
  invalid_invite: '邀請碼不正確。',
  invite_used: '這個邀請已經被使用過了。',
  invite_expired: '這個邀請已過期（只有 24 小時），請邀請人再產生一個。',
  invite_revoked: '這個邀請已被撤銷。',
  room_closed: t('err.room_closed'),
  own_invite: '不能接受自己發出的邀請。',
  already_member: '你已經在這個群組裡了。',
  no_account: '請先登入 ASN 並建立帳號。',
  host_must_transfer: '你是主持人，群組裡還有其他真人，要先把他們移出群組，才能退出。',
  not_host_remove: '只有主持人可以把人移出群組。',
  get not_inviter() { return t('groups.member_note_not_inviter') },
  already_decided: '這個請求已經處理過了。',
  expired: '這個請求已過期。',
  card_empty: CARD_EMPTY_TEXT,
  ai_left: '這位 AI 已經離開群組了。',
  no_host: '這個群組找不到主持人。',
  not_host: '只有建立群組的人可以改名。',
  internal: '伺服器發生錯誤，晚點再試。',
}
const HTTP_STATUS = { 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 410: 'invite_expired', 429: 'rate_limited' }
const BAD_MEMBER_AT = / HTTP \d{3} bad_member:([\s\S]+)$/
function badMemberText(key, choices) {
  const hit = choices.find(c => c?.key === key)
  const name = oneLine(shownLabel(hit?.label, hit?.label ?? key.slice(key.indexOf(SEP) + 1)), GROUP_NAME_MAX)
  if (!name) return ERR.bad_member
  const twin = hit?.device && choices.some(c => c?.key !== key && c?.label === hit.label)
  return `「${name}」${twin ? `（${oneLine(hit.device, GROUP_NAME_MAX)}）` : ''}不在你的名單裡，帶不進來。`
}
export const GROUP_FAIL_TEXT = '群組操作失敗，晚點再試。'
export function groupErrorText(raw, choices = []) {
  const s = msgOf(raw)
  const bad = BAD_MEMBER_AT.exec(s)
  if (bad) return badMemberText(bad[1], choices)
  for (const code of Object.keys(ERR)) if (new RegExp(`\\b${code}\\b`).test(s)) return ERR[code]
  if (isSignedOut(raw)) return ERR.unauthorized
  if (isOffline(s)) return `${OFFLINE_TEXT}。`
  const h = /HTTP (\d{3})/.exec(s)
  if (h && HTTP_STATUS[h[1]]) return ERR[HTTP_STATUS[h[1]]]
  if (hasCjk(s) && !/HTTP|_/.test(s) && s.length <= 60) return s
  return GROUP_FAIL_TEXT
}

const SEP = '~'
export const windowKeyOf = f => (f && typeof f.node === 'string' && f.node && typeof f.agent === 'string' && f.agent && !f.node.includes(SEP) && !f.agent.includes(SEP) ? `${f.node}${SEP}${f.agent}` : '')
const onlyShown = f => isProcessEntry(f) || isProcessName(f?.agent)
export function aiChoices(friends) {
  const out = []
  for (const f of Array.isArray(friends) ? friends : []) {
    if (!f || f.room || f.pending || f.archived === true || String(f.id ?? '').startsWith('pending:') || isAsnWindow(f) || onlyShown(f) || isRelayRoom(f.agent)) continue
    const key = windowKeyOf(f)
    if (!key) continue
    out.push({ key, label: String(f.nick || f.agent), device: String(f.device ?? ''), status: f.status || 'offline', onTask: f.onTask === true })
  }
  return out.sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || byName(a.label, b.label))
}
export function aiRowInfo(c) {
  const offline = c?.status === 'offline'
  return { device: String(c?.device ?? ''), offline, offlineText: onTaskAwayText(c) || (offline ? STATUS_NOTE.offline : '') }
}
export const INVITE_MENU_LABEL = '邀請成員'
export const INVITE_MENU_NOTE = 'ASN 使用者或 LINE 用戶都從這裡邀'
export const INVITE_GUEST_WHY = '只有群組的主持人可以邀請成員。'
export const canInviteFrom = f => Boolean(f && !f.room && windowKeyOf(f) && !isAsnWindow(f) && !onlyShown(f) && !String(f.id ?? '').startsWith('pending:'))

export function createError(name, picks) {
  const n = visibleName(name)
  if (!n) return '請先幫群組取個名字。'
  if ([...n].length > GROUP_NAME_MAX) return `名字太長，最多 ${GROUP_NAME_MAX} 字。`
  if ((picks ?? []).length > 20) return '一次最多帶 20 位夥伴。'
  return ''
}
export const newGroupId = () => `g${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
export const isIdTaken = e => /\bid_taken\b/.test(msgOf(e))
export const isNotMember = e => /\bnot_member\b/.test(msgOf(e))
export const buildCreate = (name, picks, id) => ({ name: visibleName(name), ai: [...new Set(picks ?? [])], ...(id ? { id } : {}) })

export const clampSeed = v => {
  const n = Math.trunc(Number(v))
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), SEED_MAX) : SEED_DEFAULT
}
const oneLine = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return [...t].length > n ? `${[...t].slice(0, n).join('')}…` : t
}
// 一對一升級時，對方會看到的開頭紀錄預覽：取本機這段對話最後 n 則（系統提示不算）。回 [{ who, text, t }]
export function seedPreview(log, friendName, n) {
  const count = clampSeed(n)
  const rows = (Array.isArray(log) ? log : []).filter(m => m && m.k !== 'sys' && String(m.text ?? '').trim())
  return rows.slice(Math.max(0, rows.length - count)).map(m => ({ who: m.k === 'me' ? '我' : String(m.who || friendName || '夥伴'), text: oneLine(m.text, 120), t: Number(m.t) || 0 }))
}
// 邀請對話框的說明（預覽前的確認）：群組＝只看得到加入之後的新訊息；一對一不另寫說明，由「讓對方看到最近 N 則」那一列表達
export function inviteLead(target) {
  return target?.type === 'room' ? '對方只看得到加入後的訊息。' : ''
}
const NOTE_STRIP = /[\p{Cc}\p{Zl}\p{Zp}]/gu
export const cleanInviteNote = v => String(v ?? '').replace(NOTE_STRIP, '').trim()
export const inviteNoteLength = v => [...cleanInviteNote(v)].length
export const inviteNoteTooLong = v => inviteNoteLength(v) > AI_NOTE_MAX
function readCardCount(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? { n: v } : { bad: true }
  const raw = String(v ?? '').trim()
  if (!raw) return { n: null }
  return /^[0-9]+$/.test(raw) ? { n: Number(raw) } : { bad: true }
}
export function inviteCardsProblem(ask, exec) {
  for (const [v, label] of [[ask, ASK_CARDS_LABEL], [exec, EXEC_CARDS_LABEL]]) if (readCardCount(v).bad) return `${label}張數要填 0 以上的整數，或空著照你的預設。`
  return ''
}
export const sentCards = body => ({ ask: body?.ask_cards ?? null, exec: body?.exec_cards ?? null })
const cardPart = (label, n) => `${label.slice(0, 2)} ${Number.isInteger(n) ? `${n} 張` : INVITE_CARDS_BLANK}`
export const inviteCardsText = c => `卡片：${inviteCardsSum(c?.ask, c?.exec)}`
export const inviteCardsSum = (ask, exec) => `${cardPart(ASK_CARDS_LABEL, readCardCount(ask).n)}、${cardPart(EXEC_CARDS_LABEL, readCardCount(exec).n)}`
export function cardDefaultsOf(r) {
  const d = r?.defaults
  const ok = v => Number.isInteger(v) && v >= 0
  return d && ok(d.ask) && ok(d.exec) ? { ask: d.ask, exec: d.exec } : null
}
export function inviteBody(target, seed, note = '', cards = null, consent = false) {
  const n = cleanInviteNote(note)
  const extra = n ? { ai_note: n } : {}
  if (consent === true) extra.consent = true
  for (const [k, v] of [['ask_cards', cards?.ask], ['exec_cards', cards?.exec]]) {
    const c = readCardCount(v)
    if (Number.isInteger(c.n)) extra[k] = c.n
  }
  if (target?.type === 'room') return { kind: 'room', room: target.roomId, ...extra }
  const f = target?.friend
  return { kind: 'conversation', node: f?.node, agent: f?.agent, seed: clampSeed(seed), ...extra }
}
export function lineInviteLink(given, code) {
  const t = trimInvite(given)
  if (!code || !t.startsWith(LIFF_INVITE_ORIGIN)) return ''
  const rest = t.slice(LIFF_INVITE_ORIGIN.length)
  const cut = rest.indexOf(LIFF_INVITE_PATH)
  if (cut < 0) return ''
  return LIFF_ID_RE.test(rest.slice(0, cut)) && rest.slice(cut + LIFF_INVITE_PATH.length) === code ? t : ''
}
export const inviteLinkLead = link => (link?.lineLink ? INVITE_TWO_LINKS : `把這個${link?.shareWhat ?? '連結'}傳給要邀請的人：`)
export function inviteView(res) {
  const code = String(res?.code ?? '')
  const given = trimInvite(res?.link)
  const link = code && /^https:\/\//i.test(given) && parseInviteInput(given) === code ? given : ''
  return { id: String(res?.id ?? ''), code, link, lineLink: lineInviteLink(res?.line_link, code), share: link || code, shareWhat: link ? '連結' : '邀請碼', note: INVITE_NOTE, expiresAt: Date.parse(res?.expires_at) || 0 }
}
export function previewView(p) {
  const room = p?.kind === 'room', inviter = visibleName(p?.inviter_name) || '對方', title = visibleName(p?.room_name) || '群組'
  return {
    kind: room ? 'room' : 'conversation',
    title: room ? title : '新群組',
    inviter,
    lead: room
      ? `${inviter} 邀請你加入群組「${title}」。加入後只看得到之後的新訊息。`
      : `${inviter} 邀請你加入一個新群組。${Number.isInteger(p?.seed_count) && p.seed_count > 0 ? `你會看到他與 AI 夥伴最近 ${p.seed_count} 則對話當作開頭。` : '你會從空白的新群組開始。'}`,
    seed: Number.isInteger(p?.seed_count) ? p.seed_count : 0,
    expiresAt: Date.parse(p?.expires_at) || 0,
  }
}

const baseLabel = m => [m?.from_display_label, m?.display_label, m?.from_label, m?.label, m?.from_name, m?.name].map(visibleName).find(Boolean) ?? ''
export function speakerLabels(messages, members) {
  const seen = new Map()
  const out = new Map()
  const add = (key, label) => {
    if (typeof key !== 'string' || !key || out.has(key) || !label) return
    const base = label
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    out.set(key, n === 1 ? base : `${base}（${n}）`)
  }
  for (const m of Array.isArray(members) ? members : []) add(m?.key, baseLabel(m))
  for (const m of Array.isArray(messages) ? messages : []) if (m?.from_kind !== 'system' && m?.relation !== 'system') add(m?.from, baseLabel(m))
  return out
}
export function memberNames(members) {
  const labels = speakerLabels([], members)
  return Object.fromEntries((Array.isArray(members) ? members : []).filter(m => labels.has(m?.key)).map(m => [m.key, shownLabel(m.display_label, labels.get(m.key))]))
}
export function speakerAvatarSeed(from) {
  if (typeof from !== 'string' || !from) return ''
  if (from.startsWith('~') || from.startsWith('x:')) return from
  const i = from.indexOf('~')
  return i > 0 ? `${from.slice(0, i)}/${from.slice(i + 1)}` : from
}
// 群組成員 → 一對一夥伴（#1515、#2479）：群組成員的鍵是後台的「節點~視窗名」，夥伴名單的對話鍵是「節點/夥伴代號」（friendId），
// 兩邊的鍵不一樣，所以用後台成員資料裡的夥伴代號（partner_id）接：節點取自成員鍵，代號取自成員資料。
// 不退回拿視窗名去名單裡撞（名字不當鍵）：成員沒有夥伴代號（後台還沒回報、舊資料、別人名下的 AI、真人）、代號格式不對、
// 名單裡沒有這位，一律是 null（畫面改說 MEMBER_NOT_FRIEND）。
// friends：夥伴名單，可以是 Map／Set（看 has）或陣列（元素是夥伴物件或 id 字串）
export const MEMBER_NOT_FRIEND = '對方不在你的夥伴名單裡，沒辦法直接開對話。'
const windowNodeOf = key => { const i = key.indexOf(SEP); return i > 0 && i < key.length - 1 ? key.slice(0, i) : '' }   // 「節點~視窗名」的節點；真人（~…）、x: 代號、只有節點的舊成員回空字串
// 成員清單 → { 成員鍵: 夥伴代號 }：只收視窗成員、而且後台給的代號格式對的（群組偽夥伴帶著它，點成員時查）
export function memberPartners(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) if (typeof m?.key === 'string' && windowNodeOf(m.key) && isPartnerId(m.partner_id)) out[m.key] = m.partner_id
  return out
}
export function memberFace(key, partnerId) {
  const node = typeof key === 'string' ? windowNodeOf(key) : ''
  const id = friendId(node, partnerId)
  return id ? { id, node, partnerId, onRoster: true } : null
}
export function memberFriendId(key, partnerId, friends) {
  const id = typeof key === 'string' ? friendId(windowNodeOf(key), partnerId) : ''
  if (!id) return null
  const has = typeof friends?.has === 'function' ? x => friends.has(x)
    : Array.isArray(friends) ? x => friends.some(f => (typeof f === 'string' ? f : f?.id) === x)
      : () => false
  return has(id) ? id : null
}
export const KIND_BADGE ={ human: '真人', ai: 'AI' }
export const kindOf = m => (m?.from_kind === 'ai' || m?.from_kind === 'human' ? m.from_kind : '')
export const isAiMember = m => m.member_kind === 'ai' || (m.member_kind !== 'human' && (m.kind === 'window' || m.kind === 'ai'))
export const safeLabel = s => visibleName(String(s ?? '').replace(/\bx:[0-9a-f-]{8,}\b/gi, '').replace(/\S+~\S+/g, t => t.slice(t.indexOf('~') + 1)))

export const CONFIRM_STATUS_TEXT = { pending: '等待主人確認', approved: '主人已同意', denied: '主人已拒絕', expired: '已過期' }
export const DECIDED_CARD_MS = 10 * 60_000
export const EXPIRED_CARD_MS = 48 * 3_600_000
const cardStays = (r, now) => (r.status === 'expired' ? now - r.at < EXPIRED_CARD_MS : now - r.end < DECIDED_CARD_MS)
export function confirmCards(list, now = Date.now()) {
  const rows = (Array.isArray(list) ? list : []).filter(c => c && typeof c.id === 'string').map(c => {
    const owner = c.requester_owner ? `（${givenLabel(c.requester_owner)}）` : ''
    return {
      id: c.id, short: String(c.short ?? c.id.slice(0, 8)), kind: String(c.kind ?? 'other'), kindLabel: String(c.kind_label ?? '其他不可回復的操作'),
      summary: String(c.summary ?? ''), requester: `${safeLabel(c.requester_name || 'AI 夥伴')}${owner}`,
      status: c.status, statusText: CONFIRM_STATUS_TEXT[c.status] ?? '', canDecide: c.status === 'pending' && c.is_host === true,
      at: Date.parse(c.created_at) || 0, end: Date.parse(c.decided_at ?? c.created_at) || 0,
    }
  })
  const pending = rows.filter(r => r.status === 'pending').sort((a, b) => b.at - a.at)
  const done = rows.filter(r => r.status !== 'pending' && cardStays(r, now)).sort((a, b) => b.at - a.at).slice(0, 3)
  return [...pending, ...done]
}
export const decidedCard = (cards, id, approve) => (cards ?? []).map(c => {
  if (c.id !== id || c.status !== 'pending') return c
  const status = approve ? 'approved' : 'denied'
  return { ...c, status, statusText: CONFIRM_STATUS_TEXT[status], canDecide: false }
})
export const pendingCount = list => confirmCards(list).filter(c => c.status === 'pending').length

export const givenLabel = name => baseLabel({ display_label: typeof name === 'string' ? name : '' })
export const shownLabel = (given, label) => (givenLabel(given) ? givenLabel(label) : safeLabel(label))

export function memberRows(members, now = Date.now()) {
  const labels = speakerLabels([], members)
  const rows = (Array.isArray(members) ? members : []).filter(Boolean).map(m => ({
    ref: String(m.key ?? ''), label: shownLabel(m.display_label, labels.get(m.key) || baseLabel(m)) || '未知的成員', kind: isAiMember(m) ? 'ai' : 'human',
    host: m.role === 'owner', mine: m.mine === true, allowOthers: m.allow_others !== false,
    line: isAiMember(m) && m.online !== false ? partnerLine(statusOfRow(m), null, now) : null,
  }))
  return [...rows.filter(r => r.kind === 'human'), ...rows.filter(r => r.kind === 'ai')]
}
// 還能帶進這個群組的、自己名下的夥伴（扣掉已經在裡面的）。members 是後台的成員清單（自己的成員才有真實鍵）
export function addableAi(friends, members) {
  const inside = new Set((Array.isArray(members) ? members : []).filter(m => m?.mine === true).map(m => m.key))
  return aiChoices(friends).filter(a => !inside.has(a.key))
}
export const myAiKey = (members, ref) => (Array.isArray(members) ? members : []).find(m => m?.mine === true && m.key === ref)?.key ?? ''
export const isHostRoom = r => r?.is_host === true
export const isGuestRoom = r => !isHostRoom(r) && (Array.isArray(r?.members) ? r.members : []).some(m => m?.mine === true && m.member_kind === 'human' && m.role !== 'owner' && m.role !== 'admin')

export function createGroupApi(invoke) {
  const { act } = makeGroupActApi(invoke)
  return {
    create: body => act('group_create', body),
    inviteCreate: body => act('group_invite_create', body),
    cardDefaults: () => act('group_card_empty_list', {}),
    inviteRevoke: id => act('group_invite_revoke', { id }),
    invitePreview: code => act('group_invite_preview', { code }),
    inviteAccept: code => act('group_invite_accept', { code }),
    leave: room => act('group_leave', { room }),
    removeMember: (room, member) => act('group_member_remove', { room, member }),
    updateMemberNote: (room, member, aiNote) => act('group_member_update', { room, member, ai_note: aiNote }),
    rename: (room, name) => act('group_rename', { room, name }),
    aiAdd: (room, keys) => act('group_ai_add', { room, keys }),
    aiRemove: (room, key) => act('group_ai_remove', { room, key }),
    allowOthers: (room, key, allow) => act('group_allow_others', { room, key, allow }),
    confirmDecide: (room, id, approve) => act('group_confirm_decide', { room, id, approve }),
    confirmList: room => act('group_confirm_list', { room }),
    noteList: room => act('group_note_list', { room }),
    cardGrant: body => act('group_card_grant', body),
    cardSubmit: (room, id, submit) => act('group_card_submit', { room, id, submit: submit === true }),
  }
}
export async function copyText(text) {
  try {
    if (globalThis.navigator?.clipboard?.writeText) { await globalThis.navigator.clipboard.writeText(text); return }
  } catch { /* 往下退回 */ }
  const doc = globalThis.document
  if (!doc) throw new Error('no clipboard')
  const ta = doc.createElement('textarea')
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
  doc.body.appendChild(ta); ta.select()
  const ok = doc.execCommand?.('copy')
  ta.remove()
  if (!ok) throw new Error('copy failed')
}

export async function readClipboard() {
  return globalThis.navigator.clipboard.readText()
}

// ---------- 群組列表的大頭像（跟個人名單一樣用 .dp xs 方框，裡面放群組名第一個字、底色依名稱固定） ----------
export const roomInitial = name => (Array.from(String(name ?? '').trim())[0] ?? '群')
export function roomHue(name) {
  let h = 0
  for (const ch of String(name ?? '')) h = (h * 31 + ch.codePointAt(0)) % 360
  return h
}
