import { engineKey } from '../roster/tabs.mjs'
import { remotePi } from '../mobile/mobile-launch.mjs'
import { closedWhy } from '../partner/partner-ops.mjs'
import { VENDOR_LOGIN_TEXT, createVendorLogin } from '../launch/vendor-login.mjs'
import { t } from '../i18n/t.mjs'

export const PI_LOGIN_NAMES = Object.freeze({ anthropic: 'Anthropic（Claude）', 'openai-codex': 'OpenAI Codex', openai: 'OpenAI', xai: 'xAI（Grok）', google: 'Google（Gemini）', 'google-ai-ultra': 'Google AI Ultra（Gemini）', deepseek: 'DeepSeek', minimax: 'MiniMax', meta: 'Meta（Muse）', qwen: 'Qwen' })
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

export function piLoginLost(friends, node, before = {}) {
  const held = {}
  for (const f of Array.isArray(friends) ? friends : []) {
    if (f?.node !== node || engineKey(f) !== 'pi') continue
    const was = before[f.id], now = providerOf(f.model)
    const provider = f.status === 'login-required' ? was?.provider ?? now : f.status === 'busy' && was?.provider === now ? now : ''
    if (provider) held[f.id] = { provider, name: String(f.nick ?? f.agent ?? '') }
  }
  return held
}

const lostNames = held => {
  const out = {}
  for (const h of Object.values(held)) (out[h.provider] ??= []).push(h.name)
  return out
}

export function piLoginRows(states, lost = {}) {
  const keys = [...new Set([...Object.keys(PI_LOGIN_NAMES).filter(p => Object.hasOwn(states, p)), ...Object.keys(lost)])]
  const rows = keys.map(provider => ({ provider, label: piLoginName(provider), state: lost[provider] ? 'lost' : states[provider], partners: lost[provider] ?? [] }))
  return rows.sort((a, b) => RANK[a.state] - RANK[b.state])
}

export function piLoginsAway(launcher, held = {}, closed = '') {
  const { installed, models } = remotePi(launcher)
  const states = Object.fromEntries(models.map(m => [m.provider, 'in']))
  const rows = piLoginRows(states, lostNames(held))
  return installed || rows.length || closed ? { rows, listed: models.length > 0, ...(closed ? { closed } : {}) } : null
}

export function createPiLogins({ providers, login, reactive = x => x, errorText = e => String(e?.message ?? e), log = () => {}, ...clock }) {
  const s = reactive({ states: null, reading: false, failed: false, held: {}, away: {}, piOn: [] })
  let running = null
  const lost = () => lostNames(s.held)
  const query = async force => {
    try {
      const got = piLoginStates(await providers(force))
      s.failed = !Object.values(got).some(v => v !== 'unknown')
      if (!s.failed) s.states = got
    } catch (e) {
      s.failed = true
      log('pi login check failed', e)
    }
  }
  const ask = force => (running ??= query(force).finally(() => { running = null }))
  const readNow = async force => {
    if (s.reading) return
    s.reading = true
    try {
      if (running && force) await running
      await ask(force)
    } finally { s.reading = false }
  }
  const flow = createVendorLogin({
    ...clock, reactive, log, errorText,
    open: () => login(),
    check: async at => { if (!lost()[at.id]) await ask(true) },
    isIn: at => !lost()[at.id] && s.states?.[at.id] === 'in',
  })
  const see = (friends, node) => {
    s.away = Object.fromEntries([...new Set((friends ?? []).map(f => f?.node))].filter(n => n && n !== node).map(n => [n, piLoginLost(friends, n, s.away[n])]))
    s.piOn = [...new Set((friends ?? []).filter(f => engineKey(f) === 'pi').map(f => f.node))]
    const next = piLoginLost(friends, node, s.held)
    if (JSON.stringify(next) === JSON.stringify(s.held)) return
    const waited = Boolean(lost()[flow.state.id])
    s.held = next
    if (waited && !lost()[flow.state.id]) flow.back()
  }
  const open = provider => {
    const row = piLoginRows(s.states ?? {}, lost()).find(r => r.provider === provider)
    if (!row || row.state === 'in' || flow.state.opening) return
    void flow.start({ id: provider, label: row.label, viaPiOnly: true }, { local: true })
    return flow.openWindow()
  }
  const recheck = async () => {
    await readNow(true)
    if (flow.state.id) void flow.recheck()
  }
  const closedOf = (launcher, machine, n) => (!launcher && machine && s.piOn.includes(n) ? closedWhy(machine) : '')
  const away = (launchers, machines) => Object.fromEntries([...new Set([...Object.keys(launchers ?? {}), ...Object.keys(s.away)])].map(n => [n, piLoginsAway(launchers?.[n], s.away[n], closedOf(launchers?.[n], machines?.[n], n))]).filter(([, v]) => v))
  const view = () => {
    const f = flow.state
    return { rows: piLoginRows(s.states ?? {}, lost()), reading: s.reading, failed: s.failed, opening: f.opening ? f.id : '', asked: f.opening ? '' : f.id, error: f.error, gaveUp: f.gaveUp }
  }
  return { show: () => { flow.back(); return readNow(false) }, see, open, recheck, leave: flow.back, view, away }
}

export const PI_LOGIN_TEXT = Object.freeze({
  get title() { return t('pi_logins.title') },
  get note() { return t('pi_logins.note') },
  awayNote: (st, online) => (!online ? t('pi_logins.away_offline') : st.failed ? t('pi_logins.away_failed') : st.listed ? t('pi_logins.away') : st.closed ? t('pi_logins.away_closed', { why: st.closed }) : t('pi_logins.away_unlisted')),
  get reading() { return t('pi_logins.reading') },
  get failed() { return t('pi_logins.failed') },
  get login() { return t('pi_logins.login') },
  get relogin() { return t('pi_logins.relogin') },
  get again() { return t('pi_logins.again') },
  lost: names => t('pi_logins.lost_by', { names }),
  get afterLost() { return t('pi_logins.after_lost') },
  steps: label => VENDOR_LOGIN_TEXT.inPi(label),
  get opening() { return VENDOR_LOGIN_TEXT.opening },
  get watching() { return VENDOR_LOGIN_TEXT.watching },
  get gaveUp() { return VENDOR_LOGIN_TEXT.gaveUp },
  get recheck() { return VENDOR_LOGIN_TEXT.recheck },
  state: { get in() { return t('pi_logins.in') }, get out() { return t('pi_logins.out') }, get lost() { return t('pi_logins.lost') }, get unknown() { return t('pi_logins.unknown') } },
})
