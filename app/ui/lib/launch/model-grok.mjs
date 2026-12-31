import { t } from '../i18n/t.mjs'
import { effortLabel } from './model-choices.mjs'
import { createListSwitcher, createTypedSwitcher } from './model-list.mjs'
import { ACP_MODEL_HINT, ACP_MODEL_RE } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

const typeIn = note => ({ note, placeholder: t('model.grok_example'), problem: v => (ACP_MODEL_RE.test(v) ? '' : ACP_MODEL_HINT) })

export function workerChoices(list, current) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect: t('model.worker_effect'), busy: '' }
}

export const createWorkerSwitcher = () => createTypedSwitcher({ choicesOf: workerChoices, typeIn: typeIn(t('model.worker_type_in')) })

export function grokChoices(list, current, info = null) {
  const code = String(info?.model ?? current ?? '').trim(), told = info != null && Object.hasOwn(info, 'efforts_by_model')
  const levels = id => (told ? info.efforts_by_model?.[id] ?? (id === code ? info.efforts : null) ?? [] : []).map(e => ({ id: e, label: effortLabel(e) }))
  const models = list.map(m => ({ id: m.id, label: m.label, efforts: levels(m.id) }))
  const mine = models.find(m => m.id === code)
  const missing = info?.process_running === false ? t('model.partner_down') : t('model.old_computer')
  return {
    models, modelNote: info && !told ? missing : '', effect: t('model.grok_effect'), busy: '',
    now: { model: mine ? code : '', version: '', effort: mine?.efforts.some(e => e.id === info.effort) ? info.effort : '', name: mine ? '' : code },
  }
}

export function createGrokSwitcher({ run = runPartnerOp, ...o }) {
  const lists = createListSwitcher({ ...o, vendor: 'grok', choicesOf: list => ({ list }), typeIn: typeIn(t('model.grok_type_in')) })
  return {
    async query(friend, { signal, force = false } = {}) {
      const [st, v] = await Promise.all([lists.query(friend, { signal, force }), run(o.api, friend, 'info', {}, { cancelled: () => signal?.aborted === true })])
      if (!st) return st
      const { list, typed } = st.choices, info = v?.phase === 'done' ? v.result ?? null : null
      return { ...st, reason: st.reason || (info ? '' : t('model.partner_unread')), choices: { ...grokChoices(list, friend.model, info), ...(typed ? { typed } : {}) } }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, effort } }),
  }
}
