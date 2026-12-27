// 用量列的資料整理（#2708）：把 friend.usage 轉成畫面要的樣子。純函式，電腦版對話底部與手機版對話底部、抽屜共用這一份，可單測。
// friend.usage 的契約（後台來的原始欄位由 roster.mjs 的 usageOf 轉進來）：
//   { has, keptOld（本機重算沒讀到舊對話檔、沿用存值）, account: { vendor, email } | null, ctxPct, compact, compactLimit, tokens: { total, here, before, sub, cacheRead } | null,
//     ageSec（後台算好的「距今幾秒」，不用這台電腦的時鐘）, device, calc: 'idle' | 'running' | 'failed', calcError,
//     firstAt（有用量記錄的第一天）, sinceAt（最後一次按重新起算）, sinceTotal（起算後的量）：毫秒或數字，沒有就是 null（舊後台沒帶也當 null）（#2731） }
// 帳號信箱不由後台的用量帶：呼叫端從既有的帳號對照查出來，用 account 參數傳進來（沒有就不顯示，不寫死）。
// 規則（議題 #2708，不在這裡改；唯獨壓縮次數的琥珀色已和議題字面不同：議題寫「到 N 次」，#2709 併入後改成「到了自動交接的輪」，#2728 再加上用量條件，以 isCompactHot 為準）：內容用量長條 70% 以下綠、70～79% 黃、80% 以上紅，數字照寫；壓縮次數「到了自動交接的輪」換琥珀色底（有用量讀數：輪數＝已壓縮次數＋1 ≥ 設定的 N 而且用量 ≥ 80%；沒讀數：已壓縮次數 ≥ N；與自動交接同一個規則，見 isCompactHot；手機抽屜的「請交接」是同一個旗標）；
// 累積 token 以「N 萬」「N 億」顯示（寫法在 usage-format.mjs）；超過暫定 30 分鐘沒更新只在累積圖示角落加小黃點、明細裡「校準數字」旁寫資料多舊；沒有用量資料（Codex、Gemini）不放空欄位、不放 0。
// #2731：「重新起算」（起算點存在後台）與「校準數字」（原名「重新計算」，請夥伴所在的電腦重讀對話記錄）是兩顆鈕；起算相關的畫面資料在 usage-since-view.mjs，操作的狀態機在 usage-since.mjs。

import { USAGE_RECALC_TEXT, usageRecalcErrorText } from '../notice/plain-errors.mjs'
import { CONTEXT_SHOW_PCT, CONTEXT_WARN_PCT, isCompactHot, pctOf } from '../account/context-usage.mjs'   // pctOf：後台給的百分比（0～100 的有限數字才算，其餘當沒有）全專案只有這一份
import { countOf, formatTokenCount } from './usage-format.mjs'
import { t } from '../i18n/t.mjs'
import { sinceBar, sincePoint, sinceRows, sinceViewOf } from './usage-since-view.mjs'
import { trimmed as nameOf } from '../core/value.mjs'
import { ADVANCED_TEXT } from '../settings/advanced.mjs'

import { USAGE_STALE_MS } from '../core/freshness.mjs'
export { USAGE_STALE_MS } from '../core/freshness.mjs'

export { compactRound, isCompactHot } from '../account/context-usage.mjs'

