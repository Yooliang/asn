import { sinceMs } from '../core/paced-query.mjs'
import { makeDeepseekApi } from '../core/tauri.mjs'
import { t } from '../i18n/t.mjs'

export const REREAD_MS = 10 * 60 * 1000
const FAILS = Object.freeze({
  bad_key: () => t('deepseek.fail_bad_key'),
  rejected: () => t('deepseek.fail_rejected'),
  offline: () => t('deepseek.fail_offline'),
  unreadable: () => t('deepseek.fail_unreadable'),
  not_saved: () => t('deepseek.fail_not_saved'),
})
const EMPTY = Object.freeze({ supported: false, hasKey: false, balance: null, failure: '' })

export const failCode = e => {
  const said = typeof e === 'string' ? e : e?.message ?? ''
  return Object.hasOwn(FAILS, said) ? said : 'unreadable'
}
export const failText = code => (code ? FAILS[failCode(code)]() : '')

function balanceOf(v) {
  const rows = Array.isArray(v?.amounts) ? v.amounts : []
  const good = rows.filter(r => typeof r?.currency === 'string' && typeof r?.left === 'string')
  const readAt = Date.parse(v?.read_at ?? '')
  if (!good.length || good.length !== rows.length || typeof v.usable !== 'boolean' || !Number.isFinite(readAt)) return null
  return { usable: v.usable, amounts: good.map(r => ({ currency: r.currency, left: r.left })), readAt }
}

export function normalizeDeepseek(v) {
  if (!v || typeof v !== 'object') return { ...EMPTY }
  const hasKey = v.has_key === true
  return { supported: v.supported === true, hasKey, balance: hasKey ? balanceOf(v.balance) : null, failure: hasKey && v.failure ? failCode(v.failure) : '' }
}

export const amountsText = balance => balance.amounts.map(a => `${a.left} ${a.currency}`).join(' · ')

export const balanceStale = (st, now = Date.now()) => st.supported && st.hasKey && !st.busy && !(st.balance && sinceMs(st.balance.readAt, now) < REREAD_MS)

export function createDeepseekBalance({ invoke, reactive = x => x, log = (...a) => console.info(...a) }) {
  const api = makeDeepseekApi(invoke)
  const s = reactive({ ...EMPTY, busy: false, note: '', noteFail: false, confirm: false })
  const say = (note, noteFail = false) => { s.note = note; s.noteFail = noteFail }
  const run = async (work, done = null) => {
    if (s.busy) return false
    s.busy = true
    s.confirm = false
    say('')
    try {
      Object.assign(s, normalizeDeepseek(await work()))
      if (done) say(...done())
      return true
    } catch (e) {
      log('[DeepSeek]', e?.message ?? String(e))
      say(failText(failCode(e)), true)
      return false
    } finally { s.busy = false }
  }
  const load = async () => {
    try { Object.assign(s, normalizeDeepseek(await api.get())) } catch (e) { log('[DeepSeek]', e?.message ?? String(e)) }
  }
  const saveKey = key => {
    const clean = String(key ?? '').trim()
    if (!clean) { say(failText('bad_key'), true); return Promise.resolve(false) }
    return run(() => api.saveKey(clean), () => [t('deepseek.saved')])
  }
  const removeKey = () => {
    if (!s.confirm) { s.confirm = true; say(''); return Promise.resolve(false) }
    return run(() => api.removeKey(), () => (s.hasKey ? [t('deepseek.fail_not_removed'), true] : [t('deepseek.removed')]))
  }
  return { state: s, load, saveKey, removeKey, read: () => run(() => api.read()) }
}
