import { CANCEL_LOST_TEXT, CANCEL_SENDING_TEXT, LAUNCH_GIVE_UP_MS, LAUNCH_POLL_MS, appearedIn, appearedModel, launchCancelErrorText, launchProgressView, modelUsedOf } from './mobile-launch.mjs'
import { usedModelLabel } from '../launch/remote-launch-models.mjs'
import { createPollMemory } from '../partner/poll-trouble.mjs'
import { LOST_TEXT } from '../partner/partner-ops.mjs'

export const NOT_SEEN_TEXT = '還沒看到新視窗出現在名單上。可以稍後再看看名單。'
export const LAUNCH_CANCEL_WAIT_MS = 150_000

export async function trackLaunch(t, { api, friends, launcherOf, refreshRoster, onUpdate, alive, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const stop = now() + LAUNCH_GIVE_UP_MS
  let used = '', label = ''
  const poll = createPollMemory()
  let lastStuck = '', lastStuckText = ''
  const canCancel = v => t.canCancel === true && !v?.cancelState
  try {
    while (alive() && now() < stop) {
      await sleep(LAUNCH_POLL_MS)
      const row = await poll.read(async () => ((await api.launchers([t.id]))?.launches ?? []).find(l => l.id === t.id))
      if (row?.status === 'ok' || row?.status === 'unconfirmed') await refreshRoster()
      const before = used
      used = modelUsedOf(row, used)
      if (used !== before) label = usedModelLabel(launcherOf(), used)
      const appeared = appearedIn(friends(), t.node, t.name)
      const v = launchProgressView(row, appeared, t.name, appeared ? appearedModel(friends(), t.node, t.name) : '', { used, picked: t.model, label })
      if (!alive()) return false
      lastStuck = appeared ? '' : v.stuck ?? ''
      lastStuckText = lastStuck ? v.text : ''
      onUpdate({ vphase: v.phase, text: appeared || v.cancelState ? v.text : poll.note(v.text), stuck: lastStuck, canCancel: canCancel(v), cancelling: v.phase === 'cancelling' })
      if (v.phase === 'cancelled') return 'cancelled'
      if (appeared) return true
      if (v.phase === 'failed') return false
    }
    if (!alive()) return false
    if (poll.fails) console.info('[ASN] 開新夥伴等不到結果', `最後一次查詢失敗：${poll.why}`)
    onUpdate({ ...(lastStuck ? { vphase: 'waiting', text: lastStuckText } : poll.blind() ? { vphase: 'lost', text: LOST_TEXT } : { vphase: 'waiting', text: NOT_SEEN_TEXT }), stuck: lastStuck, stopped: true, canCancel: t.canCancel === true, cancelling: false })
  } catch (e) {
    console.info('[ASN] 開新夥伴追蹤中斷', String(e?.message ?? e))
    if (alive()) onUpdate({ vphase: 'lost', text: LOST_TEXT, stopped: true, canCancel: t.canCancel === true, cancelling: false })
  }
  return false
}

export async function cancelLaunch(t, { api, friends = () => [], refreshRoster = async () => {}, onUpdate, alive, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  onUpdate({ vphase: 'cancelling', text: CANCEL_SENDING_TEXT, stuck: t.stuck ?? '', stopped: false, canCancel: false, cancelling: true })
  let sent
  try {
    sent = await api.launchCancel(t.id)
  } catch (e) {
    console.info('[ASN] 取消開窗沒送出', String(e?.message ?? e))
    if (alive()) onUpdate({ vphase: t.vphase && t.vphase !== 'cancelling' ? t.vphase : 'waiting', text: launchCancelErrorText(e), stuck: t.stuck ?? '', stopped: t.stopped === true, canCancel: true, cancelling: false })
    return 'error'
  }
  if (sent?.cancel_status === 'done' && (sent.cancel_outcome === 'closed' || sent.cancel_outcome === 'gone')) {
    const v = launchProgressView({ status: 'failed', ...sent }, false, t.name)
    if (alive()) onUpdate({ vphase: v.phase, text: v.text, stuck: '', stopped: false, canCancel: false, cancelling: false })
    return 'cancelled'
  }
  const stop = now() + LAUNCH_CANCEL_WAIT_MS
  const poll = createPollMemory()
  while (alive() && now() < stop) {
    const row = await poll.read(async () => ((await api.launchers([t.id]))?.launches ?? []).find(l => l.id === t.id))
    if (row?.status === 'ok' || row?.status === 'unconfirmed') await refreshRoster()
    const appeared = appearedIn(friends(), t.node, t.name)
    const v = launchProgressView(row, appeared, t.name)
    if (!alive()) return false
    if (v.cancelState === 'done' || v.phase === 'failed' || appeared) {
      onUpdate({ vphase: v.phase, text: v.text, stuck: appeared ? '' : v.stuck ?? t.stuck ?? '', stopped: v.phase === 'cancelled' || v.phase === 'failed' || appeared ? false : t.stopped === true, canCancel: false, cancelling: false })
      return v.phase === 'cancelled' ? 'cancelled' : 'refused'
    }
    onUpdate({ vphase: 'cancelling', text: poll.note(CANCEL_SENDING_TEXT), stuck: t.stuck ?? '', stopped: false, canCancel: false, cancelling: true })
    await sleep(LAUNCH_POLL_MS)
  }
  if (!alive()) return false
  if (poll.fails) console.info('[ASN] 取消開窗等不到結果', `最後一次查詢失敗：${poll.why}`)
  onUpdate({ vphase: 'lost', text: CANCEL_LOST_TEXT, stuck: t.stuck ?? '', stopped: true, canCancel: true, cancelling: false })
  return 'lost'
}
