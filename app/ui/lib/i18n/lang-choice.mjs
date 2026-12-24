import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { DEFAULT_LANG, setLang } from './lang.mjs'
import { resolveLang } from './resolve-lang.mjs'
import { t } from './t.mjs'

export const LANG_KEY = 'asnLang'
export const LANG_CHOICES = Object.freeze(['system', 'zh-Hant', 'en'])
export const normalizeLangChoice = v => (LANG_CHOICES.includes(v) ? v : DEFAULT_LANG)

const OWN_NAME = { 'zh-Hant': '繁體中文', en: 'English' }
export const langOptions = () => LANG_CHOICES.map(value => ({ value, label: OWN_NAME[value] ?? t('settings.lang_system') }))

export function applyLangChoice(v, { doc = globalThis.document, storage, system = globalThis.navigator?.language } = {}) {
  const choice = normalizeLangChoice(v)
  const lang = resolveLang(choice, system)
  setLang(lang)
  if (doc?.documentElement) doc.documentElement.lang = lang
  if (getLocal(LANG_KEY, storage) !== choice) setLocal(LANG_KEY, choice, storage)
  return choice
}
