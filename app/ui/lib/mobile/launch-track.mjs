// 手機「開新夥伴」送出後追進度的迴圈（原本在 pages/m/use-ops-requests.mjs，#3105 搬出來才測得到）。
// 進度字在 mobile-launch.mjs 的 launchProgressView；查不到時怎麼辦在 partner/poll-trouble.mjs。node 與瀏覽器都能跑，不碰 DOM。
import { LAUNCH_GIVE_UP_MS, LAUNCH_POLL_MS, appearedIn, appearedModel, launchProgressView, modelUsedOf } from './mobile-launch.mjs'
import { usedModelLabel } from '../launch/remote-launch-models.mjs'
import { createPollMemory } from '../partner/poll-trouble.mjs'
import { LOST_TEXT } from '../partner/partner-ops.mjs'

export const NOT_SEEN_TEXT = '還沒看到新視窗出現在名單上。可以稍後再看看名單。'

// t＝{ id, node, name, model }。alive() 回 false 就停手；onUpdate({ vphase, text }) 每輪呼叫。新視窗出現在名單上回 true。
// 到上限停下的那一次多帶 stopped: true：之後不會再更新，這次開窗不再算「還在開」（#3115）
// vphase 'lost'：到上限時只是查不到，那台可能早就開好了，所以畫面不能給「再試一次」（再開一次會多出一位）
export async function trackLaunch(t, { api, friends, launcherOf, refreshRoster, onUpdate, alive, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const stop = now() + LAUNCH_GIVE_UP_MS
  let used = '', label = ''   // 那台回報的實際型號（model_used）：這一輪沒查到時沿用之前的，不拿選的值頂替；label＝它的顯示名（用那台的清單查，查不到就是代號本身）
  const poll = createPollMemory()
  let lastStuck = '', lastStuckText = ''
  try {
    while (alive() && now() < stop) {
      await sleep(LAUNCH_POLL_MS)
      const row = await poll.read(async () => ((await api.launchers([t.id]))?.launches ?? []).find(l => l.id === t.id))
      if (row?.status === 'ok' || row?.status === 'unconfirmed') await refreshRoster()
      const before = used
      used = modelUsedOf(row, used)
      if (used !== before) label = usedModelLabel(launcherOf(), used)   // 只在拿到新的型號時查一次（查不到的 console 記錄不會每 3 秒重複）
      const appeared = appearedIn(friends(), t.node, t.name)
      const v = launchProgressView(row, appeared, t.name, appeared ? appearedModel(friends(), t.node, t.name) : '', { used, picked: t.model, label })
      if (!alive()) return false
      lastStuck = appeared ? '' : v.stuck ?? ''
      lastStuckText = lastStuck ? v.text : ''
      onUpdate({ vphase: v.phase, text: appeared ? v.text : poll.note(v.text), stuck: lastStuck })
      if (appeared) return true
      if (v.phase === 'failed') return false
    }
    if (!alive()) return false
    if (poll.fails) console.info('[ASN] 開新夥伴等不到結果', `最後一次查詢失敗：${poll.why}`)
    onUpdate({ ...(lastStuck ? { vphase: 'waiting', text: lastStuckText } : poll.blind() ? { vphase: 'lost', text: LOST_TEXT } : { vphase: 'waiting', text: NOT_SEEN_TEXT }), stuck: lastStuck, stopped: true })
  } catch (e) {
    console.info('[ASN] 開新夥伴追蹤中斷', String(e?.message ?? e))
    if (alive()) onUpdate({ vphase: 'lost', text: LOST_TEXT, stopped: true })
  }
  return false
}
