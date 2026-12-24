import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG, currentLang } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'

const CODE = /^notice\.([a-z_]{1,30})\.[a-z0-9_]{1,60}$/
const HOLE = /\{([A-Za-z]\w*)\}/g
const PARAMS_MAX = 4000
const DEPTH_MAX = 4

const plainParams = p => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  if (!Object.values(p).every(v => typeof v === 'string' || Number.isFinite(v))) return null
  return JSON.stringify(p).length <= PARAMS_MAX ? Object.assign({}, p) : null
}

export function noticeCodeOf(mail) {
  const topic = CODE.exec(typeof mail?.notice_code === 'string' ? mail.notice_code : '')?.[1]
  const params = plainParams(mail?.notice_params ?? {})
  return topic && params && mail.kind === `notice:${topic}` ? { code: mail.notice_code, params } : {}
}

const known = key => key.startsWith('notice.') && Object.hasOwn(CATALOG, key)
const splitItem = v => {
  const [head, ...own] = String(v).split('\t')
  return { key: head.startsWith('@') ? head.slice(1) : '', own: Object.fromEntries(own.map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])) }
}

function sentence(key, params, lang, depth) {
  const holes = [...(CATALOG[key][lang] ?? '').matchAll(HOLE)].map(m => m[1])
  if (depth > DEPTH_MAX || !CATALOG[key][lang] || holes.some(k => !Object.hasOwn(params, k))) return null
  const part = v => {
    const { key: at, own } = splitItem(v)
    return known(at) ? sentence(at, Object.assign({}, params, own), lang, depth + 1) : String(v)
  }
  const list = (v, each) => {
    const items = String(v).split('\n').map(each)
    return items.includes(null) ? null : items.join(t('common.list_separator'))
  }
  const filled = {}
  for (const k of holes) {
    const v = params[k]
    filled[k] = k.endsWith('_text') ? String(v) : k.endsWith('_list') ? list(v, part) : k.endsWith('_quoted') ? list(v, item => t('common.quoted', { item })) : part(v)
    if (filled[k] === null) return null
  }
  return t(`notice.${key.slice('notice.'.length)}`, filled)
}

export function noticeBody(m) {
  const lang = currentLang(), text = String(m?.text ?? '')
  if (lang === DEFAULT_LANG || typeof m?.code !== 'string' || !known(m.code)) return text
  return sentence(m.code, plainParams(m.params ?? {}) ?? {}, lang, 0) ?? text
}
