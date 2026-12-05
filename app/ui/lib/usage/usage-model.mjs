// 用量列的資料整理（#2708）：把 friend.usage 轉成畫面要的樣子。純函式，電腦版對話底部與手機版對話底部、抽屜共用這一份，可單測。
// friend.usage 的契約（後台來的原始欄位由 roster.mjs 的 usageOf 轉進來）：
//   { has, keptOld（本機重算沒讀到舊對話檔、沿用存值）, account: { vendor, email } | null, ctxPct, compact, compactLimit, tokens: { total, here, before, sub, cacheRead } | null,
//     ageSec（後台算好的「距今幾秒」，不用這台電腦的時鐘）, device, calc: 'idle' | 'running' | 'failed', calcError }
// 帳號信箱不由後台的用量帶：呼叫端從既有的帳號對照查出來，用 account 參數傳進來（沒有就不顯示，不寫死）。
// 規則（議題 #2708，不在這裡改；唯獨壓縮次數的琥珀色已和議題字面不同：議題寫「到 N 次」，#2709 併入後改成「壓縮過 N-1 次起亮」，以 compactRound 為準）：內容用量長條 70% 以下綠、70～89% 黃、90% 以上紅，數字照寫；壓縮次數「到了自動交接的輪」換琥珀色底（輪數＝已壓縮次數＋1 ≥ 設定的 N，與自動交接同一個規則，見 compactRound）；
// 累積 token 以「N 萬」顯示；超過暫定 30 分鐘沒更新只讓重新計算鈕變黃加小黃點；沒有用量資料（Codex、Gemini）不放空欄位、不放 0。

import { fmtTokens as baseTokens } from '../account/usage.mjs'
import { USAGE_RECALC_TEXT, usageRecalcErrorText } from '../notice/plain-errors.mjs'

export const USAGE_STALE_MS = 30 * 60 * 1000   // 暫定 30 分鐘；擁有者說可以調，只改這一個數字
export const CTX_WARN_PCT = 70
export const CTX_DANGER_PCT = 90

/**
 * 輪數＝已壓縮次數＋1：與 Rust 自動交接（bridge/compact.rs 的 round_of、compact/gauge.rs 的 call_ready）同一個規則——
 * 有可信讀數時「輪數 ≥ N 而且用量 ≥ 90%」就叫交接，所以已壓縮 N-1 次就是「第 N 輪」，用量再滿就會交接；設定頁也寫「壓縮過 N-1 次」。
 * Rust 與 JS 是兩個程式，沒辦法共用函式；test/ui/usage-model-2708.test.mjs 會讀 Rust 原始碼確認 round_of 仍是 count＋1，改了那邊這裡就紅。
 */
export const compactRound = count => count + 1

// 畫面上的字（電腦與手機同一份）。條上只放圖示和數字，這些說明字只出現在停住提示（title）、明細浮層與手機抽屜
export const USAGE_TEXT = Object.freeze({
  none: '無用量資料',
  sheetTitle: '用量',
  tokenTitle: '累積 token',
  total: '這位夥伴合計',
  here: '本視窗',
  before: '之前的視窗',
  cache: n => `不含重複讀取的 ${n}`,
  acctUnknown: '帳號不明',
  recalc: '重新計算',
  recalcBusy: '計算中…',
  recalcTip: '請夥伴所在的電腦重新加總，算完會更新',
  ctxTip: pct => `已用 ${pct}%`,
  compactTip: n => `已壓縮 ${n} 次`,
  compactUnknown: '壓縮次數目前不明',
  compactHot: n => `已壓縮 ${n} 次，請交接`,
  tokensTip: '累積 token：新送出的內容加模型回答，不含重複讀取',
  stale: (age, device) => `資料是 ${age}的${device ? `（${device}）` : ''}，按一下重新計算`,
  recalcRemote: '要在這位夥伴所在的電腦上才能重新計算',
  failNoApi: USAGE_RECALC_TEXT.failNoApi,   // 失敗的白話句統一放在 notice/plain-errors.mjs
  failNoPartner: USAGE_RECALC_TEXT.failNoPartner,
})

