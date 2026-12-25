// 傳照片的純邏輯（瀏覽器與 node 測試都能跑）：尺寸、替代文字、來信附件整理、錯誤白話。
// 畫布處理在 photo-canvas.mjs；檢查格式與大小、上傳、寄信在 Rust（src-tauri/src/media/attach.rs，金鑰也只在那裡）。
// 規則與 supabase/functions/_shared/attachments.ts 一致；設計見 docs/ATTACHMENTS.md。
import { subscribeTo } from '../core/subscribers.mjs'

export const PHOTO_MAX_EDGE = 2048          // 長邊上限（像素）
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024   // 壓縮後上限
export const PHOTO_PICK_MAX = 30 * 1024 * 1024   // 選進來的原圖上限（太大的圖連解碼都不做）
export const THUMB_EDGE = 256
export const THUMB_MAX_CHARS = 12000
export const PHOTO_KEEP_DAYS = 30
export const VIEWER_RECENT_MAX = 5
export const SEND_FAILED_TEXT = '沒有傳出去'
export const PICK_MULTI_MAX = 10
export const PHOTO_LABEL = '〔照片〕'
export const FILE_LABEL = '〔檔案〕'
export const MAX_PHOTOS = 4
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const THUMB_RE = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/

// 一般檔案（不壓縮、不轉檔）：副檔名白名單 → 型別（同後端 FILE_TYPES 與 Rust）。可執行檔、腳本、安裝檔一律不在裡面。
export const FILE_MAX_BYTES = 25 * 1024 * 1024
export const FILE_TYPES = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
export const FILE_ACCEPT = Object.keys(FILE_TYPES).map(e => '.' + e).join(',')   // <input accept>
export const FILE_EXT_TEXT = Object.keys(FILE_TYPES).join('、')
export function fileExt(name) { const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name ?? '').trim()); return m ? m[1].toLowerCase() : '' }
export const fileMimeOf = name => (Object.hasOwn(FILE_TYPES, fileExt(name)) ? FILE_TYPES[fileExt(name)] : null)

// 縮到長邊不超過 max（只縮不放大），回整數寬高
export function fitSize(w, h, max = PHOTO_MAX_EDGE) {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 }
  const s = Math.min(1, max / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) }
}

// 主圖縮放規則（#2331）：s = min(1, max(長邊保底, 短邊保底))，再套總像素與長邊硬上限。
// 一般照片（4000×3000 等）由長邊 2048 決定，結果與舊規則相同；長圖、全頁截圖（短邊 < 1280）則以短邊保底，不被長邊拖累成糊字。
export const PHOTO_SHORT_EDGE = 1280         // 短邊保底：短邊不足這個數時，寧可長邊超過 2048 也不把圖縮小
export const PHOTO_MAX_PIXELS = 8_000_000    // 總像素上限（8 MP）：防止解碼與畫布吃光低階手機記憶體
export const PHOTO_HARD_EDGE = 8192          // 長邊硬上限
// 逐輪後備（5 MB 壓不下、或記憶體不夠時依序試）：前兩輪用新規則，之後退回只看長邊的舊規則（short: 0），最後一輪 1200 與舊版完全一樣
export const PHOTO_ROUNDS = Object.freeze([
  Object.freeze({ long: 2048, short: PHOTO_SHORT_EDGE }),
  Object.freeze({ long: 1600, short: 1000 }),
  Object.freeze({ long: 2048, short: 0 }),
  Object.freeze({ long: 1600, short: 0 }),
  Object.freeze({ long: 1200, short: 0 }),
])
export function fitPhoto(w, h, { long = PHOTO_MAX_EDGE, short = PHOTO_SHORT_EDGE } = {}) {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 }
  const hi = Math.max(w, h), lo = Math.min(w, h)
  let s = Math.min(1, Math.max(long / hi, short > 0 ? short / lo : 0))
  const cap = Math.min(Math.sqrt(PHOTO_MAX_PIXELS / (w * h)), PHOTO_HARD_EDGE / hi)
  if (s <= cap) return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) }
  s = cap   // 被上限壓住時無條件捨去，確保取整後仍在上限內
  return { w: Math.max(1, Math.floor(w * s)), h: Math.max(1, Math.floor(h * s)) }
}

// 實際要試的尺寸清單：照 PHOTO_ROUNDS 依序算，總像素沒比上一個小的就略過（例如 4000×3000 的第 3、4 輪與第 1、2 輪一樣大；16:9 的舊規則 2048 那輪比前一輪的 1000 短邊還大），
// 所以一定是「越後面越小、沒有重複」。
export function photoPlan(w, h) {
  const out = []
  let last = Infinity
  for (const round of PHOTO_ROUNDS) {
    const f = fitPhoto(w, h, round)
    if (!(f.w > 0) || f.w * f.h >= last) continue
    out.push(f); last = f.w * f.h
  }
  return out
}

