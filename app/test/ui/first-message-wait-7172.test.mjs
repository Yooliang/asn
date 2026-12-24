import test from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_MESSAGE_POLL_MS, sendFirstMessageOrNotice, waitForNewPartner } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { LAUNCH_GIVE_UP_MS } from '../../ui/lib/mobile/mobile-launch.mjs'
import { resolveNewTyped } from '../../ui/lib/partner-id.mjs'

const OLD = { id: 'W/p_0123456789abcdef0001', node: 'W', agent: '小幫手', nick: '小幫手', partnerId: 'p_0123456789abcdef0001', status: 'online' }
const NEW = { ...OLD, id: 'W/p_0123456789abcdef0002', partnerId: 'p_0123456789abcdef0002' }

async function launch({ onlineAt, roster = [] }) {
  let t = 0
  const sent = [], shown = []
  const friends = () => [...roster, ...(t >= onlineAt ? [NEW] : [])]
  const target = await waitForNewPartner(() => resolveNewTyped(friends(), 'W', '小幫手', roster.map(f => f.id)), { now: () => t, sleep: async ms => { t += ms } })
  const quietBefore = shown.length
  await sendFirstMessageOrNotice({ target, name: '小幫手', text: '幫我看網站', send: async (id, text) => { sent.push([id, text, t]); return { ok: true } }, show: n => shown.push(n) })
  return { sent, shown, quietBefore, t }
}

test('#7172 夥伴晚上線：等到上線才送第一句話，不跳沒送出', async () => {
  for (const onlineAt of [0, 7_000, 20_000, LAUNCH_GIVE_UP_MS - FIRST_MESSAGE_POLL_MS]) {
    const r = await launch({ onlineAt })
    assert.deepEqual(r.sent, [[NEW.id, '幫我看網站', onlineAt]], String(onlineAt))
    assert.deepEqual(r.shown, [])
  }
})

test('#7172 一直沒上線：等到開窗放棄的時間才提示一次，不說已經開好', async () => {
  const r = await launch({ onlineAt: Infinity })
  assert.equal(r.t, LAUNCH_GIVE_UP_MS)
  assert.deepEqual(r.sent, [])
  assert.equal(r.shown.length, 1)
  assert.match(r.shown[0].body, /還沒上線，第一句話沒有送出/)
  assert.doesNotMatch(r.shown[0].body, /已經開好/)
})

test('#7172 名單上有同名的舊夥伴：等新的那位，不送給舊的', async () => {
  const r = await launch({ onlineAt: 15_000, roster: [OLD] })
  assert.deepEqual(r.sent.map(s => s[0]), [NEW.id])
})
