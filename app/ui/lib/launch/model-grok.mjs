import { t } from '../i18n/t.mjs'
import { createListSwitcher } from './model-list.mjs'
import { ACP_MODEL_HINT, ACP_MODEL_RE } from '../partner/partner-ops.mjs'

export const GROK_TYPE_IN = Object.freeze({
  get note() { return t('model.grok_type_in') },
  get placeholder() { return t('model.grok_example') },
  problem: v => (ACP_MODEL_RE.test(v) ? '' : ACP_MODEL_HINT),
})

export function grokChoices(list, current) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect: t('model.grok_effect'), busy: '' }
}

export const createGrokSwitcher = o => createListSwitcher({ ...o, vendor: 'grok', choicesOf: grokChoices, typeIn: GROK_TYPE_IN })
