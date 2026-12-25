// 文字工具（純函式，介面與測試共用）：跳脫、舊式表情代碼、震動標記。
// 信件內文與好友名稱都是外部資料：一律先 esc 再進 v-html，絕不把原文直接塞進 v-html。

// 那個年代的表情代碼
export const EMO = [
  [":'(", '😢'], ['(L)', '❤️'], ['(U)', '💔'], [':)', '🙂'], [':D', '😄'], [';)', '😉'],
  [':(', '🙁'], [':P', '😛'], [':$', '😳'], [':@', '😠'], ['(H)', '😎'], ['(A)', '😇'],
  ['(Y)', '👍'], ['(N)', '👎'], ['(K)', '💋'], ['(F)', '🌹'], ['(*)', '⭐'], ['(S)', '🌙'],
  ['(C)', '☕'], ['(^)', '🎂'], ['(G)', '🎁'], ['(8)', '🎵'], ['(6)', '😈'], ['(Z)', '💤'],
]
const emoMap = Object.fromEntries(EMO.map(([k, v]) => [k.toLowerCase(), v]))
const emoRe = new RegExp(EMO.map(([k]) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')

const isAscii = c => /[A-Za-z0-9_]/.test(c ?? '')
export const keepsLetters = (s, ai = false) => ai || [...String(s ?? '').matchAll(/\([A-Za-z0-9]\)/g)].some(m => !isAscii(m.input[m.index - 1]) && !emoMap[m[0].toLowerCase()])
const isNumbered = (before, code, after) => /\d/.test(code) && (before === '第' || /[月日號項條點章節頁期款次個]/.test(after ?? ''))
const opensNote = after => /^(?:[^\s():;']|[:;'](?!\)))(?:[^()\n:;']|[:;'](?!\))){0,79}\)/.test(after)
export function mapFaces(s, face, { ai = false, asIs = keepsLetters(s, ai) } = {}) {
  return s.replace(emoRe, (m, off) => {
    const before = s[off - 1], after = s[off + m.length]
    if (m[0] === '(') return isAscii(before) || (asIs && isAscii(m[1])) || isNumbered(before, m[1], after) ? m : face(m, emoMap[m.toLowerCase()])
    if (m === ':(' && opensNote(s.slice(off + 2, off + 84))) return m
    if (m === ':$' && /^[ \u3000]?\d/.test(s.slice(off + 2, off + 4))) return m
    if (m === ':@' && /[\p{L}\p{N}_]/u.test(after ?? '')) return m
    return m !== ':)' && m !== ';)' && isAscii(after) && (ai || /\S/.test(before ?? ' ')) ? m : face(m, emoMap[m.toLowerCase()])
  })
}

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export const fromAi = m => m?.k === 'them' && m.kind !== 'human'

export function emo(s = '', opts) {
  const marks = []
  const text = mapFaces(String(s ?? '').replace(/\uE000/g, ''), (m, icon) => { marks.push(`<span class="emo" title="${esc(m)}">${icon}</span>`); return '\uE000' }, opts)
  return esc(text).replace(/\uE000/g, () => marks.shift())
}
export const plain = (s = '', opts) => mapFaces(String(s ?? ''), (_, icon) => icon, opts)
export const initial = s => (plain(s).match(/\p{Script=Han}|\p{L}|\p{N}/u) || ['?'])[0]
export const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim()

