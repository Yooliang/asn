import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { repoDir, sleep } from './_helpers.mjs'
import { linkWorld } from './_link-world.mjs'

const TAKEN = '即時連線：送東西也走這條'
const WAIT = 400, REST = 1500, TICK = 700
const swap = (from, to) => text => {
  assert.equal(text.split(from).length, 2, from)
  return text.replace(from, () => to)
}
const quick = {
  'link-core.mjs': swap('timeoutMs: 8000', `timeoutMs: ${WAIT}`),
  'link-line.mjs': swap('LINK_REST_MS = 5 * 60_000', `LINK_REST_MS = ${REST}`),
}
const tick = { 'recv.mjs': swap('void tellSenders() }, 60_000)', `void tellSenders() }, ${TICK})`) }
const ON = { ASN_CLOUD_LINK: '1' }
const said = (w, text) => w.log().split(text).length - 1
const run = (name, options, fn) => test(name, async () => {
  const w = await linkWorld({ bell: true, layer: true, uplink: true, ...options, env: { ...ON, ...options.env }, edit: { ...quick, ...options.edit } })
  try { await fn(w) } finally { await w.close() }
})
const taken = async (w, n = 1) => { await w.until(() => said(w, TAKEN) >= n, `第 ${n} 次開放`); await w.quiet(); return w.st.reqs.length }
const pulled = async (w, i, body = `第 ${i} 封`) => {
  w.st.mail(i, { body })
  w.ring({ kind: 'mail' })
  await w.until(() => w.rows().some(r => r.body === body), body)
  await w.until(() => w.st.mails.every(m => m.acked), '確認收到')
}

run('#6206 連線接著：拉信、確認、群組、名單、在線都從連線送；後台收到的動作、參數和內容，跟一般請求那一趟一模一樣', { edit: tick }, async w => {
  const before = await taken(w)
  await pulled(w, 1)
  w.st.room('g1', ['cloudx~Agent'])
  w.st.rooms[0].mine[0].read_seq = 0
  w.st.roomMsg('g1', { body: '群組的一句' })
  w.ring({ kind: 'room' })
  await w.until(() => ['inbox', 'ack', 'room_list', 'room_read', 'roster', 'asn_presence'].every(a => w.ways(before).link.includes(a)), '每一種都走過連線')
  assert.deepEqual(w.ways(before).https, [])
  const seen = way => new Map(w.st.reqs.filter(r => (r.ua === 'by-link') === way).map(({ action, method, query, body }) => [action, JSON.stringify({ method, query: Object.entries(query).sort(), body: action === 'asn_presence' ? Object.keys(body) : body })]))
  const [link, https] = [seen(true), seen(false)]
  for (const action of ['whoami', 'inbox', 'room_list', 'roster', 'asn_presence']) assert.equal(link.get(action), https.get(action), action)
  assert.deepEqual(w.st.reqs.findLast(r => r.action === 'ack').body, { ids: w.rows().map(r => r.id) })
})

run('#6206 後台沒開放從連線送：問候沒有回應就全部走一般請求，收信照舊', { uplink: false }, async w => {
  await w.until(() => said(w, '送東西還不能走這條（fallback）') === 1, '問候逾時')
  await pulled(w, 1)
  assert.deepEqual(w.ways().link, [])
  assert.deepEqual([...new Set(w.conns[0].got.filter(f => f.t === 'req').map(f => f.a))], ['whoami'])
})

run('#6206 送到一半沒有回應：能重送的改走一般請求、信不漏；之後先不走這條，過一陣子問候有回再恢復', {}, async w => {
  await taken(w)
  const real = w.layer.uplink
  w.layer.uplink = async () => {}
  const from = w.st.reqs.length
  await pulled(w, 1)
  assert.deepEqual(w.ways(from).link, [])
  assert.ok(w.ways(from).https.includes('inbox') && w.ways(from).https.includes('ack'))
  assert.equal(w.conns[0].got.filter(f => f.t === 'req' && f.a === 'ack').length, 0)
  w.layer.uplink = real
  const back = await taken(w, 2)
  await pulled(w, 2)
  assert.deepEqual(w.ways(back).https, [])
  assert.equal(w.rows().length, 2)
})

run('#6206 不能重送的動作沒有回應：不再打第二次，記一行，下一輪照常', { edit: tick }, async w => {
  const from = await taken(w)
  const real = w.layer.uplink
  w.layer.uplink = async (ws, msg) => { if (msg.a === 'whoami') await real.call(w.layer, ws, msg) }
  await w.until(() => /roster.*沒有等到結果/.test(w.log()), '名單沒有結果')
  assert.match(w.log(), /即時連線：roster 沒有等到結果（timeout），這次不再送/)
  const lost = w.conns[0].got.filter(f => f.t === 'req' && f.a === 'roster').length
  await w.until(() => w.ways(from).https.includes('roster'), '下一輪改走一般請求')
  assert.equal(w.conns[0].got.filter(f => f.t === 'req' && f.a === 'roster').length, lost)
})

