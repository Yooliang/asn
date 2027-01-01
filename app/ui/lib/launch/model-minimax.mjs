import { t } from '../i18n/t.mjs'
import { createEffortSwitcher, typeIn } from './model-worker.mjs'

export const createMinimaxSwitcher = o => createEffortSwitcher({ ...o, vendor: 'minimax', typeIn: typeIn(t('model.grok_type_in'), t('model.minimax_example')) })
