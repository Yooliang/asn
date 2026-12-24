// 大頭貼（純函式，介面與測試共用）：
//   1. 自動產生：DiceBear 的風格（這台設備選的那一種，見 avatar-style.mjs；離線，由 release/prep.mjs 打包進 ui/vendor/），
//      種子＝好友 id（`節點/視窗名`），同一種風格下每人固定。
//   2. 設備上傳的大頭貼：96×96、png 或 webp、≤ 32 KB 的 data URL；上傳前與收到時都要檢查格式與大小。
//   3. 顯示規則：AI 視窗（在名單上）→ 夥伴自己換的頭像（asn avatar set），沒有就自動產生；不在名單上的寄件人 → 用他那台設備上傳的圖，沒有就自動產生；
//      自己 → 本機節點有上傳就用上傳的，沒有就自動產生。

import { t } from '../i18n/t.mjs'
import { createAvatar } from '../../vendor/dicebear.mjs'
import { currentAvatarStyle, drawableStyle } from './avatar-style.mjs'
import { plainMessage, isConnectFailed } from '../notice/plain-errors.mjs'
import { isPartnerId } from '../partner-id.mjs'

export const AVATAR_PX = 96
export const AVATAR_MAX_BYTES = 32 * 1024        // 圖檔本身（解碼後）上限
export const AVATAR_MAX_CHARS = 48000            // data URL 全長上限（與資料庫、後端一致）
const PREFIX_RE = /^data:image\/(png|webp);base64,/
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/

// ---------- 自動產生（DiceBear，離線） ----------
// 用打包進 ui/vendor/ 的官方套件在本機產生，不連 api.dicebear.com；同一個種子、同一種風格永遠同一張。
// style 不給＝這台設備目前選的；選單頁畫各風格的範例時才給
const memo = new Map()
export function autoAvatarSvg(seed, style = currentAvatarStyle()) {
  return createAvatar(drawableStyle(style)[1], { seed: String(seed) }).toString()
}
export function autoAvatarDataUrl(seed, style = currentAvatarStyle()) {
  const [id] = drawableStyle(style)
  const k = `${id}|${seed}`
  let u = memo.get(k)
  if (!u) {
    u = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(autoAvatarSvg(seed, id))
    if (memo.size > 500) memo.clear()
    memo.set(k, u)
  }
  return u
}

// ---------- 上傳前處理（純幾何與檢查；畫布縮放在 avatar-canvas.mjs） ----------
// 置中裁成正方形：回傳來源的裁切起點與邊長
export function squareCrop(w, h) {
  const s = Math.min(w, h)
  return { sx: Math.floor((w - s) / 2), sy: Math.floor((h - s) / 2), s }
}

// 解 base64 的前幾個位元組（只為了驗檔頭，不需要整段解碼）
function headBytes(b64, n) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const out = []
  let acc = 0, bits = 0
  for (const ch of b64) {
    acc = (acc << 6) | A.indexOf(ch); bits += 6
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); acc &= (1 << bits) - 1 }
    if (out.length >= n) break
  }
  return out
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const isWebp = b => b.length >= 12 && [0x52, 0x49, 0x46, 0x46].every((x, i) => b[i] === x) && [0x57, 0x45, 0x42, 0x50].every((x, i) => b[8 + i] === x)

// 檢查一張大頭貼 data URL：{ ok:true, mime, bytes } 或 { ok:false, error }（error 是給人看的中文）
export function checkAvatarDataUrl(v) {
  if (typeof v !== 'string') return { ok: false, error: '大頭貼格式不對' }
  const m = PREFIX_RE.exec(v)
  if (!m) return { ok: false, error: '大頭貼只接受 png 或 webp 圖片' }
  if (v.length > AVATAR_MAX_CHARS) return { ok: false, error: '大頭貼太大了' }
  const b64 = v.slice(m[0].length)
  if (!B64_RE.test(b64) || b64.length % 4 === 1) return { ok: false, error: '大頭貼的內容不是有效的圖片資料' }
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const bytes = Math.floor((b64.length * 3) / 4) - pad
  if (bytes > AVATAR_MAX_BYTES) return { ok: false, error: `大頭貼不能超過 ${AVATAR_MAX_BYTES / 1024} KB` }
  const head = headBytes(b64, 12)
  const good = m[1] === 'png' ? PNG_SIG.every((x, i) => head[i] === x) : isWebp(head)
  if (!good) return { ok: false, error: '圖片內容跟格式對不上' }
  return { ok: true, mime: m[1], bytes }
}
export const isAvatarDataUrl = v => checkAvatarDataUrl(v).ok

