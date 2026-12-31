import { t } from '../i18n/t.mjs'
import { createListSwitcher, createTypedSwitcher } from './model-list.mjs'
import { ACP_MODEL_HINT } from '../partner/partner-ops.mjs'
import { isValidModelId } from './model-id.mjs'

export const typeIn = (note, placeholder = t('model.grok_example')) => ({ note, placeholder, problem: v => (isValidModelId(v) ? '' : ACP_MODEL_HINT) })

export function workerChoices(list, current, effect = t('model.worker_effect')) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect, busy: '' }
}

export const grokChoices = (list, current) => workerChoices(list, current, t('model.grok_effect'))
export const createWorkerSwitcher = () => createTypedSwitcher({ choicesOf: workerChoices, typeIn: typeIn(t('model.worker_type_in')) })
export const createGrokSwitcher = o => createListSwitcher({ ...o, vendor: 'grok', choicesOf: grokChoices, typeIn: typeIn(t('model.grok_type_in')) })
