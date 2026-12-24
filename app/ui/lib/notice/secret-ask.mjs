// 手機上確認「別台電腦／雲端代理要密碼」的請求（#26 第二期，設計見 docs/design/SECRET-REMOTE.md）的畫面邏輯。
// 密碼只存在畫面的輸入欄與 invoke 的參數：不寫瀏覽器儲存、不放網址、不印出來。加密在 Rust 端（android_secret_reply），這裡不碰任何金鑰。
import { t } from '../i18n/t.mjs'
import { isSignedOut } from './plain-errors.mjs'

export const POLL_MS = 30_000
export const SECRET_MAX_BYTES = 1024

// 後台的錯誤代碼（Rust 端的錯誤字串形如「secret_reply HTTP 410 expired」）→ 中文
const ERR = [
  ['expired', () => t('secret_ask.err_expired')],
  ['already_answered', () => t('secret_ask.err_answered')],
  ['not_found', () => t('secret_ask.err_ended')],
  ['forbidden', () => t('secret_ask.err_forbidden')],
  ['unauthorized', () => t('secret_ask.err_unauthorized')],
  ['已經結束', () => t('secret_ask.err_ended')],
  ['bad_cipher', () => t('secret_ask.err_bad_cipher')],
]
// 錯誤字串 → 中文：照對照表找第一個出現在字串裡的代碼，都沒有就給預設句。term-ask.mjs 也用這個，各帶自己的對照表
export function makeErrorText(table) {
  return e => {
    const s = isSignedOut(e) ? 'unauthorized' : String(e?.message ?? e ?? '')
    for (const [k, say] of table) if (s.includes(k)) return typeof say === 'function' ? say() : say
    return t('secret_ask.send_failed')
  }
}
export const errorText = makeErrorText(ERR)

// 登入網址（#628）：請求可以附一個官方登入頁的網址，讓本人在手機上打開、授權、把授權碼貼回。
// 不信 Rust 端或後台回來的內容，這裡再驗一次（與 Rust 的 secret_remote/link.rs、資料庫約束、Edge Function 同一條規則）：
// 只收 https；主機是 LOGIN_HOSTS 的網域本身或其子網域、或 LOGIN_EXACT_HOSTS 的主機本身（#933）；埠只能 443；不能帶帳號密碼；整串只許可見 ASCII 且沒有反斜線。
// 清單的唯一來源是 supabase/functions/_shared/login_domains.json（suffix／exact），這裡的兩份由一致性測試比對
export const LOGIN_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com']
export const LOGIN_EXACT_HOSTS = ['auth.openai.com', 'accounts.x.ai']
export function loginLinkHost(url) {
  if (typeof url !== 'string' || url.length < 12 || url.length > 2048) return null
  if (!url.startsWith('https://')) return null
  for (let i = 0; i < url.length; i++) { const c = url.charCodeAt(i); if (c < 0x21 || c > 0x7e || c === 0x5c) return null }
  const rest = url.slice('https://'.length)
  const end = rest.search(/[/?#]/)
  const authority = end < 0 ? rest : rest.slice(0, end)
  if (!authority || authority.includes('@')) return null
  let host = authority
  const colon = authority.indexOf(':')
  if (colon >= 0) { if (authority.slice(colon + 1) !== '443') return null; host = authority.slice(0, colon) }
  if (!/^[a-z0-9.-]+$/.test(host)) return null
  const ok = LOGIN_EXACT_HOSTS.includes(host) || LOGIN_HOSTS.some(h => host === h || (host.endsWith('.' + h) && !host.startsWith('.') && !host.slice(0, -h.length).includes('..')))
  return ok ? host : null
}

// Rust 端已清理過文字；這裡只收需要的欄位與型別，其餘丟掉。
// 有附網址但不是官方登入網域：整筆不顯示（寧可不顯示，也不讓本人點到不明網址）
export function normalizeList(raw) {
  const list = Array.isArray(raw?.requests) ? raw.requests : []
  return list
    .filter(r => r && typeof r.id === 'string' && typeof r.fingerprint === 'string')
    .filter(r => r.link == null || loginLinkHost(r.link) !== null)
    .map(r => ({
      id: r.id,
      nodeName: String(r.node_name ?? ''),
      program: String(r.program ?? ''),
      purpose: String(r.purpose ?? ''),
      fingerprint: r.fingerprint,
      // 打開登入頁的網址與畫面上顯示的網域（只顯示網域，網址的其他部分不顯示）
      link: r.link == null ? '' : r.link,
      linkHost: r.link == null ? '' : loginLinkHost(r.link),
      secondsLeft: Number.isFinite(r.seconds_left) ? Math.max(0, Math.floor(r.seconds_left)) : 0,
    }))
    .filter(r => r.secondsLeft > 0)
}

// 下一筆要問本人的：跳過「先不處理」的
export const nextToAsk = (list, dismissed) => list.find(r => !dismissed.has(r.id)) ?? null

export function countdownText(sec) {
  const s = Math.max(0, Math.floor(sec))
  return t('secret_ask.left', { time: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })
}

// 密碼不能是空的、不能超過上限（以位元組算，與 Rust 端同一條）
export function secretError(s) {
  if (!s) return t('secret_ask.need_password')
  if (new TextEncoder().encode(s).length > SECRET_MAX_BYTES) return t('secret_ask.too_long', { max: SECRET_MAX_BYTES })
  return ''
}

// 畫面上的標題與提示（全中文）
export const TEXT = {
  get title() { return t('secret_ask.title') },
  get lead() { return t('secret_ask.lead') },
  get deviceLabel() { return t('secret_ask.device_label') },
  get programLabel() { return t('secret_ask.program_label') },
  get purposeLabel() { return t('secret_ask.purpose_label') },
  get fpLabel() { return t('secret_ask.fp_label') },
  get fpNote() { return t('secret_ask.fp_note') },
  get linkLabel() { return t('secret_ask.link_label') },
  get openLink() { return t('secret_ask.open_link') },
  get openFail() { return t('secret_ask.open_fail') },
  get linkLead() { return t('secret_ask.link_lead') },
  get codeLabel() { return t('secret_ask.code_label') },
  get inputLabel() { return t('secret_ask.input_label') },
  get ok() { return t('common.send') },
  get deny() { return t('secret_ask.deny') },
  get later() { return t('secret_ask.later') },
}