// 檔名清理（同後端與 Rust）：控制字元、括號、引號、路徑與 shell 符號換成空白，至多 80 字
const BAD = new RegExp('[\\x00-\\x1f\\x7f-\\x9f' + [0x2028, 0x2029, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map(c => String.fromCharCode(c)).join('') + '〔〕［］【】「」『』()（）\\[\\]{}<>《》`\'"“”‘’\\\\/|:*?;&$%!#^~=,]', 'g')
export function cleanPhotoName(s, fallback = 'photo.webp') {
  const out = String(s ?? '').replace(BAD, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').slice(0, 80).trim()
  return out || fallback
}

// 上傳用的檔名：原檔名換成 .webp 副檔名
export function webpName(original) {
  const base = String(original ?? '').replace(/\.[A-Za-z0-9]{1,5}$/, '')
  return cleanPhotoName(`${base || 'photo'}.webp`)
}

// 內文：第一行是替代文字「〔照片〕檔名」／「〔檔案〕檔名」（舊版用戶端看得到），說明文字接在後面
export function photoText(name, caption = '', kind = 'image') {
  const cap = String(caption ?? '').replace(/\s+$/, '')
  const label = kind === 'file' ? FILE_LABEL : PHOTO_LABEL
  return cap ? `${label}${name}\n${cap}` : `${label}${name}`
}

// 收到的信：開頭最多 n 行（n＝附件數）以〔照片〕／〔檔案〕開頭的替代文字行拿掉，因為已經有結構化的附件可以顯示。沒有附件時一個字不動
export function stripPhotoLines(text, n) {
  if (!(n > 0)) return String(text ?? '')
  const lines = String(text ?? '').split('\n')
  let cut = 0
  while (cut < n && cut < lines.length && (lines[cut].startsWith(PHOTO_LABEL) || lines[cut].startsWith(FILE_LABEL))) cut++
  return lines.slice(cut).join('\n')
}

export const isThumb = v => typeof v === 'string' && v.length <= THUMB_MAX_CHARS && THUMB_RE.test(v)

// 信件的 attachments → 乾淨的清單：只留白名單欄位；編號不是 uuid 的丟掉；縮圖不是 webp data URL 就不用；最多 4 筆
export function normalizePhotos(v) {
  if (!Array.isArray(v)) return []
  const num = x => (Number.isInteger(x) && x > 0 && x < 1e9 ? x : null)
  const out = []
  for (const a of v) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !UUID.test(a.id)) continue
    out.push({
      id: a.id.toLowerCase(),
      kind: a.kind === 'image' ? 'image' : 'file',
      name: cleanPhotoName(a.name, a.kind === 'image' ? 'photo.webp' : 'file'),
      mime: typeof a.mime === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(a.mime) ? a.mime.toLowerCase() : 'application/octet-stream',
      bytes: num(a.bytes), width: num(a.width), height: num(a.height),
      thumb: isThumb(a.thumb) ? a.thumb : null,
      expires_at: typeof a.expires_at === 'string' ? a.expires_at.slice(0, 40) : null,
      expired: a.expired === true,
    })
    if (out.length >= MAX_PHOTOS) break
  }
  return out
}

// 過期：後端說過期，或到期時間已過（本機存檔裡舊的紀錄也會自己變成「已過期」）
export function photoExpired(p, now = Date.now()) {
  if (p?.expired) return true
  const t = Date.parse(p?.expires_at ?? '')
  return Number.isFinite(t) && t <= now
}

// 最近看過的大圖（附件編號 → data URL），最多 max 張，超過丟最久沒看的。只放在記憶體，關掉 App 就沒了
// 對話裡直接顯示圖片（#1911）後多三樣：maxChars＝所有大圖字串長度的總量上限（一串多張不會互相擠掉，也不會無限長大）、
// pin／unpin＝畫面上看得到的圖不丟、subscribe＝內容有變（新增、丟掉、清空）就通知畫面重畫。最新放進去的那張一定留著
export function recentPhotos(max = VIEWER_RECENT_MAX, { maxChars = Infinity } = {}) {
  const m = new Map(), pinned = new Set(), subs = new Set()
  let chars = 0
  const len = v => (typeof v === 'string' ? v.length : 0)
  const notify = () => { for (const f of [...subs]) { try { f() } catch { /* 訂閱者壞了不影響存取 */ } } }
  const drop = id => { if (m.has(id)) { chars -= len(m.get(id)); m.delete(id) } }
  function trim() {
    let changed = false
    while (m.size > 1 && (m.size > max || chars > maxChars)) {
      const keys = [...m.keys()]
      const victim = keys.slice(0, -1).find(k => !pinned.has(k))
      if (victim === undefined) break
      drop(victim); changed = true
    }
    return changed
  }
  return {
    get(id) {
      if (!m.has(id)) return null
      const v = m.get(id)
      m.delete(id); m.set(id, v)
      return v
    },
    peek: id => (m.has(id) ? m.get(id) : null),   // 只看不算「最近看過」（畫面重畫時用）
    has: id => m.has(id),
    set(id, v) {
      drop(id); m.set(id, v); chars += len(v)
      trim(); notify()
    },
    pin(id) { pinned.add(id) },
    unpin(id) { pinned.delete(id) },
    subscribe: subscribeTo(subs),
    clear() { m.clear(); chars = 0; notify() },
    get size() { return m.size },
    get chars() { return chars },
  }
}

