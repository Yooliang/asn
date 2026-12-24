import { t } from '../i18n/t.mjs'
import { makeUsageApi } from '../core/tauri.mjs'
import { usageErrorText } from '../notice/plain-errors.mjs'
import { formatTokenCount } from '../usage/usage-format.mjs'

export const USAGE_NOTE = '依這台電腦上 Claude Code 的對話記錄估算，不是帳單，也不是訂閱方案的剩餘額度；只在本機計算，不會上傳。'

export function fmtCost(usd) {
  const v = Number.isFinite(usd) ? Math.max(0, usd) : 0
  if (v === 0) return '$0'
  return v < 0.01 ? '< $0.01' : `$${v.toFixed(2)}`
}
const totalTokens = t => (t.input || 0) + (t.output || 0) + (t.cacheWrite || 0) + (t.cacheRead || 0)

// 一格（今天、近 7 天…）要顯示的文字
export function periodView(p) {
  const v = p ?? {}
  return {
    key: v.key, label: v.label,
    cost: fmtCost(v.costUsd), tokens: formatTokenCount(totalTokens(v)), messages: v.messages || 0,
    detail: t('claude_usage.detail', { input: formatTokenCount(v.input || 0), output: formatTokenCount(v.output || 0), cache_write: formatTokenCount(v.cacheWrite || 0), cache_read: formatTokenCount(v.cacheRead || 0) }),
    models: (v.models ?? []).map(m => ({
      model: m.model, priced: m.priced !== false,
      cost: m.priced === false ? t('claude_usage.no_price') : fmtCost(m.costUsd), tokens: formatTokenCount(totalTokens(m)), messages: m.messages || 0,
    })),
  }
}

// 後端回來的統計 → 畫面資料（缺欄位不丟錯）
export function usageView(s) {
  if (!s) return null
  const periods = (s.periods ?? []).map(periodView)
  const unpriced = s.unpricedModels ?? []
  return {
    periods,
    empty: !s.rootsFound ? t('claude_usage.no_folder') : (periods.every(p => !p.messages) ? t('claude_usage.nothing_yet') : ''),
    unpriced: unpriced.length ? t('claude_usage.unpriced', { models: unpriced.join(t('common.list_separator')) }) : '',
    priceLine: s.priceDate ? t('claude_usage.price_line', { date: s.priceDate }) : '',
    files: s.files || 0,
  }
}

export function createUsageUi({ invoke, reactive, now = () => new Date() }) {
  const api = makeUsageApi(invoke)
  const state = reactive({ loading: false, error: '', data: null, updated: '' })
  const refresh = async () => {
    if (state.loading) return
    state.loading = true
    try {
      // getTimezoneOffset：UTC 減本機的分鐘數，Rust 端用它切「今天」「本月」
      const s = await api.summary(now().getTimezoneOffset())
      state.data = usageView(s)
      state.error = ''
      const d = now()
      state.updated = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    } catch (e) {
      state.error = usageErrorText(e)   // 原文由出口寫進 ui.log，畫面只給白話
    } finally {
      state.loading = false
    }
  }
  return { state, refresh }
}