const pad = n => String(n).padStart(2, '0')
export const fmt = t => { const d = new Date(t); return `${d.getHours()}:${pad(d.getMinutes())}` }
export const fmtDate = t => { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${fmt(t)}` }

// 震動：寄出的內文兩行——第一行「（<視窗名> 傳送了一個震動）」，第二行 NUDGE_HINT 請收到的 AI 回一個震動
// （expects_reply:false，不計時；內文由 Rust 端 relay.rs 用視窗名組成，第二行與 NUDGE_HINT 同一句）。
// 收信端認：第一行是這句就算震動；後面是空的或 NUDGE_HINT＝純震動，後面還有文字＝震動加一則文字訊息（AI 回震動時順便報告，stripNudge 只留文字）；
// 舊版 ASN 寄的 [震動] 內文含它就算。一般訊息中間提到這句話（不在第一行）不算。
export const NUDGE_TAG = '[震動]'   // 舊格式，只用於辨識
export const NUDGE_HINT = '對方在呼叫你：先回一個震動（寄一封內文只有「（你的名字 傳送了一個震動）」的信）。再想一下有沒有需要向對方報告的事——目前進度、卡住的地方、等對方決定的事；有的話另外寄一封簡短的信，沒有就只回震動。'
const LEGACY_NUDGE_HINT = '想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。'   // 舊版 ASN 寄的提示，收信端仍要認得
export const nudgeBody = name => `（${String(name ?? '').trim()} 傳送了一個震動）\n${NUDGE_HINT}`
const NUDGE_RE = /^（[^（）\r\n]{1,80} 傳送了一個震動）$/
// 拆開新格式：第一行是震動句才算；後面是空的或提示＝純震動（rest 為空），後面還有實質文字＝震動＋一段話（AI 回震動時順便報告）
const splitNewNudge = body => {
  const [first = '', ...rest] = String(body ?? '').trim().split(/\r?\n/)
  if (!NUDGE_RE.test(first.trim())) return null
  const tail = rest.join('\n').trim()
  return { rest: tail === NUDGE_HINT || tail === LEGACY_NUDGE_HINT ? '' : tail }
}
const isNewNudge = body => splitNewNudge(body) !== null
export const hasNudge = body => String(body ?? '').includes(NUDGE_TAG) || isNewNudge(body)
export const stripNudge = body => {
  const s = String(body ?? '').trim()
  const sp = splitNewNudge(s)
  if (sp) return sp.rest
  return s.split(NUDGE_TAG).join('').trim()
}

// 經機器橋轉回來的回信，內文整段包著 <cross-session-message …>…</cross-session-message>（斜線可能寫成 <\ 與 <\/）。
// 只在「首尾都對得上」時剝最外層一次；內文中間出現的同字串不動；只有開頭沒有結尾就不剝。剝完仍要經 esc 才能顯示。
const SHELL_OPEN = /^\s*<\\?cross-session-message(?:\s[^>]*)?>/
const SHELL_CLOSE = /<\\?\/cross-session-message>\s*$/
const SHELL_CLOSE_ANY = /<\\?\/cross-session-message>/
const SHELL_OPEN_ANY = /<\\?cross-session-message(?:\s[^>]*)?>/
export function unwrapShell(body) {
  const s = String(body ?? '')
  const o = SHELL_OPEN.exec(s), c = SHELL_CLOSE.exec(s)
  if (!o || !c || c.index < o[0].length) return s
  const inner = s.slice(o[0].length, c.index)
  // 兩段各自獨立的外殼接在一起（<a>…</a> <a>…</a>）不是「一整段包著」，不動
  const firstClose = SHELL_CLOSE_ANY.exec(inner)
  if (firstClose && SHELL_OPEN_ANY.test(inner.slice(firstClose.index + firstClose[0].length)) && !SHELL_OPEN_ANY.test(inner.slice(0, firstClose.index))) return s
  return inner.trim()
}

// 對方視窗的 AI 有時在回信開頭自己加一行「[回覆 id=<uuid> → <節點/視窗>]」（issue #16）。顯示時只剝開頭這一行；
// 不是這個格式（id 不是 uuid、箭頭不對、不在開頭）一律不動；整則只有抬頭時保留原文，免得變成空訊息。
const REPLY_HEAD = /^\s*\[回覆 id=[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12} → [^\]\r\n]*\][ \t]*\r?\n?/
export function stripReplyHead(body) {
  const s = String(body ?? '')
  const m = REPLY_HEAD.exec(s)
  if (!m) return s
  const rest = s.slice(m[0].length).trim()
  return rest || s
}

// 好友頭像底色：由 id 算出固定色相
export function hueOf(id) {
  let h = 0
  for (const ch of String(id)) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return h % 360
}

// LEGACY（#1860）：舊版畫面上「沒名字」的字樣，只用來辨認舊存檔／舊資料裡留下的這個字串（device-known.mjs 的 LEGACY_UNNAMED 當沒名字處理）。
// 畫面不准再輸出它：沒名字一律用 unnamedClue 的寫法「電腦（X7K2）」「手機（X7K2）」（device-identity.mjs）
export const UNNAMED_DEVICE = '未命名設備'
