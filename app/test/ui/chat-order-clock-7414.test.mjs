import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { mergeHistory, olderCursor } from '../../ui/lib/chat/history.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const FID = fid('W', 'W-政策')
const BASE = Date.parse('2026-10-20T00:00:00Z')
const sec = n => BASE + n * 1000
const row = (i, dir, body, s) => ({ id: U(i), ids: [U(i)], dir, body, created_at: new Date(sec(s)).toISOString() })
const texts = log => log.map(m => m.text)

const HERE = [row(1, 'me', '問一', 0), row(2, 'them', '答一', 5), row(3, 'me', '問二', 8), row(4, 'them', '答二', 14)]
const ELSEWHERE = [row(5, 'me', '別台問的三', 20), row(6, 'them', '答三', 26)]
const localLog = off => HERE.map(r => ({ k: r.dir, text: r.body, id: r.id, t: Date.parse(r.created_at) + (r.dir === 'me' ? off * 1000 : 0) }))

for (const off of [20, 600, -20, -600]) {
  test(`這台的時間差 ${off} 秒，別台聊過再補回來，順序仍是一問一答`, () => {
    const { log, added } = mergeHistory(localLog(off), [...HERE, ...ELSEWHERE])
    assert.deepEqual(texts(log), ['問一', '答一', '問二', '答二', '別台問的三', '答三'])
    assert.equal(added, 2)
    assert.equal(log[0].t, sec(0))
  })
}

test('沒有新的可補也把自己那幾句換成後台的時間，已經亂掉的排回來', () => {
  const messy = localLog(600).sort((a, b) => a.t - b.t)
  assert.deepEqual(texts(messy), ['答一', '答二', '問一', '問二'])
  const r = mergeHistory(messy, HERE)
  assert.deepEqual(texts(r.log), ['問一', '答一', '問二', '答二'])
  assert.deepEqual([r.added, r.moved], [0, true])
})

test('時間都對的時候原封不動；收到的信和其他欄位不改', () => {
  const log = localLog(0)
  const same = mergeHistory(log, HERE)
  assert.equal(same.log, log)
  assert.deepEqual([same.added, same.moved], [0, false])
  const mine = [{ ...localLog(20)[0], ackedAt: 'x', voice: true }]
  assert.deepEqual(mergeHistory(mine, HERE.slice(0, 1)).log, [{ ...mine[0], t: sec(0) }])
  const them = [{ ...localLog(0)[1], t: sec(5) + 3 }]
  assert.equal(mergeHistory(them, HERE.slice(1, 2)).log[0].t, sec(5) + 3)
})

test('自己寄的震動提示列也換成後台的時間', () => {
  const log = [{ k: 'sys', text: '你敲了對方', rid: U(1), t: sec(900) }]
  assert.equal(mergeHistory(log, [row(1, 'me', '問一', 0)]).log[0].t, sec(0))
})

test('核心：時間快 10 分鐘的設備寄出、收到，再補記錄，畫面與存檔都是一問一答；往上捲不會跳過', async () => {
  const relay = await startFakeRelay({ node: 'T', members: [
    { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] },
    { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
  ] })
  let served = []
  const core = new AsnCore({ transport: { ...httpTransport(relay.url, NAME), history: async () => ({ messages: served }) }, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  try {
    await core.start()
    core.logs.set(FID, localLog(600))
    served = HERE
    let changed = 0
    core.on('log', id => { if (id === FID) changed++ })
    assert.equal(await core.syncHistory(FID, { force: true }), 0)
    assert.equal(changed, 1)
    assert.deepEqual(core.logOf(FID).map(m => m.t), [0, 5, 8, 14].map(sec))
    assert.equal(await core.syncHistory(FID, { force: true }), 0)
    assert.equal(changed, 1)
    served = [...HERE, ...ELSEWHERE]
    assert.equal(await core.syncHistory(FID, { force: true }), 2)
    assert.deepEqual(texts(core.logOf(FID)), ['問一', '答一', '問二', '答二', '別台問的三', '答三'])
    core.logs.set(FID, localLog(-600))
    served = [row(0, 'them', '更早的', -30), ...HERE]
    await core.syncHistory(FID, { force: true })
    assert.equal(olderCursor(core.logOf(FID)), sec(-30))
    core.logs.set(FID, localLog(600))
    served = [HERE[0]]
    assert.equal((await core.loadOlder(FID)).added, 0)
    assert.equal(core.logOf(FID).find(m => m.text === '問一').t, sec(0))
  } finally { await core.stop().catch(() => {}); await relay.close() }
})