run('#6206 連線斷了：當下改走一般請求；接回來再走連線', {}, async w => {
  await taken(w)
  const from = w.st.reqs.length
  w.conns[0].drop()
  await w.until(() => w.conns.length === 2, '重連')
  const again = await taken(w, 2)
  assert.ok(w.ways(from).https.includes('link_token') && w.ways(from).https.includes('inbox'))
  await pulled(w, 1)
  assert.deepEqual(w.ways(again).https, [])
})

run('#6206 後台不認得這條連線、說忙、說這件只收一般請求：改走一般請求，不當成金鑰失效也不結束', {}, async w => {
  await taken(w)
  for (const [i, [status, error]] of [[401, 'unauthorized'], [429, 'busy'], [403, 'https_only']].entries()) {
    w.uplinkAnswer = () => [status, { error }]
    const from = w.st.reqs.length
    await pulled(w, i + 1)
    assert.ok(w.ways(from).https.includes('inbox'), error)
    assert.equal(w.child.exitCode, null, error)
  }
  assert.equal(said(w, TAKEN), 1)
})

run('#8800 連線接著時帳號停用：兩條路都說停用，不停住；恢復後自己收到新信', {}, async w => {
  const paused = [401, { error: 'unauthorized', reason: 'unknown', code: 'tenant_inactive' }]
  await taken(w)
  w.uplinkAnswer = () => paused
  w.st.extra = () => paused
  w.ring({ kind: 'mail' })
  await w.until(() => said(w, '這個帳號目前停用中') >= 4, '連續好幾次都說停用', 40_000)
  assert.deepEqual([fs.existsSync(w.file('recv.halt')), w.child.exitCode], [false, null])
  w.uplinkAnswer = null
  w.st.extra = null
  await pulled(w, 1)
})

run('#6206 後台從連線明確拒絕：照一般請求的錯誤處理，不改路再打一次', {}, async w => {
  await taken(w)
  w.uplinkAnswer = action => (action === 'inbox' ? [500, { error: 'internal' }] : null)
  const from = w.st.reqs.length
  w.ring({ kind: 'mail' })
  await w.until(() => /inbox HTTP 500 internal/.test(w.log()), '記下拒絕')
  await sleep(WAIT / 4)
  assert.ok(!w.ways(from).https.includes('inbox'))
})

run('#6206 問候沒有回應：連線還在就過一陣子再問，後台好了自己恢復，不用等斷線；同一個原因只記一行', {}, async w => {
  const real = w.layer.uplink
  await taken(w)
  w.layer.uplink = async () => {}
  await pulled(w, 1)
  const asked = () => w.conns[0].got.filter(f => f.t === 'req' && f.a === 'whoami').length
  const before = asked()
  await w.until(() => asked() >= before + 4, '沒回也一直問候', REST * 8)
  assert.equal(said(w, '送東西還不能走這條'), 1)
  w.layer.uplink = real
  await taken(w, 2)
  assert.equal(w.conns.length, 1)
})

run('#6206 問候回來的不是自己這個節點：不走這條', { answer: action => (action === 'whoami' ? [200, { node: 'someone' }] : null) }, async w => {
  await w.until(() => said(w, '送東西還不能走這條') === 1, '不開放')
  await pulled(w, 1)
  assert.deepEqual(w.ways().link, [])
})

run('#6206 連線那頭一直說沒有結果或自己出錯：名單和在線不會卡死，下一輪改走一般請求', { edit: tick }, async w => {
  for (const [n, [status, error]] of [[502, 'unreachable'], [500, 'internal']].entries()) {
    w.uplinkAnswer = null
    const from = await taken(w, n + 1)
    w.uplinkAnswer = action => (action === 'roster' ? [status, { error }] : null)
    await w.until(() => w.ways(from).https.includes('roster'), `${error} 之後名單照送`)
  }
})

run('#6206 從連線回來的錯誤和回應，判斷跟一般請求一樣：沒有群組權限就安靜略過，不是 ASN 的回應不當成空信箱', {}, async w => {
  await taken(w)
  w.uplinkAnswer = action => (action === 'inbox' ? [200, {}] : null)
  const from = w.st.reqs.length
  w.ring({ kind: 'mail' })
  await w.until(() => /inbox 收到的不是 ASN 的回應/.test(w.log()), '認出不是 ASN 的回應')
  w.uplinkAnswer = action => (action === 'room_list' ? [403, { error: 'forbidden' }] : null)
  const lists = () => w.conns[0].got.filter(f => f.a === 'room_list').length
  const had = lists()
  await w.quiet()
  w.ring({ kind: 'room' })
  await w.until(() => lists() > had, '問過群組')
  await sleep(WAIT)
  assert.ok(!/room_list HTTP 403/.test(w.log()))
  assert.deepEqual(w.ways(from).https, [])
})

test('#6206 哪些動作可以重送和後台同一份', () => {
  const { safe, unless, keyed } = JSON.parse(fs.readFileSync(path.join(repoDir, 'supabase/functions/_shared/action_retry.json'), 'utf8'))
  const mine = /^export const RETRY = (.+)$/m.exec(fs.readFileSync(path.join(repoDir, 'plugins/cloud-agent/node/link.mjs'), 'utf8'))
  assert.deepEqual(JSON.parse(mine[1]), { safe, unless, keyed })
})
