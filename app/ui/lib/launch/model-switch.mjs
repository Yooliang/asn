import { t } from '../i18n/t.mjs'
import { claudeChoices } from './model-choices.mjs'
import { noWindowWhy, partnerEngine } from '../partner/partner-ops.mjs'
import { withTimeout } from '../partner/partner-launch-ui.mjs'
import { waitsChoice } from '../notice/ask-box.mjs'
import { MUSE_CODE_ENGINE } from '../partner/partner-vendor.mjs'

export const MODEL_QUERY_TIMEOUT_MS = 2500

export function modelRoute(friend, selfNode) {
  const engine = partnerEngine(friend)
  const worker = engine === 'acp' ? String(friend.engine).toLowerCase() : ''
  if (worker === 'gemini' || worker === 'grok') return worker
  if (worker === MUSE_CODE_ENGINE) return 'muse'
  if (engine === 'pi') return 'pi'
  if (engine !== 'claude') return 'op'
  return friend?.node === selfNode ? 'local' : 'remote'
}

export function modelSwitchBlock(friend, { selfNode, engine }) {
  if (!friend) return '沒有選到夥伴'
  if (friend.pending) return '視窗還在開啟中'
  const why = noWindowWhy(friend)
  if (why) return why
  if (engine !== 'claude') return '這個引擎還不能切換模型'
  if (friend.node !== selfNode) return '視窗在另一台電腦上'
  return ''
}

export function switchState(q) {
  if (!q || !q.ok || !q.canSwitch) return { state: 'none', reason: q?.reason || '找不到這個視窗', choices: null }
  return { state: q.idle ? 'ready' : 'busy', reason: q.idle ? '' : (q.reason || t('model.wait_idle')), choices: claudeChoices(q) }
}

export async function copyManualCommand(dlg) {
  try { await navigator.clipboard.writeText(dlg.manual); dlg.copied = true } catch (e) { console.info('[ASN] 複製失敗', e.message) }
}

export async function submitSwitch(dlg, run, onRecord = null) {
  if (dlg.busy || dlg.done) return
  Object.assign(dlg, { busy: true, error: '', manual: '' })
  const r = await run()
  Object.assign(dlg, r.ok ? { busy: false, done: r.message } : { busy: false, error: r.message, manual: r.manual })
  if (onRecord) onRecord(r)
}

export function bindSwitchAsk(watch, dlg, friend) {
  return watch(() => dlg.open && dlg.busy && waitsChoice(friend()), asking => {
    if (asking) dlg.open = false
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

export function createModelSwitcher({ transport, log = () => {} } = {}) {
  return {
    async query(friend) {
      const partnerId = friend?.partnerId
      const q = partnerId && typeof transport?.modelSwitchQuery === 'function' ? await withTimeout(transport.modelSwitchQuery({ partner_id: partnerId }), MODEL_QUERY_TIMEOUT_MS) : null
      return { ...switchState(q), raw: q, partnerId }
    },
    async run(st, { model, effort, label }) {
      if (!(model || effort) || !st?.partnerId || !st.raw?.pid || !st.raw.sessionId) return resultView({ ok: false, reason: '資料還沒讀齊，請關掉再開一次' })
      try {
        const r = await transport.modelSwitchRun({ partner_id: st.partnerId, pid: st.raw.pid, sessionId: st.raw.sessionId, ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
        return resultView(r, label)
      } catch (e) {
        log(`切換模型失敗：${e?.message ?? e}`)
        return resultView({ ok: false, reason: String(e?.message ?? e) })
      }
    },
  }
}
