// 開新夥伴：對話框狀態、預設名字、啟動中列、輪詢遠端 launch 結果。
import { MODEL_CATALOG } from '../launch/model-catalog.mjs'
import { hasTyped } from '../partner-id.mjs'
import { OPENING_TEXT } from '../launch/open-wait.mjs'
import { stuckFromRow, stuckShortOf } from '../launch/stuck-where.mjs'

export { MODEL_CATALOG } from '../launch/model-catalog.mjs'

export function defaultPartnerName(friends, profileId) {
  const base = profileId === 'gemini' ? 'Gemini' : profileId === 'grok' ? 'Grok' : profileId === 'codex' ? 'Codex' : '夥伴'
  const re = new RegExp(`^${base}-(\\d+)$`)
  let max = 0
  for (const f of friends) {
    const m = String(f.nick ?? '').match(re)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${base}-${max + 1}`
}

// 啟動中列的暫時鍵：只在畫面上活到名單出現新夥伴為止，不是夥伴的鍵（開窗時還沒有代號）
let pendingSeq = 0
export function pendingFriend({ node, device, name, profileId, mode, launchDisplay, t0 }) {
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
    launchDisplay: launchDisplay === 'background' ? 'background' : 'foreground',
    launchSince: t0 ?? Date.now(),
    engine: profileId === 'gemini' ? 'gemini' : profileId === 'grok' ? 'grok' : null,
  }
}

export function applyLaunchStuck(pending, tracks, rows) {
  let changed = false
  const next = pending.map(p => {
    const t = tracks.find(x => x.pendingId === p.id)
    const row = t ? rows.find(r => r.id === t.id) : null
    const s = row ? stuckFromRow(row) : null
    if (!s) {
      if (!p.stuck || !row || (row.status !== 'ok' && row.status !== 'unconfirmed')) return p
      changed = true
      return { ...p, stuck: '', gaveUp: false, firstNotSent: false, psm: OPENING_TEXT }
    }
    const code = s.code || 'unknown'
    if (p.stuck === code && p.gaveUp === s.gaveUp && p.firstNotSent === s.firstNotSent) return p
    changed = true
    return { ...p, stuck: code, gaveUp: s.gaveUp, firstNotSent: s.firstNotSent, psm: stuckShortOf(code) }
  })
  return changed ? next : pending
}

export function injectPendingGroups(groups, pending) {
  if (!pending.length) return groups
  // 分組依設備時放進那台的組；依狀態分組時放進「待處理」組（#3293）；依廠商分組時另立最上面的「待處理」組（#3113：以前整列不見；列上的狀態字仍是「開啟中」）
  const inGroup = (g, p) => (g.kind === 'device' && g.node === p.node) || g.key === 'status:pending'
  const loose = pending.filter(p => !groups.some(g => inGroup(g, p)))
  const out = groups.map(g => {
    const extra = pending.filter(p => inGroup(g, p))
    return extra.length ? { ...g, items: [...extra, ...g.items] } : g
  })
  return loose.length ? [{ key: 'pending', label: '待處理', items: loose }, ...out] : out
}

// 還沒出現在名單上的啟動中列（使用者打的名字 → 名單上有沒有這位：partner-id.mjs 的打字入口）
export function resolvePending(pending, friends) {
  return pending.filter(p => !hasTyped(friends, p.node, p.agent))
}

// 這台電腦有沒有偵測到某個 CLI：讀 ai_cli_detect 的原始列（Rust ToolDetectRow，欄位是 binary_found；舊格式是 cmd）。
// tools 是「id → 原始列」的對照（list.js 的 cliTools）。不要讀 .installed——那是 modelUiRow 整理後才有的欄位（#394 之後查出 0.1.91 起讀錯）
export const toolFound = tool => Boolean(tool?.binary_found ?? tool?.cmd)
export const cliInstalled = (tools, id) => toolFound(tools?.[id])

export function modelUiRow(catalogItem, tool) {
  const installed = toolFound(tool)
  return {
    ...catalogItem,
    installed,
    installHint: tool?.install_blurb ?? tool?.installHint ?? tool?.install_hint ?? '',
    version: tool?.version ?? '',
  }
}
