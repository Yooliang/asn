// 對話中切換模型（名單右鍵「切換模型 ▸」與之後的對話上方功能列 #40 共用）。
// 只放純邏輯與一個小控制器，不碰 Vue、不碰 DOM；後端指令在 src-tauri/src/launch/switch.rs。
import { CLAUDE_ALIAS_MODELS, switchModelsFor } from './model-catalog.mjs'
import { BG_NO_WINDOW_TEXT, partnerEngine } from '../partner/partner-ops.mjs'
import { withTimeout } from '../partner/partner-launch-ui.mjs'
import { waitsChoice } from '../notice/ask-box.mjs'

export const MODEL_QUERY_TIMEOUT_MS = 2500
export const MODEL_SWITCHING_TEXT = '正在切換…（舊視窗關掉、新視窗開好大約要十幾秒）'
export const MODEL_SWITCHING_PLUGIN_TEXT = '正在切換…（不會關掉視窗，直接在原本的視窗裡切換）'

export function modelFamily(raw, models = CLAUDE_ALIAS_MODELS) {
  const s = String(raw ?? '').toLowerCase()
  return models.find(m => s.includes(m.family))?.family ?? null
}

/** 顯示用的目前模型名稱：沒指定＝「預設」；認得的用目錄裡的名稱；認不得原樣顯示。 */
export function currentModelLabel(raw, models = CLAUDE_ALIAS_MODELS) {
  if (raw == null || raw === '') return '預設'
  const fam = modelFamily(raw, models)
  return models.find(m => m.family === fam)?.label ?? String(raw)
}

/** 這個名單上的人，能不能出現「切換模型」：只有本機的 Claude 視窗（雲端代理、其他設備、Codex 等不適用）。 */
export function canOfferModelSwitch(friend, { selfNode, engine }) {
  return !modelSwitchBlock(friend, { selfNode, engine })
}

/** 「切換模型」為什麼不能用（能用回空字串）：選單固定顯示這一項，不能用時把原因寫在項目下面。判斷與 canOfferModelSwitch 完全相同。 */
export function modelSwitchBlock(friend, { selfNode, engine }) {
  if (!friend) return '沒有選到夥伴'
  if (friend.pending) return '視窗還在開啟中'
  // 名單上 ACP 工作者的 engine 是 gemini／grok 等，要用 partnerEngine 判斷；它們的切換模型走夥伴管理（actionbar.mjs 的 modelViaPartnerOp）
  if (partnerEngine(friend) === 'acp') return BG_NO_WINDOW_TEXT
  if (engine !== 'claude') return '這個引擎還不能切換模型'
  if (friend.node !== selfNode) return '視窗在另一台電腦上'
  return ''
}

/**
 * 把後端的查詢結果整理成選單要的樣子。
 * state：none（切不了）／ready（可選）／busy（對話進行中，列出但停用）
 */
export function modelMenuState(q, models = CLAUDE_ALIAS_MODELS) {
  if (!q || !q.ok || !q.canSwitch) {
    return { state: 'none', reason: q?.reason || '找不到這個視窗', current: '', items: [] }
  }
  const fam = modelFamily(q.model, models)
  const idle = Boolean(q.idle)
  return {
    state: idle ? 'ready' : 'busy',
    reason: idle ? '' : (q.reason || '對話進行中，等它閒置再切換'),
    current: currentModelLabel(q.model, models),
    items: models.map(m => ({ id: m.id, label: m.label, checked: m.family === fam, disabled: !idle })),
  }
}

export function confirmText(name, currentLabel, targetLabel, { ownWindow = false, viaPlugin = false } = {}) {
  if (viaPlugin) return { title: '切換模型', lead: `要把「${name}」從 ${currentLabel} 切換成 ${targetLabel} 嗎？`, points: ['不會關掉視窗，直接在這個視窗裡切換。', '對話內容會接續，名字與工作資料夾不變。'], busy: MODEL_SWITCHING_PLUGIN_TEXT, ok: '切換', cancel: '取消' }
  return {
    title: '切換模型',
    lead: `要把「${name}」從 ${currentLabel} 切換成 ${targetLabel} 嗎？`,
    points: [
      '會關掉原本的視窗，再開一個新的。',
      '這個視窗裡正在打的字會不見。',
      '對話內容會接續，名字與工作資料夾不變。',
      ...(ownWindow ? ['這是你自己開的視窗：原本的終端機分頁會留下，可以自己關掉；新視窗開在另一個分頁或視窗。'] : []),
    ],
    busy: MODEL_SWITCHING_TEXT,
    ok: '關掉並切換',
    cancel: '取消',
  }
}

