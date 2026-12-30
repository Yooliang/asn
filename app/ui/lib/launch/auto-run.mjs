import { t } from '../i18n/t.mjs'
import { MODEL_CATALOG, customRunOptions, runOptions } from './model-catalog.mjs'
import { STATE } from '../device/device-state.mjs'

export const BADGE_TEXT = Object.freeze({ missing: '尚未安裝', loggedOut: '尚未登入', noTerm: '無終端畫面', term: '終端畫面' })

export const AUTO_RUN = Object.freeze({ claude: 'term', codex: 'term', gemini: 'acp', grok: 'acp', deepseek: 'acp', minimax: 'acp' })

export const OWN_PROGRAM_VENDORS = Object.freeze(['deepseek', 'minimax'])

export const ownToolId = vendor => MODEL_CATALOG.find(m => m.id === vendor)?.toolId ?? vendor

export function ownOrPi({ piInstalled = false, piLoggedIn = false, ownInstalled = false, ownLogin = 'unknown' } = {}) {
  if (piInstalled && piLoggedIn) return 'pi'
  if (!ownInstalled) return 'pi'
  if (ownLogin === 'in') return 'own'
  if (piInstalled) return 'pi'
  return ownLogin === 'out' ? 'own-login' : 'own'
}

export function eitherRow(piRow, ctx = {}) {
  const own = OWN_PROGRAM_VENDORS.includes(piRow?.id) ? MODEL_CATALOG.find(m => m.id === piRow.id) : null
  const how = own ? ownOrPi(ctx) : 'pi'
  if (how === 'pi') return piRow
  return { ...own, channelOnly: false, label: piRow.label, installed: true, ownLoggedOut: how === 'own-login' }
}

export function autoRunFor(row, { local = false, piInstalled = false, piReady = false, piWhy = '' } = {}) {
  if (!row) return { run: null, profile: '', ok: false, why: '' }
  if (row.ownLoggedOut) return { run: null, profile: row.profileId, ok: false, why: t('launch_login.why', { label: row.label }) }
  if (!row.channels) {
    const c = customRunOptions(row)
    return { run: c.selected, profile: row.profileId ?? row.id ?? '', ok: true, why: '' }
  }
  const viaPi = row.viaPiOnly === true || row.id === 'pi'
  const run = viaPi ? 'pi' : AUTO_RUN[row.id] ?? ''
  if (!run) {   // 目錄裡沒有對照的新廠牌：沿用既有的優先序預設，但收不到信的終端不當預設
    const r = runOptions(row, { local, piInstalled, piReady })
    const sel = r.selected && !(r.selected === 'term' && row.channels?.term?.status === 'noinbox') ? r.selected : null
    return { run: sel, profile: sel === 'pi' ? 'pi' : (row.profileId ?? row.id), ok: Boolean(sel), why: sel ? '' : '這個廠牌現在沒有能用的開法' }
  }
  const r = runOptions(row, { local, piInstalled, piReady })
  const opt = r.options.find(o => o.key === run)
  const ok = Boolean(opt?.ok)
  const why = ok ? '' : (run === 'pi' && piWhy) || opt?.why || '這個廠牌現在不能開'
  return { run, profile: run === 'pi' ? 'pi' : (row.profileId ?? row.id), ok, why }
}

export function localLaunchRequest(auto, { name = '', cwd = '', firstMessage = '', foregroundOnly = false, model = '', viaPi = null } = {}) {
  const base = { name: String(name).trim(), cwd }
  if (auto?.run === 'pi') return viaPi ? { profile: 'pi', ...base, first_message: String(firstMessage).trim(), pi_provider: viaPi.provider, pi_model: viaPi.model } : null
  return { profile: auto?.profile ?? '', ...base, first_message: foregroundOnly ? String(firstMessage).trim() : '', ...(model ? { model } : {}) }
}

export function launchBadge(row, { loggedOut = false } = {}) {
  if (row?.installed === false) return { text: BADGE_TEXT.missing, disabled: true, kind: 'missing' }
  if (loggedOut) return { text: BADGE_TEXT.loggedOut, disabled: true, kind: 'loggedOut' }
  if (!row?.channels) return { text: '', disabled: false, kind: '' }
  if (row.mode === 'background') return { text: BADGE_TEXT.noTerm, disabled: false, kind: 'noTerm' }
  return { text: BADGE_TEXT.term, disabled: false, kind: 'term' }
}

const BADGE_RANK = Object.freeze({ loggedOut: 1, missing: 2, blocked: 3 })

export const sortVendorCards = cards => cards
  .map((card, at) => ({ card, at, rank: BADGE_RANK[card.badge?.kind] ?? 0 }))
  .sort((a, b) => a.rank - b.rank || a.at - b.at)
  .map(x => x.card)

const BLOCKED_BADGE = Object.freeze({ text: '', disabled: true, kind: 'blocked' })

export const vendorCards = (rows, { loggedOut = {}, runOf = null } = {}) => sortVendorCards((Array.isArray(rows) ? rows : []).map(r => {
  const badge = launchBadge(r, { loggedOut: loggedOut[r.id] === true || r.piLoggedOut === true || r.ownLoggedOut === true })
  if (badge.disabled) return { ...r, badge, disabled: true, why: '' }
  const run = runOf?.(r)
  if (!run || run.ok) return { ...r, badge, disabled: false, why: '' }
  return { ...r, badge: BLOCKED_BADGE, disabled: true, why: run.why }
}))

export const noVendorNote = cards => (cards.length && cards.every(c => c.disabled) ? t('launch.no_provider') : '')

export const LOGIN_KNOWN_VENDORS = Object.freeze(['claude', 'codex', 'grok'])
const OUT_STATES = [STATE.INSTALLED_LOGGED_OUT, STATE.LOGGED_OUT]

/** 本機：ai_cli_status 的結果（{ 工具代號: { login } }，login＝in／out／unknown）→ { 廠牌 id: true }；只認 claude、codex */
export function loggedOutFromCli(status) {
  const out = {}
  for (const id of ['claude', 'codex']) if (status?.[id]?.login === 'out') out[id] = true
  return out
}

/**
 * 別台（或本機的帳號庫）：設備樹裡這台各廠商的狀態（{ 廠牌 key: STATE }）→ { 廠牌 id: true }。
 * 只認「已安裝但沒登入」「沒登入」；沒收到回報、回報過期（NO_REPORT）、登入失效、不確定都不標（不說假話）。
 */
export function loggedOutFromStates(states, ids = LOGIN_KNOWN_VENDORS) {
  const out = {}
  for (const id of ids) if (OUT_STATES.includes(states?.[id])) out[id] = true
  return out
}

/** 設備樹上某台設備 → { 廠牌 key: STATE }（設備不存在回空物件） */
export const vendorStatesOf = dev => Object.fromEntries((Array.isArray(dev?.vendors) ? dev.vendors : []).filter(v => v?.key).map(v => [v.key, v.state]))
