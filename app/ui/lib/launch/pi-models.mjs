import { t } from '../i18n/t.mjs'

export const VENDOR_PI_PROVIDER = Object.freeze({ claude: 'anthropic', codex: 'openai-codex', grok: 'xai', deepseek: 'deepseek', minimax: 'minimax', muse: 'meta', aegis: 'aegis' })
export const PI_ONLY_VENDORS = Object.freeze([{ id: 'deepseek', label: 'DeepSeek' }, { id: 'minimax', label: 'MiniMax' }])

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]-]{0,99}$/

export function cleanPiModels(list) {
  const out = [], seen = new Set()
  for (const m of Array.isArray(list) ? list : []) {
    const provider = String(m?.provider ?? '').trim(), model = String(m?.model ?? '').trim()
    if (!SAFE.test(provider) || !SAFE.test(model) || seen.has(`${provider}/${model}`)) continue
    seen.add(`${provider}/${model}`)
    out.push({ provider, model, thinking: m?.thinking === true || m?.thinking === 'yes', images: m?.images === true || m?.images === 'yes' })
  }
  return out
}

export const OTHER_REGIONS = Object.freeze({ minimax: ['minimax-cn'] })

const GEMINI_PI_WAYS = Object.freeze([
  { provider: 'google-ai-ultra', key: 'plan' },
  { provider: 'google', key: 'key' },
])
export const GEMINI_PI_PROVIDERS = Object.freeze(GEMINI_PI_WAYS.map(w => w.provider))

const PI_DEFAULTS = Object.freeze({
  anthropic: { prefer: 'claude-opus-5-5' },
  'openai-codex': { prefer: 'gpt-6.2-sol' },
  xai: { prefer: 'grok-4.7' },
  meta: { prefer: 'muse-spark-1.3' },
  minimax: { prefer: 'MiniMax-M3', skip: /^deepseek/i },
  'google-ai-ultra': { prefer: 'gemini-helium' },
  google: { prefer: 'gemini-4-argon', skip: /deep-research|gemma|robotics/ },
})

function defaultOf(provider, models) {
  const { prefer, skip } = PI_DEFAULTS[provider] ?? {}
  const names = models.map(m => m.model)
  return names.includes(prefer) ? prefer : names.find(n => !skip?.test(n)) ?? names[0]
}

const geminiNote = key => (key === 'plan' ? t('pi.gemini_plan') : t('pi.gemini_key'))

function geminiPiChoice(models, providers) {
  const tried = GEMINI_PI_WAYS.map(w => ({ ...providerChoice(w.provider, models, providers), note: geminiNote(w.key) }))
  const usable = tried.find(c => c.ok)
  if (usable) return usable
  const last = tried.at(-1)
  return { ...last, note: '', why: providers?.[last.provider] === 'provider_not_found' ? last.why : t('pi.gemini_login') }
}

const museNote = auth => (auth === 'oauth' ? t('pi.muse_plan') : auth === 'api_key' ? t('pi.muse_key') : t('pi.muse_either'))

function musePiChoice(models, providers, auth) {
  const provider = VENDOR_PI_PROVIDER.muse
  const c = providerChoice(provider, models, providers)
  if (c.ok) return { ...c, note: museNote(auth[provider]) }
  return { ...c, note: '', why: providers?.[provider] === 'provider_not_found' ? t('pi.muse_old') : t('pi.muse_login') }
}

export function piChoiceFor(vendorId, models, providers = {}, auth = {}) {
  if (vendorId === 'gemini') return geminiPiChoice(models, providers)
  if (vendorId === 'muse') return musePiChoice(models, providers, auth)
  const provider = VENDOR_PI_PROVIDER[vendorId] ?? ''
  if (!provider) return { provider: '', ok: false, why: '這一家不能經 pi', models: [], defaultModel: '' }
  return providerChoice(provider, models, providers)
}

function providerChoice(provider, models, providers) {
  const status = providers?.[provider]
  if (status === 'provider_not_found') return { provider, ok: false, why: `這版 pi 沒有 ${provider}`, models: [], defaultModel: '' }
  const mine = cleanPiModels(models).filter(m => m.provider === provider)
  if (status === 'not_ready' || (!mine.length && status !== 'ready')) return { provider, ok: false, why: `pi 還沒登入 ${provider}：先在終端開 pi 打 /login`, models: [], defaultModel: '' }
  if (!mine.length) return { provider, ok: false, why: `pi 沒有列出 ${provider} 的模型`, models: [], defaultModel: '' }
  return { provider, ok: true, why: '', models: mine, defaultModel: defaultOf(provider, mine) }
}

export function providerStates(list) {
  const map = { ready: 'ready', not_ready: 'not_ready', missing: 'provider_not_found' }
  const out = {}
  for (const r of Array.isArray(list) ? list : []) {
    const p = String(r?.provider ?? ''), s = map[r?.state]
    if (SAFE.test(p) && s) out[p] = s
  }
  return out
}

export function providerAuth(list) {
  const known = (Array.isArray(list) ? list : []).filter(r => SAFE.test(String(r?.provider ?? '')) && ['oauth', 'api_key'].includes(r?.auth))
  return Object.fromEntries(known.map(r => [r.provider, r.auth]))
}

const LOGIN_WAYS = Object.freeze({ gemini: () => t('pi.gemini_ways'), muse: () => t('pi.muse_ways') })
export const STAND_IN_VENDORS = Object.freeze(Object.keys(LOGIN_WAYS))
export function piStandIn(row, { installed = false, models = [], providers = {}, channels = null, tellUnread = false } = {}) {
  if (row?.installed !== false || !installed || !STAND_IN_VENDORS.includes(row.id)) return row
  const known = models.length > 0 || Object.keys(providers).length > 0
  const { missing, loggedOut } = piVendorState(row.id, models, providers, { known })
  if (missing || (!known && !tellUnread)) return row
  return { ...row, viaPiOnly: true, profileId: 'pi', toolId: 'pi', mode: 'window', modeLabel: '', installed: true, channels, piLoggedOut: loggedOut, loginAs: LOGIN_WAYS[row.id]() }
}

export function piOnlyVendorRows(models, providers = {}) {
  return PI_ONLY_VENDORS.filter(v => piChoiceFor(v.id, models, providers).ok).map(v => ({ ...v, viaPiOnly: true }))
}

export function piVendorState(vendorId, models, providers = {}, { known = false } = {}) {
  if (!known) return { missing: false, loggedOut: false }
  const c = piChoiceFor(vendorId, models, providers)
  if (c.ok) return { missing: false, loggedOut: false }
  const missing = providers?.[c.provider] === 'provider_not_found'
  return { missing, loggedOut: !missing && providers?.[c.provider] !== 'ready' }
}

export function piLaunchArgs(vendorId, model, models, providers = {}) {
  const c = piChoiceFor(vendorId, models, providers)
  if (!c.ok || !c.models.some(m => m.model === model)) return null
  return { provider: c.provider, model }
}