// ---------- 顯示規則 ----------
// 夥伴自己換的頭像（#446）放在同一張表，鍵是 'p:<夥伴編號>'（改名不會斷）。夥伴編號的格式判斷只有 partner-id.mjs 的 isPartnerId 一份。
export const partnerAvatarKey = pid => `p:${pid}`

// friend：{ id, node, onRoster, partnerId }；avatars：Map 或物件，節點（或 p:夥伴編號）→ { data, at }（或直接是 data URL 字串）
const pick = (avatars, node) => {
  const e = avatars instanceof Map ? avatars.get(node) : avatars?.[node]
  const d = typeof e === 'string' ? e : e?.data
  return typeof d === 'string' && isAvatarDataUrl(d) ? d : null
}
// 回傳 { kind: 'upload', src } 或 { kind: 'auto', seed }
export function avatarFor(friend, { avatars } = {}) {
  if (friend?.onRoster === true) {                                                 // AI 視窗：夥伴自己換過頭像就用它，沒有就自動產生（設備頭像不套在 AI 視窗上）
    const own = isPartnerId(friend.partnerId) ? pick(avatars, partnerAvatarKey(friend.partnerId)) : null
    return own ? { kind: 'upload', src: own } : { kind: 'auto', seed: friend.id }
  }
  const up = friend?.node ? pick(avatars, friend.node) : null                      // 名單外的寄件人：他那台設備上傳的圖
  return up ? { kind: 'upload', src: up } : { kind: 'auto', seed: friend?.id ?? '' }
}
// 自己：本機節點有上傳就用，沒有就自動產生（種子＝別人看到我的 id：節點/視窗名）
export const selfSeed = (selfNode, windowName) => `${selfNode}/${windowName}`
export function selfAvatarFor({ selfNode, windowName, avatars }) {
  const up = pick(avatars, selfNode)
  return up ? { kind: 'upload', src: up } : { kind: 'auto', seed: selfSeed(selfNode, windowName) }
}
export const avatarSrcOf = a => (a.kind === 'upload' ? a.src : autoAvatarDataUrl(a.seed))
export const avatarSrc = (friend, ctx) => avatarSrcOf(avatarFor(friend, ctx))
export const selfAvatarSrc = ctx => avatarSrcOf(selfAvatarFor(ctx))

// 上傳失敗的訊息（Rust 端與後端的代碼）→ 白話中文
export function friendlyAvatarError(message) {
  const m = String(message ?? '')
  if (/avatar_too_large|太大|超過/.test(m)) return t('avatar_upload.too_big')
  if (/bad_avatar|avatar_bad|不是有效|對不上|只接受/.test(m)) return t('avatar_upload.bad_format')
  if (/HTTP 404|not_found/.test(m)) return t('avatar_upload.unsupported')
  if (/HTTP 401|unauthorized/.test(m)) return t('avatar_upload.bad_key')
  if (isConnectFailed(m)) return t('avatar_upload.offline')
  return t('avatar_upload.failed', { reason: m })
}

// ---------- 換大頭貼的流程（設定頁與名單最上面自己的大頭貼共用） ----------
// 選到圖 → toDataUrl（裁正方形、縮 96×96、≤ 32 KB）→ setAvatar（上傳）；回 { ok, message }，message 是給人看的中文
export async function uploadAvatarFile(file, { toDataUrl, setAvatar }) {
  if (!file) return { ok: false, message: '' }
  try {
    const url = await toDataUrl(file)
    const r = await setAvatar(url)
    return r.ok ? { ok: true, message: t('avatar_upload.done') } : { ok: false, message: friendlyAvatarError(r.error) }
  } catch (e) { return { ok: false, message: plainMessage(e) } }
}
// 移除上傳的圖，改回自動產生
export async function removeAvatarUpload({ setAvatar }) {
  try {
    const r = await setAvatar(null)
    return r.ok ? { ok: true, message: t('avatar_upload.removed') } : { ok: false, message: friendlyAvatarError(r.error) }
  } catch (e) { return { ok: false, message: plainMessage(e) } }
}