// 畫面上的字（電腦與手機同一份）。條上只放圖示和數字，這些說明字只出現在停住提示（title）、明細浮層與手機抽屜
export const USAGE_TEXT = Object.freeze({
  none: '無用量資料',
  sheetTitle: '用量',
  tokenTitle: '累積 token',
  tokenDialog: '累積 token 明細',
  total: '這位夥伴合計',
  here: '本視窗',
  before: '之前的視窗',
  cache: n => `快取讀取 ${n}`,
  acctUnknown: '帳號不明',
  recalc: '校準數字',
  recalcBusy: '計算中…',
  recalcTip: '請夥伴所在的電腦重讀對話記錄、重新加總，不動起算點',
  ctxTip: pct => `已用 ${pct}%`,
  compactTip: n => `已壓縮 ${n} 次`,
  compactUnknown: '壓縮次數目前不明',
  compactHot: n => `已壓縮 ${n} 次，請交接`,
  tokensTip: '累積 token：新送出的內容（含寫入快取）加模型回答的總量，不含快取讀取',
  ctxTitle: '內容用量', compactTitle: '壓縮次數',
  ctxLine: (used, limit) => `已用 ${used}／${limit}`, ctxLinePct: pct => `已用掉上限的 ${pct}%`, ctxNone: '目前讀不到這個視窗的內容用量', ctxUsedOnly: used => t('usage.used_only', { used }), ctxUsedOnlyTip: used => t('usage.used_only_tip', { used }),
  ctxTipLines: ['內容用量：此刻這個視窗的對話佔了多少。上限是這個視窗會自動壓縮的大小，滿了會被壓縮，壓縮後會掉下來。', '70% 以下寬裕　70～79% 快滿了　80% 以上快要壓縮了', '和下面的「本視窗」不同：內容用量是此刻佔住的大小，會升降；本視窗累積 token 是這個視窗整段期間送出與回答的總量，只增不減。'],
  get ctxTipUsedOnly() { return [t('usage.used_only_about')] },
  compactLine: (n, limit, remain) => limit === null ? `已壓縮 ${n} 次・自動交接未開啟` : `已壓縮 ${n} 次・設定 ${limit} 次交接・${remain > 0 ? `還差 ${remain} 次` : '已到交接輪'}`,
  compactTipLines: limit => ['壓縮：內容快滿時，模型把前面的對話整理成摘要再繼續，舊對話的細節會變少。數字是這個視窗已壓縮幾次。', limit === null ? `自動交接沒有開，或這位夥伴的電腦版本較舊；要開，到那台電腦的 設定 → 進階設定 → Claude，打開「${ADVANCED_TEXT.handoff}」裡的「壓縮」。` : `壓縮到第 ${limit} 輪（已壓縮 ${limit - 1} 次）、而且內容用量達 80%，就會請夥伴交接給新的視窗。`],
  tokensTipLines: hasCache => [`累積 token：這個視窗整段期間新送出的內容${hasCache ? '（含寫入快取）' : ''}加模型回答的總量，只增不減${hasCache ? '，不含快取讀取' : ''}；和上面的內容用量（此刻佔住的大小）不同。`, ...(hasCache ? ['快取讀取：每次對話重複讀回已存內容的快取，數字很大，但不計入累積。'] : []), '本視窗＝現在這個視窗；之前的視窗＝這位夥伴其他視窗的合計。'],
  metaLine: (device, age) => `${device || '不明'}・${age}更新`,
  stale: (age, device) => `資料是 ${age}的${device ? `（${device}）` : ''}，可在明細裡校準`,
  staleNote: (age, device) => `資料是 ${age}的${device ? `（${device}）` : ''}`,
  recalcRemote: '要在這位夥伴所在的電腦上才能校準',
  recalcClosed: USAGE_RECALC_TEXT.closed,
  failNoApi: USAGE_RECALC_TEXT.failNoApi,
  failNoPartner: USAGE_RECALC_TEXT.failNoPartner,
})

/** 內容用量長條的顏色等級：低於 70 綠（ok）、70～79 黃（mid）、80 以上紅（high）；沒有數字回 null */
export function ctxTone(pct) {
  const p = pctOf(pct)
  if (p === null) return null
  return p >= CONTEXT_WARN_PCT ? 'high' : p >= CONTEXT_SHOW_PCT ? 'mid' : 'ok'
}

export function compactRemain(n, limit) { const a = countOf(n), b = countOf(limit); return a === null || !b ? null : Math.max(0, b - 1 - a) }

