import { engineKey } from '../roster/tabs.mjs'
import { VENDOR_LOGIN_TEXT, createVendorLogin } from '../launch/vendor-login.mjs'
import { t } from '../i18n/t.mjs'

export const PI_LOGIN_NAMES = Object.freeze({ anthropic: 'Anthropic（Claude）', 'openai-codex': 'OpenAI Codex', openai: 'OpenAI', xai: 'xAI（Grok）', google: 'Google（Gemini）', deepseek: 'DeepSeek', minimax: 'MiniMax', qwen: 'Qwen' })
const STATES = Object.freeze({ ready: 'in', not_ready: 'out', unknown: 'unknown' })
const RANK = Object.freeze({ lost: 0, in: 1, out: 2, unknown: 3 })
const SAFE = /^[a-z0-9][a-z0-9-]{0,39}$/

export const piLoginName = provider => (Object.hasOwn(PI_LOGIN_NAMES, provider) ? PI_LOGIN_NAMES[provider] : provider)

export function piLoginStates(list) {
  const out = {}
  for (const r of Array.isArray(list) ? list : []) {
    if (Object.hasOwn(PI_LOGIN_NAMES, r?.provider) && Object.hasOwn(STATES, r?.state)) out[r.provider] = STATES[r.state]
  }
  return out
}

const providerOf = model => {
  const s = String(model ?? '').trim()
  const p = s.includes('/') ? s.slice(0, s.indexOf('/')) : ''
  return SAFE.test(p) ? p : ''
}

export function piLoginLost(friends, node) {
  const out = {}
  for (const f of Array.isArray(friends) ? friends : []) {
    if (f?.node !== node || engineKey(f) !== 'pi' || f.status !== 'login-required') continue
    const p = providerOf(f.model)
    if (p) (out[p] ??= []).push(String(f.nick ?? f.agent ?? ''))
  }
  return out
}

export function piLoginRows(states, lost = {}) {
  const keys = [...new Set([...Object.keys(PI_LOGIN_NAMES).filter(p => Object.hasOwn(states, p)), ...Object.keys(lost)])]
  const rows = keys.map(provider => ({ provider, label: piLoginName(provider), state: lost[provider] ? 'lost' : states[provider], partners: lost[provider] ?? [] }))
  return rows.sort((a, b) => RANK[a.state] - RANK[b.state])
}

export function createPiLogins({ providers, login, lost = () => ({}), reactive = x => x, errorText = e => String(e?.message ?? e), log = () => {}, ...clock }) {
  const s = reactive({ states: null, reading: false, failed: false })
  const read = async (force = false) => {
    if (s.reading) return
    s.reading = true
    try {
      const got = piLoginStates(await providers(force))
      s.failed = !Object.values(got).some(v => v !== 'unknown')
      if (!s.failed) s.states = got
    } catch (e) {
      s.failed = true
      log('pi login check failed', e)
    } finally { s.reading = false }
  }
  const flow = createVendorLogin({
    ...clock, reactive, log, errorText,
    open: () => login(),
    check: async at => { if (!lost()[at.id]) await read(true) },
    isIn: at => !lost()[at.id] && s.states?.[at.id] === 'in',
  })
  const open = provider => {
    const row = piLoginRows(s.states ?? {}, lost()).find(r => r.provider === provider)
    if (!row || row.state === 'in' || flow.state.opening) return
    void flow.start({ id: provider, label: row.label, viaPiOnly: true }, { local: true })
    return flow.openWindow()
  }
  const view = () => {
    const f = flow.state
    const rows = piLoginRows(s.states ?? {}, lost())
    return { rows, reading: s.reading, failed: s.failed, opening: f.opening ? f.id : '', asked: f.opening ? '' : f.id, error: f.error, gaveUp: f.gaveUp }
  }
  return { read, open, recheck: () => (flow.state.id ? flow.recheck() : read(true)), leave: flow.back, view }
}

export const PI_LOGIN_TEXT = Object.freeze({
  get title() { return t('pi_logins.title') },
  get note() { return t('pi_logins.note') },
  get reading() { return t('pi_logins.reading') },
  get failed() { return t('pi_logins.failed') },
  get login() { return t('pi_logins.login') },
  get relogin() { return t('pi_logins.relogin') },
  lost: names => t('pi_logins.lost_by', { names }),
  get afterLost() { return t('pi_logins.after_lost') },
  steps: label => VENDOR_LOGIN_TEXT.inPi(label),
  get opening() { return VENDOR_LOGIN_TEXT.opening },
  get watching() { return VENDOR_LOGIN_TEXT.watching },
  get gaveUp() { return VENDOR_LOGIN_TEXT.gaveUp },
  get recheck() { return VENDOR_LOGIN_TEXT.recheck },
  state: { get in() { return t('pi_logins.in') }, get out() { return t('pi_logins.out') }, get lost() { return t('pi_logins.lost') }, get unknown() { return t('pi_logins.unknown') } },
})
