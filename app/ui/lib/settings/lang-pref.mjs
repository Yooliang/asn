import { LANGS, setLang } from '../i18n/lang.mjs'
import { resolveLang } from '../i18n/resolve-lang.mjs'
import { t } from '../i18n/t.mjs'
import { ME_FIELDS_PENDING } from '../core/storage-keys.mjs'
import { getLocal, setLocal } from './local-prefs.mjs'

export const LANG_KEY = 'asnLang'
export const LANG_CHOICES = Object.freeze(['system', ...LANGS])
export const LANG_CHOICE_TEXT = Object.freeze({
  get system() { return t('settings_lang.system') },
  'zh-Hant': '繁體中文',
  en: 'English',
})
const NEW_INSTALL_FIELDS = [...ME_FIELDS_PENDING, 'lang', 'lang_resolved']
const isChoice = v => LANG_CHOICES.includes(v)

export function langChoiceOf(saved, { storage } = {}) {
  if (isChoice(saved?.lang)) return saved.lang
  if (Object.keys(saved ?? {}).some(k => !NEW_INSTALL_FIELDS.includes(k))) return 'zh-Hant'
  const early = getLocal(LANG_KEY, storage)
  return isChoice(early) ? early : 'system'
}

export function applyLang(choice, { doc = globalThis.document, storage, system = globalThis.navigator?.language } = {}) {
  const lang = resolveLang(choice, system)
  setLang(lang)
  if (doc?.documentElement) doc.documentElement.lang = lang
  if (getLocal(LANG_KEY, storage) !== choice) setLocal(LANG_KEY, choice, storage)
  return lang
}

export function followPageLang({ doc = globalThis.document, Observer = globalThis.MutationObserver } = {}) {
  const root = doc?.documentElement
  if (!root) return
  const read = () => setLang(root.lang)
  read()
  if (Observer) new Observer(read).observe(root, { attributes: true, attributeFilter: ['lang'] })
}

export const onSystemLang = (fn, win = globalThis.window) => win?.addEventListener?.('languagechange', fn)