/** 確認框的「複製指令」（切換失敗時給的手動指令；名單右鍵與功能列共用）：dlg 要有 manual、copied；複製成功才標已複製，失敗只寫一行 log。到呼叫時才用 navigator.clipboard。 */
export async function copyManualCommand(dlg) {
  try { await navigator.clipboard.writeText(dlg.manual); dlg.copied = true } catch (e) { console.info('[ASN] 複製失敗', e.message) }
}

export async function submitSwitch(dlg, run, onRecord = null) {
  if (dlg.busy || dlg.done) return
  const turn = Symbol('switch')
  Object.assign(dlg, { busy: true, error: '', manual: '', turn })
  const r = await run()
  if (dlg.turn === turn) Object.assign(dlg, r.ok ? { busy: false, done: r.message } : { busy: false, error: r.message, manual: r.manual })
  if (onRecord) onRecord(r)
}

export function bindSwitchAsk(watch, dlg, friend) {
  return watch(() => dlg.open && dlg.busy && waitsChoice(friend()), asking => {
    if (asking) Object.assign(dlg, { open: false, turn: null })
  })
}

export function modelRecord(name, r) {
  const n = String(name ?? '').trim()
  const text = r?.ok ? r.message : `沒有成功：${r?.message || '切換失敗'}`
  return { op: 'model', text: n ? `${n}：${text}` : text, tone: r?.ok ? 'ok' : 'fail', key: 'op', look: 'event' }
}

/** 後端回報整理成一句話與（失敗時）可複製的手動指令。 */
export function resultView(r, targetLabel = '') {
  if (r?.ok) return { ok: true, message: targetLabel ? `已切換為 ${targetLabel}` : '已切換', manual: '' }
  const reason = r?.reason || '切換失敗'
  return { ok: false, message: reason, manual: r?.manual || '', closed: Boolean(r?.closed) }
}


/**
 * 控制器：transport 要有 modelSwitchQuery(req)、modelSwitchRun(req)。
 * 名單右鍵與功能列各自 new 一個或共用一個都行；沒有內部狀態，狀態由呼叫端（Vue ref）持有。
 */
// 清單讀 switchModelsFor('claude')：跟開新夥伴選型號同一份（#539 之四）
export function createModelSwitcher({ transport, models = switchModelsFor('claude'), log = () => {} } = {}) {
  return {
    models,
    /** → modelMenuState 的結果加上 raw 與 partnerId；後台只認夥伴代號（#2900）。查詢逾時或出錯、名單沒帶代號一律當作切不了（reason 說明）。 */
    async query(partnerId) {
      const q = partnerId && typeof transport?.modelSwitchQuery === 'function' ? await withTimeout(transport.modelSwitchQuery({ partner_id: partnerId }), MODEL_QUERY_TIMEOUT_MS) : null
      const st = modelMenuState(q, models)
      return { ...st, raw: q, partnerId }
    },
    /** 呼叫端應先讓使用者確認過。對象就是查詢時那一位（st 自己帶著代號，後台會核對 pid）。→ resultView */
    async run(st, modelId) {
      const m = models.find(x => x.id === modelId)
      if (!m || !st?.partnerId || !st.raw?.pid || !st.raw.sessionId) return resultView({ ok: false, reason: '資料還沒讀齊，請關掉選單再開一次' })
      try {
        const r = await transport.modelSwitchRun({ partner_id: st.partnerId, pid: st.raw.pid, sessionId: st.raw.sessionId, model: m.id })
        return resultView(r, m.label)
      } catch (e) {
        log(`切換模型失敗：${e?.message ?? e}`)
        return resultView({ ok: false, reason: String(e?.message ?? e) })
      }
    },
  }
}
