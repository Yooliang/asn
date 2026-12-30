import { psmOf } from '../roster/roster.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { liveScreenOf } from './partner-state.mjs'

export function overlayLocal(friends, selfNode, locals, cwdOf = new Map(), seenBefore = new Set(), now = Date.now()) {
  if (!Array.isArray(locals) || !selfNode) return null
  if (!locals.length && !(seenBefore && seenBefore.size)) return null
  const byPid = new Map(), byName = new Map()
  for (const w of locals) {
    if (isPartnerId(w?.partner_id)) byPid.set(w.partner_id, w)
    else if (w && typeof w.name === 'string' && w.name) byName.set(w.name, w)
  }
  let next = null
  for (const [id, f] of friends) {
    if (f.node !== selfNode || (f.backendStatus ?? f.status) === 'offline' || f.panel) continue
    const w = (f.partnerId && byPid.get(f.partnerId)) || byName.get(f.agent ?? f.nick)
    if (!w) {
      if (f.status !== 'offline' && f.engine === 'claude' && (seenBefore?.has(f.partnerId) || seenBefore?.has(f.agent ?? f.nick))) {   // 已經標過離線的不重複換（免得每 2 秒重畫一次）
        next ??= new Map(friends)
        next.set(id, { ...f, status: 'offline', contextPct: null, modLoaded: null })
      }
      continue
    }
    const said = { ...w, partner_id: f.partnerId, cwd_label: cwdOf.get(id) ?? '' }
    const { status, needsInput } = liveScreenOf(said, now)
    const psm = psmOf(said, status)
    const pct = Number.isFinite(w.context_pct) && w.context_pct >= 0 && w.context_pct <= 100 ? Math.round(w.context_pct) : f.contextPct ?? null
    const psmNext = cwdOf.has(id) || w.detail ? psm : f.psm
    const elevated = w.elevated === true
    if (status === f.status && psmNext === f.psm && pct === (f.contextPct ?? null) && elevated === (f.elevated === true) && needsInput === (f.needsInput === true)) continue
    next ??= new Map(friends)
    next.set(id, { ...f, status, psm: psmNext, contextPct: pct, elevated, needsInput })
  }
  return next
}

/** 合併頻繁觸發：minGapMs 內再觸發的合併成一次（留一個尾巴補跑），避免門鈴連響時狂拉名單 */
export function coalesced(run, minGapMs, { now = () => Date.now(), setT = setTimeout } = {}) {
  let last = -Infinity
  let timer = null
  let running = false
  let again = false
  const fire = async () => {
    timer = null
    last = now()
    running = true
    try { await run() } finally { running = false }
    if (again) { again = false; trigger() }   // 執行中又有人敲：跑完再補一次，不漏掉最新狀態
  }
  const trigger = () => {
    if (running) { again = true; return }
    if (timer) return
    const wait = Math.max(0, last + minGapMs - now())
    if (wait === 0) void fire()
    else timer = setT(fire, wait)
  }
  return trigger
}
