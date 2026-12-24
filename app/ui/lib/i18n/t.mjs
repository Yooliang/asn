import { CATALOG } from './catalog.mjs'
import { DEFAULT_LANG, currentLang } from './lang.mjs'

const MISSING_LOG_DEDUP_MS = 60000
const MISSING_LOG_KEYS_MAX = 200
const logged = new Map()

const logMissing = (key, lang) => {
  const now = Date.now()
  if (now - (logged.get(key) ?? -Infinity) < MISSING_LOG_DEDUP_MS) return
  if (logged.size >= MISSING_LOG_KEYS_MAX) logged.clear()
  logged.set(key, now)
  console.warn('[ASN]', `字串表找不到鍵：${key}（${lang}）`)
}

const sentence = (lang, key, count) => {
  const plural = lang === 'en' && Number(count) === 1 ? 'one' : 'other'
  return CATALOG[key]?.[lang] ?? CATALOG[`${key}_${plural}`]?.[lang]
}

const fill = (text, params) => text.replace(/\{([A-Za-z]\w*)\}/g, (hole, name) => (Object.hasOwn(params, name) ? String(params[name]) : hole))

export function t(key, params = {}) {
  params ??= {}
  const lang = currentLang()
  const own = sentence(lang, key, params.count)
  if (own === undefined) logMissing(key, lang)
  return fill(own ?? sentence(DEFAULT_LANG, key, params.count) ?? key, params)
}
