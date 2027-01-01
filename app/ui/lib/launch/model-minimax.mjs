import { t } from '../i18n/t.mjs'
import { createThinkingSwitcher, typeIn } from './model-grok.mjs'

export const createMinimaxSwitcher = o => createThinkingSwitcher({ ...o, vendor: 'minimax', typed: typeIn(t('model.grok_type_in'), t('model.minimax_example')) })
