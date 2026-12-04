// 重新計算累積 token（#2708）：請夥伴所在的那台電腦重讀對話記錄、重新加總、再同步上去。電腦與手機共用。
// 真正的命令是 api.usageRecalc(夥伴代號)（稍後接 Tauri）；沒提供就在原處講白話原因，不靜默。原文一律進 log，不上畫面。
import { USAGE_TEXT, calcFailText } from './usage-model.mjs'

/** 跑一次重新計算。回 { ok: true } 或 { ok: false, error: 白話原因 }；不丟錯 */
export async function runRecalc({ api, partnerId, log = (...a) => console.info('[ASN]', ...a) } = {}) {
  if (!partnerId) { log('[用量] 重新計算：夥伴沒有代號'); return { ok: false, error: USAGE_TEXT.failNoPartner } }
  if (typeof api?.usageRecalc !== 'function') { log('[用量] 重新計算：這個畫面還沒有接上命令'); return { ok: false, error: USAGE_TEXT.failNoApi } }
  try {
    const r = await api.usageRecalc(partnerId)
    if (r && r.ok === false) { log('[用量] 重新計算失敗：', String(r.error ?? '')); return { ok: false, error: calcFailText(r.error) } }
    return { ok: true }
  } catch (e) {
    log('[用量] 重新計算失敗：', e?.message ?? String(e))
    return { ok: false, error: calcFailText(e?.message) }
  }
}
