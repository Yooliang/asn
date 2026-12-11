// 本機視窗直接讀：名單上「這台電腦」的夥伴，狀態以本機現讀的為準（不繞後台，沒有回報與重拉的延遲）。
// 純函式，瀏覽器與 node 都能跑。locals＝Rust 命令 local_windows 的回傳 [{ name, status, detail, context_pct, elevated }]。
import { psmOf, statusOf } from '../roster/roster.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { RAW_STATUS } from './partner-status.mjs'

/**
 * 把本機現讀的狀態蓋到 friends 上，回傳新的 Map；沒有任何變動回 null（呼叫端就不用重畫）。
 * 只動：節點是自己、後台名單上在線（不是離線）、本機也找得到同名視窗的好友的 status／psm／contextPct。
 * 「後台名單上」看 backendStatus（名單給的原值），不看蓋過之後的 status：本機誤判離線只改 status，下一次本機讀到它就回來。
 * cwdOf：好友 id → 資料夾標籤（後台名單給的），用來重組個人訊息；沒有就只剩說明。
 * seenBefore：本機之前讀到過的視窗名（Set）。名單還說它在線、本機也曾經讀到它、這次卻不見了＝視窗剛關掉，
 * 立刻轉離線，不等後台下一輪名單（關閉／換班接手後不留殘影）。只處理引擎是 claude 的視窗（本機現讀的只有 Claude 視窗，
 * 收發室自己跑的自動回信、其他引擎的條目不在 sessions 裡，不能因此被當成已關閉）。locals 要是「讀成功」的結果，讀失敗不要傳進來。
 */
export function overlayLocal(friends, selfNode, locals, cwdOf = new Map(), seenBefore = new Set()) {
  if (!Array.isArray(locals) || !selfNode) return null
  if (!locals.length && !(seenBefore && seenBefore.size)) return null
  // 本機視窗帶了夥伴代號（partner_id）就照代號對；還沒帶代號的（本機命令還沒回代號）暫時照現名對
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
    const status = statusOf(w.status)
    const psm = psmOf({ cwd_label: cwdOf.get(id) ?? '', detail: w.detail })
    const pct = Number.isFinite(w.context_pct) && w.context_pct >= 0 && w.context_pct <= 100 ? Math.round(w.context_pct) : f.contextPct ?? null
    const psmNext = cwdOf.has(id) || w.detail ? psm : f.psm
    const elevated = w.elevated === true   // 系統管理員身分開的視窗（收發室轉不進去）；本機沒帶這個欄位＝不是
    const needsInput = RAW_STATUS[w.status]?.needsInput === true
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
