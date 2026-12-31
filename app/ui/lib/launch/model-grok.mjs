import { t } from '../i18n/t.mjs'
import { createListSwitcher, createTypedSwitcher } from './model-list.mjs'
import { effortLabel } from './model-choices.mjs'
import { ACP_MODEL_HINT, ACP_MODEL_RE } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

const EFFORT_RE = /^[a-z]{1,16}$/
const levelsOf = raw => (Array.isArray(raw) ? raw : []).filter(id => typeof id === 'string' && EFFORT_RE.test(id)).map(id => ({ id, label: effortLabel(id) }))
const typeIn = note => ({ note, placeholder: t('model.grok_example'), problem: v => (ACP_MODEL_RE.test(v) ? '' : ACP_MODEL_HINT) })

export function workerChoices(list, current, effect = t('model.worker_effect')) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect, busy: '' }
}

export function grokChoices(list, current, info = null) {
  const code = String(info?.model || current || '').trim()
  const c = workerChoices(list, code, t('model.grok_effect'))
  const models = c.models.map(m => ({ ...m, efforts: levelsOf(m.id === code ? info?.efforts : info?.model_efforts?.[m.id]) }))
  const effort = models.find(m => m.id === code)?.efforts.some(e => e.id === info?.effort) ? info.effort : ''
  const oldComputer = info != null && !Object.hasOwn(info, 'efforts')
  return { ...c, models, now: { ...c.now, effort }, modelNote: oldComputer ? t('model.old_computer') : '' }
}

export const createWorkerSwitcher = () => createTypedSwitcher({ choicesOf: workerChoices, typeIn: typeIn(t('model.worker_type_in')) })

export function createGrokSwitcher({ api, selfNode, run = runPartnerOp }) {
  const lists = createListSwitcher({ api, selfNode, vendor: 'grok', choicesOf: grokChoices, typeIn: typeIn(t('model.grok_type_in')) })
  return {
    async query(friend, o = {}) {
      const [st, told] = await Promise.all([
        lists.query(friend, o),
        run(api, friend, 'info', {}, { cancelled: () => o.signal?.aborted === true }),
      ])
      const info = told?.phase === 'done' ? told.result : null
      if (!st?.choices) return st
      const { typed } = st.choices, choices = grokChoices(st.choices.models, friend.model, info)
      return { ...st, reason: st.reason || (info ? '' : t('model.grok_unread')), choices: { ...choices, ...(typed ? { typed } : {}) } }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, ...(effort ? { effort } : {}) } }),
  }
}
