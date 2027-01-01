import { MODEL_CATALOG } from '../launch/model-catalog.mjs'
import { manualInstallHint } from '../launch/tool-install.mjs'
import { hasTyped } from '../partner-id.mjs'
import { OPENING_TEXT } from '../launch/open-wait.mjs'
import { stuckFromRow, stuckShortOf } from '../launch/stuck-where.mjs'
import { NO_PROJECT_KEY, PROJECT_DIM } from '../roster/dims.mjs'
import { NO_PROJECT_LABEL } from '../roster/projects.mjs'
import { displayVendorKey, engineLabel } from '../roster/tabs.mjs'
import { MUSE_CODE_ENGINE } from './partner-vendor.mjs'
import { termUnnamed } from '../mobile/mobile-launch.mjs'

export { MODEL_CATALOG } from '../launch/model-catalog.mjs'

export function defaultPartnerName(friends, profileId) {
  const base = profileId === 'gemini' ? 'Gemini' : profileId === 'grok' ? 'Grok' : profileId === 'codex' ? 'Codex' : profileId === 'muse' ? 'Muse' : '夥伴'
  const re = new RegExp(`^${base}-(\\d+)$`)
  let max = 0
  for (const f of friends) {
    const m = String(f.nick ?? '').match(re)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${base}-${max + 1}`
}

let pendingSeq = 0
export function pendingFriend({ node, device, name, profileId, mode, inTermService, t0 }) {
  return {
    id: `pending:${node}:${t0 ?? Date.now()}-${++pendingSeq}`,
    node,
    device,
    agent: name,
    nick: name,
    psm: OPENING_TEXT,
    status: 'away',
    onRoster: false,
    pending: true,
    launchProfile: profileId,
    launchMode: mode,
    launchInTermService: inTermService === true,
    launchSince: t0 ?? Date.now(),
    engine: profileId === 'gemini' ? 'gemini' : profileId === 'grok' ? 'grok' : profileId === 'muse' ? MUSE_CODE_ENGINE : null,
  }
}

export const withLaunchId = (pending, pendId, launchId) => pending.map(p => (p.id === pendId ? { ...p, launchId } : p))

export function applyLaunchStuck(pending, tracks, rows) {
  const gone = new Set((rows ?? []).filter(r => r.status === 'failed' || termUnnamed(r) || (r.cancel_status === 'done' && (r.cancel_outcome === 'closed' || r.cancel_outcome === 'gone'))).map(r => r.id))
  const kept = gone.size ? pending.filter(p => !gone.has(p.launchId) && !tracks.some(t => t.pendingId === p.id && gone.has(t.id))) : pending
  let changed = kept.length !== pending.length
  const next = kept.map(p => {
    const t = tracks.find(x => x.pendingId === p.id)
    const row = t ? rows.find(r => r.id === t.id) : null
    const s = row ? stuckFromRow(row) : null
    if (!s) {
      if (!p.stuck || !row || (row.status !== 'ok' && row.status !== 'unconfirmed')) return p
      changed = true
      return { ...p, stuck: '', gaveUp: false, firstNotSent: false, firstLater: false, psm: OPENING_TEXT }
    }
    const code = s.code || 'unknown'
    if (p.stuck === code && p.gaveUp === s.gaveUp && p.firstNotSent === s.firstNotSent && Boolean(p.firstLater) === s.firstLater) return p
    changed = true
    return { ...p, stuck: code, gaveUp: s.gaveUp, firstNotSent: s.firstNotSent, firstLater: s.firstLater, psm: stuckShortOf(code) }
  })
  return changed ? next : pending
}

const homeGroupOf = (groupDim, p) => {
  if (groupDim === PROJECT_DIM) return { key: NO_PROJECT_KEY, kind: PROJECT_DIM, project: '', label: NO_PROJECT_LABEL }
  if (groupDim !== 'engine') return null
  const k = displayVendorKey(p)
  return { key: `engine:${k}`, kind: 'engine', label: engineLabel(k) }
}
export function injectPendingGroups(groups, pending, groupDim = '') {
  if (!pending.length) return groups
  if (homeGroupOf(groupDim, pending[0])) {
    return pending.reduceRight((out, p) => {
      const home = homeGroupOf(groupDim, p)
      return out.some(g => g.key === home.key) ? out.map(g => (g.key === home.key ? { ...g, items: [p, ...g.items] } : g)) : [...out, { ...home, items: [p] }]
    }, groups)
  }
  const inGroup = (g, p) => (g.kind === 'device' && g.node === p.node) || g.key === 'status:pending' || g.kind === 'none'
  const loose = pending.filter(p => !groups.some(g => inGroup(g, p)))
  const out = groups.map(g => {
    const extra = pending.filter(p => inGroup(g, p))
    return extra.length ? { ...g, items: [...extra, ...g.items] } : g
  })
  return loose.length ? [{ key: 'pending', label: '待處理', items: loose }, ...out] : out
}

export function resolvePending(pending, friends) {
  const live = friends.filter(f => f?.status !== 'offline')
  return pending.filter(p => !hasTyped(live, p.node, p.agent))
}

export function settlePending(pending, friends) {
  const still = resolvePending(pending.value, friends)
  if (still.length !== pending.value.length) pending.value = still
}

export const DISMISS_PENDING_KEY = 'dismiss-pending'
export const DISMISS_PENDING_LABEL = '移除這一列'
export function dismissPending(pending, id) {
  return (pending ?? []).filter(p => p.id !== id)
}

export const toolFound = tool => Boolean(tool?.binary_found ?? tool?.cmd)
export const cliInstalled = (tools, id) => toolFound(tools?.[id])

export function modelUiRow(catalogItem, tool) {
  const installed = toolFound(tool)
  return {
    ...catalogItem,
    installed,
    installHint: (tool && manualInstallHint(catalogItem.toolId ?? catalogItem.id)) || (tool?.install_blurb ?? tool?.installHint ?? tool?.install_hint ?? ''),
    version: tool?.version ?? '',
  }
}
