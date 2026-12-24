import { PI_EFFORTS } from './model-choices.mjs'
import { OLD_COMPUTER_NOTE } from './model-remote.mjs'
import { cleanPiModels } from './pi-models.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'
import { PI_MODEL_HINT, parsePiModel, piModelWire } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

export const OLD_EXT_NOTE = '這個 pi 的 ASN 擴充還不能換思考強度，更新擴充後就會出現。'
export const NO_THINKING_NOTE = '那台電腦還沒回報哪些模型會思考，所以先不列思考強度。模型照樣可以換。'
export const NO_LIST_NOTE = '讀不到這台 pi 的模型清單，請照 pi 裡的名稱輸入。'
export const skippedNote = n => (n ? `另有 ${n} 個模型的名稱這裡切不了，請到那台電腦的 pi 裡切換。` : '')
const EFFECT = '視窗不會關，對話保留，只影響這段對話。pi 正在工作時會先排隊，做完這一輪就換。'
const NEAREST = '這個型號沒有的檔位，pi 會自動換成它有的。'

export function piProviders(models, thinking) {
  const found = new Map()
  for (const { provider, model, thinking: thinks } of models) {
    const send = `${provider}/${model}`
    if (!piModelWire(send)) continue
    if (!found.has(provider)) found.set(provider, { id: provider, label: provider, versions: [] })
    found.get(provider).versions.push({ label: model, send, efforts: thinking && thinks ? PI_EFFORTS : [] })
  }
  return [...found.values()]
}

export function piChoices(list, { model = '', effort, thinking = false, note = '' }) {
  const models = piProviders(list, thinking)
  const skipped = skippedNote(list.filter(m => !piModelWire(`${m.provider}/${m.model}`)).length)
  const code = String(model ?? '').trim(), at = parsePiModel(code)
  const mine = models.find(m => m.id === at?.provider && m.versions.some(v => v.label === at.model))
  const levels = mine?.versions.find(v => v.label === at.model).efforts ?? []
  const now = mine ? { model: mine.id, version: at.model, name: '' } : { model: '', version: '', name: code }
  return {
    models, names: { model: '提供者', version: '模型' }, effortNote: NEAREST, modelNote: note + skipped, skipped,
    now: { ...now, effort: levels.some(e => e.id === effort) ? effort : '' }, effect: EFFECT, busy: '',
    ...(models.length ? {} : { typed: { placeholder: '例如 anthropic/claude-sonnet-5', problem: v => (piModelWire(v) ? '' : PI_MODEL_HINT) } }),
  }
}

export function createPiSwitcher({ api, selfNode, run = runPartnerOp }) {
  const read = async (friend, force) => {
    if (friend.node === selfNode && typeof api.piModels === 'function') return api.piModels(force)
    return machinesByNode(await api.launchers())[friend.node]?.launcher?.pi_models
  }
  return {
    async query(friend, { signal, force = false } = {}) {
      const [raw, info] = await Promise.all([
        read(friend, force).catch(e => { console.info('[ASN] 讀 pi 模型清單失敗', e?.message ?? e); return [] }),
        run(api, friend, 'info', {}, { cancelled: () => signal?.aborted === true }),
      ])
      const list = cleanPiModels(raw)
      const result = info?.phase === 'done' ? info.result : null
      const thinking = result != null && Object.hasOwn(result, 'effort')
      const told = !list.length || raw.some(m => m?.thinking != null)
      const note = thinking ? (told ? '' : NO_THINKING_NOTE) : result ? OLD_EXT_NOTE : OLD_COMPUTER_NOTE
      const choices = piChoices(list, { model: result?.model ?? friend.model, effort: result?.effort, thinking, note })
      return { state: 'ready', reason: choices.typed ? choices.skipped || NO_LIST_NOTE : '', choices }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, effort } }),
  }
}