/** 距離上次更新多久，寫成「N 分鐘前」「N 小時前」「N 天前」 */
export function ageText(ms) {
  const m = Math.max(1, Math.round(ms / 60000))
  if (m < 60) return `${m} 分鐘前`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} 小時前`
  return `${Math.round(h / 24)} 天前`
}

const ageMsOf = sec => (typeof sec === 'number' && Number.isFinite(sec) && sec >= 0 ? sec * 1000 : null)
const ageLabel = ms => (ms === null || ms < 120_000 ? '剛剛' : ageText(ms))
export function ageStep(sec) {
  const ms = ageMsOf(sec)
  return ms !== null && ms > USAGE_STALE_MS ? `stale ${ageLabel(ms)}` : ageLabel(ms)
}

export const calcFailText = usageRecalcErrorText

export function mergeLocalUsage(synced, local) {
  if (!local || typeof local !== 'object' || countOf(local.total) === null) return synced ?? null
  const base = synced && typeof synced === 'object' ? synced : { has: true, account: null, ctxPct: null, device: '', calc: 'idle', calcError: '' }
  const st = base.tokens && typeof base.tokens === 'object' ? base.tokens : null
  const here = countOf(local.here)
  const before = Math.max(countOf(local.before) ?? 0, countOf(st?.before) ?? 0)
  const tokens = { total: Math.max(local.total, (here ?? 0) + before), here, before, sub: countOf(local.sub), cacheRead: countOf(local.cache_read) }
  const customConfig = typeof local.custom_config === 'boolean' ? local.custom_config : typeof base.customConfig === 'boolean' ? base.customConfig : null
  const syncedTotal = countOf(st?.total), since = countOf(base.sinceTotal)
  const sinceTotal = since === null || syncedTotal === null ? since : since + Math.max(0, tokens.total - syncedTotal)
  return { ...base, has: true, tokens, sinceTotal, customConfig, ageSec: countOf(local.age_s) ?? base.ageSec ?? null, keptOld: local.kept_old === true }
}

export function usageView(friend, { staleMs = USAGE_STALE_MS, local = null, account = null, isLocal = true, compactLimit = null, since = null, now = Date.now() } = {}) {
  const u = friend?.usage && typeof friend.usage === 'object' ? friend.usage : null
  const acct = account === false ? null : account?.unknown === true ? { vendor: nameOf(account.vendor), email: USAGE_TEXT.acctUnknown, unknown: true }
    : account && nameOf(account.email) ? { vendor: nameOf(account.vendor), email: nameOf(account.email) } : null
  const pct = pctOf(friend?.contextPct ?? u?.ctxPct)
  const t0 = u?.tokens && typeof u.tokens === 'object' && countOf(u.tokens.total) !== null ? u.tokens : null
  const ctxUsed = countOf(friend?.contextUsed ?? u?.ctxUsed), ctxLimit = countOf(friend?.contextLimit ?? u?.ctxLimit)
  const usedOnly = pct === null && ctxUsed && !ctxLimit ? formatTokenCount(ctxUsed) : ''
  const ctxPresent = pct !== null || usedOnly !== '' || (u !== null && ('ctxPct' in u || 'ctxUsed' in u || 'ctxLimit' in u))
  const compactPresent = u !== null && ('compact' in u || 'compactLimit' in u)
  if (!ctxPresent && !compactPresent && t0 === null && u?.has !== true) return { mode: 'none', account: acct ?? (friend && account !== false ? { vendor: nameOf(friend.engine) || 'unknown', email: USAGE_TEXT.acctUnknown, unknown: true } : null), none: USAGE_TEXT.none, ctx: null, compact: null, tokens: null, ctxDetail: null, compactDetail: null, device: '', calc: 'idle', recalc: null, stale: null, since: null }
  const uu = u ?? { has: true, compact: undefined, compactLimit: undefined, tokens: null, device: '', calc: 'idle', calcError: '', ageSec: null }
  const ctx = usedOnly ? { pct: null, text: USAGE_TEXT.ctxUsedOnly(usedOnly), tone: null, title: USAGE_TEXT.ctxUsedOnlyTip(usedOnly) } : pct === null ? null : { pct, text: `${pct}%`, tone: ctxTone(pct), title: USAGE_TEXT.ctxTip(pct) }
  const ctxDetail = !ctxPresent ? null : { pct, tone: ctxTone(pct), noGauge: usedOnly !== '', line: usedOnly ? USAGE_TEXT.ctxUsedOnly(usedOnly) : pct === null ? USAGE_TEXT.ctxNone : ctxUsed !== null && ctxLimit ? USAGE_TEXT.ctxLine(formatTokenCount(ctxUsed), formatTokenCount(ctxLimit)) : USAGE_TEXT.ctxLinePct(pct), tip: usedOnly ? USAGE_TEXT.ctxTipUsedOnly : USAGE_TEXT.ctxTipLines }
  const engine = String(friend?.engine ?? '').trim().toLowerCase()
  const compactShown = compactPresent && (!engine || engine === 'claude')
  const n = countOf(uu.compact), limit = !compactShown ? null : countOf(uu.compactLimit) ?? countOf(compactLimit)
  const hot = isCompactHot(n, limit, pct)
  const compact = !compactShown ? null : n === null ? { n: null, limit, hot: false, text: '—', title: USAGE_TEXT.compactUnknown } : { n, limit, hot, text: String(n), title: hot ? USAGE_TEXT.compactHot(n) : USAGE_TEXT.compactTip(n) }
  const compactDetail = !compactShown ? null : { n, limit, hot, remain: compactRemain(n, limit), line: n === null ? USAGE_TEXT.compactUnknown : hot ? USAGE_TEXT.compactHot(n) : USAGE_TEXT.compactLine(n, limit, compactRemain(n, limit)), tip: USAGE_TEXT.compactTipLines(limit) }
  const t = t0

  const calc = local?.running ? 'running' : local?.error ? 'failed' : uu.calc === 'running' || uu.calc === 'failed' ? uu.calc : 'idle'
  const failText = calc === 'failed' ? (local?.error ? local.error : calcFailText(uu.calcError)) : ''
  const ageMs = ageMsOf(uu.ageSec)
  const device = nameOf(uu.device)
  const stale = calc !== 'running' && ageMs !== null && ageMs > staleMs ? { age: ageText(ageMs), device, title: USAGE_TEXT.stale(ageText(ageMs), device), note: USAGE_TEXT.staleNote(ageText(ageMs), device) } : null
  const pt = sincePoint(uu)
  const tokens = !t || calc === 'running' ? null : {
    ...sinceBar(pt, t.total), title: USAGE_TEXT.tokensTip,
    rows: sinceRows(t, pt, now, USAGE_TEXT),
    cache: countOf(t.cacheRead) !== null ? USAGE_TEXT.cache(formatTokenCount(t.cacheRead)) : '',
    tipLines: USAGE_TEXT.tokensTipLines(countOf(t.cacheRead) !== null),
    meta: stale ? '' : USAGE_TEXT.metaLine(device, ageLabel(ageMs)),
  }
  const cannot = !isLocal ? USAGE_TEXT.recalcRemote : friend?.status === 'offline' ? USAGE_TEXT.recalcClosed : ''
  let recalc
  if (!t && calc !== 'running') recalc = null
  else   if (calc === 'running') recalc = { disabled: true, busy: true, stale: false, blocked: false, notes: [USAGE_TEXT.recalcBusy], hint: { kind: 'ok', text: USAGE_TEXT.recalcBusy } }
  else if (cannot) recalc = { disabled: true, busy: false, stale: stale !== null, blocked: true, notes: [...(stale ? [stale.note] : []), cannot], hint: { kind: 'ok', text: cannot } }
  else recalc = { disabled: false, busy: false, stale: stale !== null, blocked: false, notes: [stale ? stale.note : USAGE_TEXT.recalcTip], hint: null }
  return { mode: 'data', account: acct, none: '', ctx, compact, tokens, ctxDetail, compactDetail, device, calc, failText, recalc, stale, since: t ? sinceViewOf(pt, since ?? {}, now) : null }
}
