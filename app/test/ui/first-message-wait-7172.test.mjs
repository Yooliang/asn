import test from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_MESSAGE_POLL_MS, createFirstMessages, sendFirstMessageOrNotice, waitForNewPartner } from '../../ui/lib/partner/partner-launch-notify.mjs'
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

async function reopen({ again, name = '小幫手', onlineAt = 131_000 }) {
  let t = 0
  const sent = [], shown = [], sleepers = []
  const online = () => (t >= onlineAt ? [NEW, { ...NEW, id: 'W/p_0123456789abcdef0003', partnerId: 'p_0123456789abcdef0003', agent: '第二位', nick: '第二位' }] : [])
  const wait = find => waitForNewPartner(find, { now: () => t, sleep: ms => new Promise(r => sleepers.push([t + ms, r])) })
  const sendWhenOnline = createFirstMessages({ wait })
  const start = (who, text) => sendWhenOnline({
    name: who, text, find: () => resolveNewTyped(online(), 'W', who, []),
    deliver: target => sendFirstMessageOrNotice({ target, name: who, text, send: async (id, body) => { sent.push(body); return { ok: true } }, show: n => shown.push(n.body) }),
  })
  const until = async end => {
    for (; t <= end; t += FIRST_MESSAGE_POLL_MS) {
      for (const [at, wake] of sleepers.splice(0)) { if (at <= t) wake(); else sleepers.push([at, wake]) }
      await new Promise(r => setImmediate(r))
    }
  }
  const all = [start('小幫手', '甲')]
  await until(125_000)
  if (again !== undefined) all.push(start(name, again))
  await until(125_000 + LAUNCH_GIVE_UP_MS + FIRST_MESSAGE_POLL_MS)
  await Promise.all(all)
  return { sent, shown }
}

test('#7172 還沒上線就用同名再開一次：只送最後一次填的，前一次的作廢；留空就不送', async () => {
  assert.deepEqual(await reopen({ again: '甲' }), { sent: ['甲'], shown: [] })
  assert.deepEqual(await reopen({ again: '乙' }), { sent: ['乙'], shown: [] })
  assert.deepEqual(await reopen({ again: '' }), { sent: [], shown: [] })
  assert.deepEqual(await reopen({ again: '乙', name: ' 小幫手 ' }), { sent: ['乙'], shown: [] }, '前後有空白也是同一個名字')
})

test('#7172 開的是另一個名字，或沒有再開：各送各的', async () => {
  assert.deepEqual(await reopen({}), { sent: ['甲'], shown: [] })
  assert.deepEqual((await reopen({ again: '乙', name: '第二位' })).sent.sort(), ['乙', '甲'])
})
