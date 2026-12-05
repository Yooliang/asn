// 校準數字（#2708 原名「重新計算」，#2731 改名）：請夥伴所在的那台電腦重讀對話記錄、重新加總、再同步上去；不動「重新起算」的起算點。電腦與手機共用。
// 真正的命令是 api.usageRecalc(夥伴代號)（稍後接 Tauri）；沒提供就在原處講白話原因，不靜默。原文一律進 log，不上畫面。
import { USAGE_TEXT, calcFailText } from './usage-model.mjs'

/** 跑一次校準數字。回 { ok: true }（命令回了新數字就多帶 usage）或 { ok: false, error: 白話原因 }；不丟錯 */
export async function runRecalc({ api, partnerId, log = (...a) => console.info('[ASN]', ...a) } = {}) {
  if (!partnerId) { log('[用量] 校準數字：夥伴沒有代號'); return { ok: false, error: USAGE_TEXT.failNoPartner } }
  if (typeof api?.usageRecalc !== 'function') { log('[用量] 校準數字：這個畫面還沒有接上命令'); return { ok: false, error: USAGE_TEXT.failNoApi } }
  try {
    const r = await api.usageRecalc(partnerId)
    if (r && r.ok === false) { log('[用量] 校準數字失敗：', String(r.error ?? '')); return { ok: false, error: calcFailText(r.error) } }
    return r && typeof r === 'object' && typeof r.total === 'number' ? { ok: true, usage: r } : { ok: true }
  } catch (e) {
    log('[用量] 校準數字失敗：', typeof e === 'string' ? e : e?.message ?? String(e))
    return { ok: false, error: calcFailText(e) }   // Tauri 丟的是字串，不一定是 Error
  }
}