export const INLINE_RECENT_MAX = 80                 // 對話裡直接顯示：最多記幾張
export const INLINE_RECENT_CHARS = 32 * 1024 * 1024  // 以及所有大圖加起來的字串長度上限（約 24 MB 的圖）

// 這個畫面共用的一份：登入、登出、Rust 通知快取清空（attach-cache-cleared）時都會清掉，換人登入看不到上一個帳號的圖。
// 大圖放在這裡，對話裡直接顯示與點開大圖共用；畫面上看得到的圖會被釘住不丟，捲出畫面後才依「最久沒看」與總量上限丟
export const shownPhotos = recentPhotos(INLINE_RECENT_MAX, { maxChars: INLINE_RECENT_CHARS })

// 附件的到期時間 → 毫秒（給 Rust 的快取只存到這個時間）；沒有或格式不對回 null
export function expiryMs(p) {
  const t = Date.parse(p?.expires_at ?? '')
  return Number.isFinite(t) && t > 0 ? Math.floor(t) : null
}

export function expiresAt(now = Date.now()) { return new Date(now + PHOTO_KEEP_DAYS * 86400_000).toISOString() }

export function formatBytes(n) {
  if (!n) return ''
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

// 縮圖上顯示的說明（無障礙文字／提示）
export function photoTitle(p) {
  const dim = p.width && p.height ? `${p.width}×${p.height}` : ''
  return [p.name, dim, formatBytes(p.bytes)].filter(Boolean).join('　')
}

// 通知與對話裡沒有文字時顯示的一句
export const PHOTO_NOTICE = '傳來了一張照片'
export const FILE_NOTICE = '傳來了一個檔案'
export const noticeOf = list => (list.length && list.every(a => a.kind === 'file') ? FILE_NOTICE : PHOTO_NOTICE)

// 後端／Rust 的錯誤 → 給人看的白話（Rust 端多半已經轉好，這裡補沒轉到的）
export function friendlyPhotoError(msg) {
  const e = String(msg ?? '')
  if (/quota_exceeded/.test(e)) return '這台設備的照片空間滿了（照片保存 30 天後自動清掉），晚點再傳。'
  if (/file_too_large/.test(e)) return '檔案太大了（照片上限 5 MB、檔案上限 25 MB）。'
  if (/unsupported_type/.test(e)) return 'ASN 不收這種檔案。'
  if (/rate_limited/.test(e)) return '傳得太頻繁了，請稍後再試。'
  return e || '照片沒有傳出去。'
}

const isPhotoItem = x => x?.kind === 'image' || /^image\//.test(String(x?.type ?? ''))

export async function sendInOrder(items, sendOne, onStep = () => {}, max = PICK_MULTI_MAX) {
  const list = [...(items ?? [])].filter(Boolean)
  const todo = list.slice(0, max)
  const failed = []
  let sent = 0
  for (let i = 0; i < todo.length; i++) {
    onStep(i, todo.length)
    let noted = false
    try {
      const r = await sendOne(todo[i], i)
      noted = r?.noted === true
      if (r && r.ok === false) throw new Error(r.error || SEND_FAILED_TEXT)
      sent++
    } catch (e) {
      failed.push({ name: String(todo[i]?.name ?? `第 ${i + 1} 張`), error: friendlyPhotoError(e?.message ?? e), noted })
    }
  }
  return { sent, failed, skipped: list.length - todo.length, unit: list.every(isPhotoItem) ? '張' : '個' }
}

export const failWithName = (name, error) => (name ? `${name}（${error}）` : error)

export const allNoted = ({ failed, skipped }) => failed.length > 0 && !(skipped > 0) && failed.every(f => f.noted === true)

export const queueStepText = (i, n) => (n > 1 ? `傳送中 ${i + 1}／${n}…` : '處理中…')

export function queueSummary({ sent, failed, skipped, unit = '張' }) {
  const n = sent + failed.length
  const more = skipped > 0 ? `一次最多 ${PICK_MULTI_MAX} ${unit}，另外 ${skipped} ${unit}沒有送出，請再選一次。` : ''
  if (!failed.length) return more
  if (n === 1) return failed[0].error + (more ? ' ' + more : '')
  const list = failed.map(f => failWithName(f.name, f.error)).join('、')
  return `${sent ? `${sent} ${unit}已傳出，` : ''}${failed.length} ${unit}沒有傳出：${list}${more ? ' ' + more : ''}`
}
