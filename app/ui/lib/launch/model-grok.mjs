import { t } from '../i18n/t.mjs'
import { createEffortSwitcher, typeIn } from './model-worker.mjs'

export const createGrokSwitcher = o => createEffortSwitcher({ ...o, vendor: 'grok', typeIn: typeIn(t('model.grok_type_in')) })
