import { t } from '../i18n/t.mjs'
import { createListSwitcher } from './model-list.mjs'
import { effortLabel } from './model-choices.mjs'
import { ACP_MODEL_HINT, ACP_MODEL_RE } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

const TYPE_IN = Object.freeze({
  get note() { return t('model.grok_type_in') },
  get placeholder() { return t('model.grok_example') },
  problem: v => (ACP_MODEL_RE.test(v) ? '' : ACP_MODEL_HINT),
})

const EFFORT_RE = /^[a-z]{1,16}$/
const levelsOf = raw => (Array.isArray(raw) ? raw : []).filter(id => typeof id === 'string' && EFFORT_RE.test(id)).map(id => ({ id, label: effortLabel(id) }))

export function grokChoices(list, current, info = null) {
  const code = String(info?.model || current || '').trim()
  const models = list.map(m => ({ id: m.id, label: m.label, efforts: levelsOf(m.id === code ? info?.efforts : info?.model_efforts?.[m.id]) }))
  const mine = models.find(m => m.id === code)
  const now = { model: mine ? code : '', version: '', effort: mine?.efforts.some(e => e.id === info?.effort) ? info.effort : '', name: mine ? '' : code }
  const oldComputer = info != null && !Object.hasOwn(info, 'efforts')
  return { models, now, modelNote: oldComputer ? t('model.old_computer') : '', effect: t('model.grok_effect'), busy: '' }
}

export function createGrokSwitcher({ api, selfNode, run = runPartnerOp }) {
  const lists = createListSwitcher({ api, selfNode, vendor: 'grok', choicesOf: grokChoices, typeIn: TYPE_IN })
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
