import { t } from '../i18n/t.mjs'
import { PI_EFFORTS } from './model-choices.mjs'
import { cleanPiModels } from './pi-models.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'
import { PI_MODEL_HINT, parsePiModel, piModelWire } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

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
  const code = String(model ?? '').trim(), at = parsePiModel(code)
  const mine = models.find(m => m.id === at?.provider && m.versions.some(v => v.label === at.model))
  const levels = mine?.versions.find(v => v.label === at.model).efforts ?? []
  const now = mine ? { model: mine.id, version: at.model, name: '' } : { model: '', version: '', name: code }
  return {
    models, names: { model: t('model.provider'), version: t('model.model') }, effortNote: t('model.pi_effort_note'), modelNote: note,
    now: { ...now, effort: levels.some(e => e.id === effort) ? effort : '' }, effect: t('model.pi_effect'), busy: '',
    ...(models.length ? {} : { typed: { placeholder: t('model.pi_example'), problem: v => (piModelWire(v) ? '' : PI_MODEL_HINT) } }),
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
        read(friend, force).catch(e => { console.info('[ASN] pi model list unreadable', e?.message ?? e); return [] }),
        run(api, friend, 'info', {}, { cancelled: () => signal?.aborted === true }),
      ])
      const list = cleanPiModels(raw)
      const result = info?.phase === 'done' ? info.result : null
      const thinking = result != null && Object.hasOwn(result, 'effort')
      const told = !list.length || raw.some(m => m?.thinking != null)
      const note = thinking ? (told ? '' : t('model.pi_thinking_unknown')) : result ? t('model.pi_old_extension') : ''
      const choices = piChoices(list, { model: result?.model ?? friend.model, effort: result?.effort, thinking, note })
      return { state: 'ready', reason: choices.typed ? t('model.pi_no_list') : result ? '' : t('model.pi_unread'), choices }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, effort } }),
  }
}
