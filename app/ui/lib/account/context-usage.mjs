import { t } from '../i18n/t.mjs'
// Claude 視窗的上下文用量：名單上的小字提示與「快要壓縮了」提醒。純函式，可單測。
// 資料來源：外掛狀態檔的 context.percent → 內建收發室回報名單的 context_pct（0～100 整數，沒有就不帶）。

export const CONTEXT_SHOW_PCT = 70   // 達到這個百分比，名單上才顯示小字；也是用量長條變黃的門檻（usage-model.mjs 直接用它）
// 達到這個百分比，小字變紅，並跳一次提醒；也是用量長條變紅、「到了自動交接」的門檻（usage-model.mjs 直接用它）。
// 百分比＝已用 token ÷ 這個視窗的壓縮窗（Rust 端算好才送來，見 compact_window）；與 Rust compact.rs 的 CONTEXT_CALL_PCT 同一個數字，測試讀 Rust 原始碼對照
export const CONTEXT_WARN_PCT = 80

/** 後台給的 context_pct → 0～100 整數；不是有限數字、超出範圍一律當沒有（null） */
export function pctOf(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null
}

/** 名單項目旁的小字：{ text, danger }；用量不到 70％或沒有資料＝null */
export function contextLabel(friend) {
  const p = pctOf(friend?.contextPct)
  if (p === null || p < CONTEXT_SHOW_PCT) return null
  return { text: t('context_used.percent', { percent: p }), danger: p >= CONTEXT_WARN_PCT }
}

export const compactRound = count => count + 1

export function isCompactHot(count, limit, pct) {
  if (count === null || limit === null || !(limit > 0)) return false
  return pct === null ? count >= limit : compactRound(count) >= limit && pct >= CONTEXT_WARN_PCT
}

function alertDue(usage, pct) {
  const count = usage?.compact ?? null, limit = usage?.compactLimit ?? null
  return limit > 0 && count !== null ? isCompactHot(count, limit, pct) : pct >= CONTEXT_WARN_PCT
}

export function handoverDue(friend) {
  const p = pctOf(friend?.contextPct)
  return p !== null && friend?.status !== 'offline' && friend?.room !== true && alertDue(friend.usage, p)
}

export function createContextWatch() {
  const alerted = new Map()
  let seeded = false
  return {
    update(friends) {
      const out = []
      for (const f of Array.isArray(friends) ? friends : []) {
        const id = f?.id
        const p = pctOf(f?.contextPct)
        if (typeof id !== 'string' || p === null) continue
        const due = alertDue(f.usage, p)
        if (due && !alerted.get(id) && seeded) out.push({ id, pct: p })
        alerted.set(id, due)
      }
      seeded = true
      return out
    },
  }
}
