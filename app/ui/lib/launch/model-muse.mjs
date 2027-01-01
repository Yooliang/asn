import { t } from '../i18n/t.mjs'
import { createListSwitcher } from './model-list.mjs'
import { typeIn, workerChoices } from './model-worker.mjs'

export const createMuseSwitcher = o => createListSwitcher({ ...o, vendor: 'muse', choicesOf: workerChoices, typeIn: typeIn(t('model.grok_type_in'), t('model.muse_example')) })
