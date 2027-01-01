import { t } from '../i18n/t.mjs'
import { createEffortSwitcher, typeIn } from './model-worker.mjs'

export const createMuseSwitcher = o => createEffortSwitcher({ ...o, vendor: 'muse', typeIn: typeIn(t('model.grok_type_in'), t('model.muse_example')) })
