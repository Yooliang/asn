import { t } from '../i18n/t.mjs'
import { createListSwitcher } from './model-list.mjs'
import { GROK_TYPE_IN, grokChoices } from './model-grok.mjs'

const TYPE_IN = Object.freeze({
  get note() { return GROK_TYPE_IN.note },
  get placeholder() { return t('model.muse_example') },
  problem: GROK_TYPE_IN.problem,
})

export const createMuseSwitcher = o => createListSwitcher({ ...o, vendor: 'muse', choicesOf: grokChoices, typeIn: TYPE_IN })
