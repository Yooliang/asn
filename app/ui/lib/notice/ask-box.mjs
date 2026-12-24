// 對話裡的選項框（asn#2439）要畫什麼。這裡只有純函式；請求的內容、選項與保護（延遲啟用、按住、雜湊）都沿用 perm-ask.mjs，
// 送出不在這裡（ask-session.mjs 交給各頁的出口），這裡不送任何東西。
import { t } from '../i18n/t.mjs'
import { STUCK_SCREENS } from '../launch/stuck-screens.mjs'
import { plain } from '../chat/text.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { heldTitle, isHeldOptions } from './held.mjs'
import { DANGER_SCREENS, askTone } from './perm-ask.mjs'
import { LOGIN_CODE_TEXT } from './login-code-ask.mjs'

const CHOICE_CODES = ['permission', 'trust', 'bypass_warning', 'usage_menu', 'other_account', 'plan_approval', 'question', 'question_view', 'held_message', 'attention', 'switch_model']
const labelsOf = codes => new Set(STUCK_SCREENS.filter(s => codes.includes(s.code)).map(s => s.label))
const CHOICE_LABELS = labelsOf(CHOICE_CODES)
const DANGER_LABELS = labelsOf(DANGER_SCREENS)
const NO_CHOICE_LABELS = labelsOf(['login', 'login_code', 'usage_limit'])
const LOGIN_LABELS = labelsOf(['login', 'login_code'])
const shows = (f, labels) => String(f?.psm ?? '').split('・').some(s => labels.has(s))

export const BOX_TEXT = Object.freeze({
  get waiting() { return t('ask_box.waiting') },
  title: name => t('ask_box.title', { name }),
  get openTerm() { return t('ask_box.open_term') },
  get seeScreen() { return t('ask_box.see_screen') },
  get checking() { return t('ask_box.checking') },
  notAsn: device => t('ask_box.not_asn', { device }),
  away: device => t('ask_box.away', { device }),
  get replyHere() { return t('ask_box.reply_here') },
  get thatDevice() { return t('ask_box.that_device') },
  get somePartner() { return t('ask_box.some_partner') },
  get allowed() { return t('ask_box.allowed') },
  get allowedAlways() { return t('ask_box.allowed_always') },
  get denied() { return t('ask_box.denied') },
  picked: n => t('ask_box.picked', { n }),
  pickedLabel: label => t('ask_box.picked_label', { option: label }),
})

/** 按過之後，沒有按鈕的框要安靜多久：名單上的畫面字最多晚兩分鐘才更新，不安靜的話會跟著冒出一個「開啟終端選擇」 */
export const QUIET_MS = 150_000

const waitsOnStatus = f => f.needsInput === true && !shows(f, NO_CHOICE_LABELS)

export const waitsChoice = f => !!f && !f.room && f.status !== 'offline' && (f.awaiting === true || shows(f, CHOICE_LABELS) || waitsOnStatus(f))

export const waitsYou = f => waitsChoice(f) || (!!f && !f.room && f.status !== 'offline' && shows(f, LOGIN_LABELS))

/** 通知上的「前往對話」看名單（#3083）。回 (對話鍵) => null 名單上沒有這一位；true 在等；
 *  false 明確沒在等（閒置或忙碌，而且沒有在等的畫面字）；undefined 看不出來：
 *  要重新登入、額度用完、離線、名單還沒回報都算 */
export const chatStateIn = friends => id => {
  const f = friends.find(x => x.id === id)
  if (!f) return null
  if (f.onRoster !== true) return undefined
  if (waitsChoice(f)) return true
  return f.status === 'online' || f.status === 'busy' ? false : undefined
}

export const isAwayTempRow = (f, selfNode) => f?.pending === true && !!f.launchId && f.node !== selfNode

export const pendingAskRow = (rows, selfNode, viewingId = '', list = [], boxOn = '') => {
  const cands = (rows ?? []).filter(f => isAwayTempRow(f, selfNode) && f.id !== viewingId)
  return cands.find(f => f.id === boxOn) ?? cands.find(f => askFor(list, f)) ?? cands[0] ?? null
}

export const askFor = (list, f) => {
  if (!f || f.room) return null
  const key = f.pending ? 'launchId' : 'partnerId'
  return f[key] ? list.find(r => r[key] === f[key] && r.node === f.node) ?? null : null
}

const toneOf = (friend, req) => {
  if (req && askTone(req) === 'danger') return 'danger'
  const known = !!req && (req.full.length > 0 || req.options.length > 0)
  return !known && (friend?.awaiting === true || shows(friend, DANGER_LABELS)) ? 'danger' : 'normal'
}

/** 名單那一列右側的手（#3090）：沒在等回空字串。quietId＝剛按過的那一位，名單上的畫面字晚一點才更新，手先收掉 */
export function waitTone(friend, requests = [], quietId = '') {
  if (!friend || friend.room) return ''
  const req = askFor(requests, friend)
  if (!req && (friend.id === quietId || !waitsYou(friend))) return ''
  return toneOf(friend, req)
}

// 編號列：「  2. 字」，游標沒被拿掉時前面多一個符號
const OPTION_LINE = /^\s*(?:[❯›>]\s*)?([1-9])\.\s+(.*\S)\s*$/

/**
 * 摘錄裡的選項只留在按鈕上（#3088）：回 { text（拿掉選項列與它們的說明）, notes（編號 → 說明小字）}。
 * 只看最後一組從 1 起連號的編號列，每一列都要對得到同編號、同字的按鈕，按鈕也一顆不多；有一項對不上回 null（照原樣顯示）。
 * 同字＝一字不差：截短過的按鈕字（電腦端補「…」、後台與畫面端硬切）不算，不然切掉的授權範圍整段看不到
 * 緊接在後、縮排比編號深的行是續行：按鈕字比那一行長＝折行了（電腦端用空白接進按鈕字，這裡照樣接回去），接完剩下的才是說明
 */