/** 後台給的百分比：0～100 的有限數字才算，其餘一律當沒有（null） */
export const pctOf = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null)
const countOf = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)
const withCommas = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** 內容用量長條的顏色等級：低於 70 綠（ok）、70～89 黃（mid）、90 以上紅（high）；沒有數字回 null */
export function ctxTone(pct) {
  const p = pctOf(pct)
  if (p === null) return null
  return p >= CTX_DANGER_PCT ? 'high' : p >= CTX_WARN_PCT ? 'mid' : 'ok'
}

/** token 數字：沿用帳號用量頁現成的 fmtTokens（不足十萬照原數加千分位、十萬以上「N.N 萬」、上億「N.NN 億」），條上只拿掉多餘的「.0」並替萬位加千分位（1,680,000 → 168 萬）。沒有數字回空字串 */
export function fmtTokens(n) {
  if (countOf(n) === null) return ''
  return baseTokens(n).replace(/^(\d+)\.0 /, '$1 ').replace(/^(\d{4,})(\.\d)? /, (_, a, b = '') => `${withCommas(a)}${b} `)
}

/** 距離上次更新多久，寫成「N 分鐘前」「N 小時前」「N 天前」 */
export function ageText(ms) {
  const m = Math.max(1, Math.round(ms / 60000))
  if (m < 60) return `${m} 分鐘前`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} 小時前`
  return `${Math.round(h / 24)} 天前`
}

/** 重新計算失敗的原文 → 給人看的一句話（集中在 notice/plain-errors.mjs）；原文由呼叫端寫進記錄，不上畫面 */
export const calcFailText = usageRecalcErrorText
export { USAGE_RECALC_TEXT }

/**
 * 本機夥伴的用量（Tauri 命令 usage_get／usage_recalc 回的 { total, here, before, sub, cache_read, age_s, kept_old }）蓋過後台同步來的數字。
 * 本機只看得到本機的視窗：夥伴換過電腦時，本機合計會比實際小。所以只蓋 here、sub、cache_read、距今秒數與 kept_old；
 * before 取本機與後台較大的那個，合計＝here＋before（不小於本機自己的合計）。
 * 後台那份的壓縮次數、裝置名照留；本機沒有（null）就原樣用後台那份。後台也沒有、本機有時，補成一份只有 token 的用量。純函式，不改傳入的物件。
 */
export function mergeLocalUsage(synced, local) {
  if (!local || typeof local !== 'object' || countOf(local.total) === null) return synced ?? null
  const base = synced && typeof synced === 'object' ? synced : { has: true, account: null, ctxPct: null, compact: null, compactLimit: null, device: '', calc: 'idle', calcError: '' }
  const st = base.tokens && typeof base.tokens === 'object' ? base.tokens : null
  // 本視窗以本機為準（比後台新）；之前的視窗取本機與後台較大者（夥伴換過電腦時後台才完整）；合計＝兩者相加，且不小於本機自己算的合計
  const here = countOf(local.here)
  const before = Math.max(countOf(local.before) ?? 0, countOf(st?.before) ?? 0)
  const tokens = { total: Math.max(local.total, (here ?? 0) + before), here, before, sub: countOf(local.sub), cacheRead: countOf(local.cache_read) }
  const customConfig = typeof local.custom_config === 'boolean' ? local.custom_config : null   // 本機視窗是否用自訂設定資料夾；缺或非布林＝不明
  return { ...base, has: true, tokens, customConfig, ageSec: countOf(local.age_s) ?? base.ageSec ?? null, keptOld: local.kept_old === true }
}

const nameOf = v => (typeof v === 'string' ? v.trim() : '')

/**
 * 一位夥伴的用量列要畫什麼。
 * friend：名單上的夥伴（要有 usage、contextPct；沒有 usage ＝ 舊後台或沒有資料 → 走「無用量資料」）。
 * local：{ running, error } 這支畫面自己剛按了重新計算的狀態，優先於後台給的 calc。
 * account：{ vendor, email } 從既有帳號對照查到的目前帳號，查不到就不給。
 * isLocal：這位夥伴是不是在這台電腦上；重新計算只算夥伴所在那台，不在這台就變灰並說明。
 */
export function usageView(friend, { staleMs = USAGE_STALE_MS, local = null, account = null, isLocal = true, compactLimit = null } = {}) {
  const u = friend?.usage && typeof friend.usage === 'object' ? friend.usage : null
  const acct = account?.unknown === true ? { vendor: nameOf(account.vendor), email: USAGE_TEXT.acctUnknown, unknown: true }
    : account && nameOf(account.email) ? { vendor: nameOf(account.vendor), email: nameOf(account.email) } : null
  const claude = !friend?.engine || friend.engine === 'claude'   // Codex、Gemini 等一律沒有用量資料
  // 沒有用量資料那一列也要有帳號那一格：放不出來就寫「帳號不明」（Codex 等用終端機圖示），右側的欄位位置才跟其他列一樣
  if (!u || u.has !== true || !claude) return { mode: 'none', account: acct ?? (friend ? { vendor: nameOf(friend.engine) || 'unknown', email: USAGE_TEXT.acctUnknown, unknown: true } : null), none: USAGE_TEXT.none, ctx: null, compact: null, tokens: null, calc: 'idle', recalc: null, stale: null }

  const pct = pctOf(friend.contextPct ?? u.ctxPct)
  const ctx = pct === null ? null : { pct, text: `${pct}%`, tone: ctxTone(pct), title: USAGE_TEXT.ctxTip(pct) }
  const n = countOf(u.compact), limit = countOf(u.compactLimit) ?? countOf(compactLimit)   // 後台不帶交接次數：用呼叫端從本機設定讀來的；都沒有就不亮琥珀
  const hot = n !== null && limit !== null && limit > 0 && compactRound(n) >= limit   // 到了自動交接的輪（已壓縮 N-1 次起），不是等到壓縮 N 次
  // 次數不明（後台沒帶、本機也沒有）畫「—」，不能放 0：0 會讓人以為沒壓縮過
  const compact = n === null ? { n: null, limit, hot: false, text: '—', title: USAGE_TEXT.compactUnknown } : { n, limit, hot, text: String(n), title: hot ? USAGE_TEXT.compactHot(n) : USAGE_TEXT.compactTip(n) }
  const t = u.tokens && typeof u.tokens === 'object' && countOf(u.tokens.total) !== null ? u.tokens : null

  const calc = local?.running ? 'running' : local?.error ? 'failed' : u.calc === 'running' || u.calc === 'failed' ? u.calc : 'idle'
  const failText = calc === 'failed' ? (local?.error ? local.error : calcFailText(u.calcError)) : ''
  const ageMs = typeof u.ageSec === 'number' && Number.isFinite(u.ageSec) && u.ageSec >= 0 ? u.ageSec * 1000 : null
  const device = nameOf(u.device)
  const stale = calc !== 'running' && ageMs !== null && ageMs > staleMs ? { age: ageText(ageMs), device, title: USAGE_TEXT.stale(ageText(ageMs), device) } : null
  const tokens = !t || calc === 'running' ? null : {
    text: fmtTokens(t.total), title: USAGE_TEXT.tokensTip,
    rows: [
      { key: 'total', label: USAGE_TEXT.total, value: fmtTokens(t.total) },
      ...(countOf(t.here) !== null ? [{ key: 'here', label: USAGE_TEXT.here, value: fmtTokens(t.here), sub: true }] : []),
      ...(countOf(t.before) !== null ? [{ key: 'before', label: USAGE_TEXT.before, value: fmtTokens(t.before), sub: true }] : []),
    ],
    cache: countOf(t.cacheRead) !== null ? USAGE_TEXT.cache(fmtTokens(t.cacheRead)) : '',
  }
  // hint＝按一下變灰的鈕要說的那一句（走結果提示；手機抽屜裡非本機也留同一句）：計算中是進度、不在這台是這一版的限制，都不是出錯，一律用一般提示色（ok）；紅邊（fail）只留給真的失敗
  let recalc
  if (calc === 'running') recalc = { disabled: true, busy: true, stale: false, blocked: false, title: USAGE_TEXT.recalcBusy, hint: { kind: 'ok', text: USAGE_TEXT.recalcBusy } }
  else if (!isLocal) recalc = { disabled: true, busy: false, stale: stale !== null, blocked: true, title: (stale ? `${stale.title.replace('，按一下重新計算', '')}。` : '') + USAGE_TEXT.recalcRemote, hint: { kind: 'ok', text: USAGE_TEXT.recalcRemote } }
  else recalc = { disabled: false, busy: false, stale: stale !== null, blocked: false, title: stale ? stale.title : USAGE_TEXT.recalcTip, hint: null }
  return { mode: 'data', account: acct, none: '', ctx, compact, tokens, calc, failText, recalc, stale }
}