export function splitOptions(text, options) {
  const lines = String(text ?? '').split('\n')
  const start = lines.findLastIndex(l => OPTION_LINE.exec(l)?.[1] === '1')
  if (start < 0) return null
  const labels = new Map((options ?? []).map(o => [String(o.n), o.label]))
  const notes = {}
  let i = start, count = 0
  for (;;) {
    const m = OPTION_LINE.exec(lines[i] ?? '')
    if (!m || Number(m[1]) !== count + 1) break
    const column = lines[i].indexOf(`${m[1]}.`)
    const label = labels.get(m[1])
    const more = []
    let end = i + 1
    for (; end < lines.length && lines[end].search(/\S/) > column && !OPTION_LINE.test(lines[end]); end++) more.push(lines[end].trim())
    let shown = m[2], used = 0
    while (used < more.length && shown !== label) shown = `${shown} ${more[used++]}`
    if (shown !== label) break
    if (used < more.length) notes[m[1]] = more.slice(used).join(' ')
    i = end
    count += 1
    if (!(lines[i] ?? '').trim() && OPTION_LINE.test(lines[i + 1] ?? '')) i += 1   // 選項之間空一行
  }
  if (!count || count !== labels.size || lines.slice(i).some(l => OPTION_LINE.test(l))) return null
  return { text: [...lines.slice(0, start), ...lines.slice(i)].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), notes }
}

/**
 * 頂端那一條寫什麼（沒在看那位對話時）；沒有就回 null。清單照建立時間排好。
 *  先出認得出是哪位的最早一筆：friendId 是那位，點了進對話。
 *  認不出的（沒帶代號、名單對不到）排在後面：friendId 空字串＝點不進去，只講是哪個視窗、請到哪台選（不能無聲）。
 *  hereId：正在看的那一則對話（它的詢問已經在框裡，不另外出一條）
 */
export function barFor(requests, friends, hereId = '') {
  const listed = withoutAsn(friends)   // 名單上不列的（ASN 自己的視窗、併掉的舊列）點進去也沒有地方去，當認不出
  const found = requests.map(r => ({ r, f: listed.find(x => askFor([r], x)) }))
  const mine = found.find(x => x.f && x.f.id !== hereId)
  if (mine) return { friendId: mine.f.id, text: BOX_TEXT.title(plain(mine.f.nick)) }
  const lost = found.find(x => !x.f)?.r
  if (!lost) return null
  return { friendId: '', text: `${BOX_TEXT.title(plain(lost.window) || BOX_TEXT.somePartner)}，${BOX_TEXT.away(lost.deviceName || BOX_TEXT.thatDevice)}` }
}

export function boxView({ friend, ask = null, canOpen = false, quiet = false, origin = '' }) {
  if (!friend || friend.room) return null
  const req = ask?.cur ?? null
  if (!req && (quiet || friend.pending || !waitsChoice(friend))) return null
  const choosable = !!req && (req.options.length > 0 || req.full.length > 0)
  const mode = ask?.result ? 'done' : req?.login ? 'code' : choosable ? 'choose' : friend.cloudNode === true ? 'reply' : canOpen && origin !== 'own' ? 'open' : 'away'
  const checking = mode === 'open' && origin === 'pending'
  const picking = (mode === 'choose' && !ask.waiting) || mode === 'open'
  return {
    mode,
    tone: toneOf(friend, req),
    title: req?.login ? LOGIN_CODE_TEXT.title(plain(friend.nick)) : isHeldOptions(req?.options) ? heldTitle(plain(friend.nick)) : BOX_TEXT.title(plain(friend.nick)),
    headLine: picking ? BOX_TEXT.waiting : '',
    open: mode === 'open' ? BOX_TEXT.openTerm : '',
    openOff: checking,
    see: mode === 'choose' && canOpen ? BOX_TEXT.seeScreen : '',
    away: mode === 'reply' ? BOX_TEXT.replyHere : mode === 'away' ? (canOpen && origin === 'own' ? BOX_TEXT.notAsn(friend.device || BOX_TEXT.thatDevice) : BOX_TEXT.away(friend.device || BOX_TEXT.thatDevice)) : checking ? BOX_TEXT.checking : '',
  }
}

/** 現代外觀的名牌：狀態那一段換成「等待選擇」 */
export function plateWaiting(plate, line) {
  if (!plate || !line) return plate
  const sub = [plate.machine, line].filter(Boolean).join('・')
  return { ...plate, state: line, sub, busy: false, aria: `${plate.name}，${sub}` }
}

export function recordText(cur, n, result) {
  if (!result?.ok || cur?.login) return result?.text ?? ''
  const picked = cur?.full?.find(o => o.n === n)
  const kind = picked?.kind
  if (kind === 'allow_once') return BOX_TEXT.allowed
  // 敏感畫面（信任資料夾、額度選單、換帳號、計畫核准）每一項都用這個種類（要按住才算），裡面有離開、停止這些；字面是同意的才寫成同意。
  // 計畫核准的「逐一確認」那一項之後改檔還是會問，不能寫成之後不再詢問
  if (kind === 'allow_always' && /^Yes\b/.test(picked.label)) return /^Yes, manually approve\b/.test(picked.label) ? BOX_TEXT.allowed : BOX_TEXT.allowedAlways
  if (kind === 'deny') return BOX_TEXT.denied
  const held = isHeldOptions(cur?.options) ? cur.options.find(o => o.n === n) : null
  return held ? BOX_TEXT.pickedLabel(held.label) : BOX_TEXT.picked(n)
}
