import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createBackend, RESEND_WAITS_MS } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const NODE = 'n_abc123'
const FILE_ID = '11111111-1111-4111-8111-111111111111'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const answer = (status, json) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) })

function rig(bad, { action = 'send', timeoutMs } = {}) {
  const letters = new Map(), calls = [], left = [...bad]
  const fetchFn = async (url, init = {}) => {
    const called = new URL(url).searchParams.get('action')
    if (!called) return { ok: true, status: 200 }
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ called, body })
    const mode = called === action ? left.shift() : undefined
    if (mode === 'offline') throw new TypeError('Failed to fetch')
    if (typeof mode === 'number') return answer(mode, { error: 'internal' })
    if (called === 'send') letters.set(body.client_id, letters.get(body.client_id) ?? { ...body, id: `m${letters.size + 1}` })
    if (mode === 'lost') throw new TypeError('network connection lost')
    if (mode === 'cut') return { ...answer(200, {}), text: async () => { throw new TypeError('cut') } }
    if (called === 'attach_init') return answer(200, { id: FILE_ID, upload_url: `${BASE}/up` })
    if (called === 'send') return answer(200, { id: letters.get(body.client_id).id })
    return answer(200, { seq: 1 })
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('a.b.c')
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {}, resendWaitsMs: [0, 0, 0], ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  const host = createWebHost({ storage: memory(), backend, base: BASE, fetchFn, releases: async () => [] })
  return { host, letters, calls, sent: () => calls.filter(c => c.called === action) }
}
const text = r => r.host.invoke('relay_send', { payload: { to_node: NODE, body: '你好', expects_reply: true } })
const file = r => r.host.invoke('relay_send_attachment', { payload: { to_node: NODE, kind: 'file', name: 'a.txt', data: btoa('abc'), caption: '', expects_reply: true } })

for (const mode of ['lost', 'cut', 'offline', 502, 503, 504]) {
  test(`#7201 寄信遇到 ${mode}：用同一個編號再寄，對方只有一份`, async () => {
    for (const go of [text, file]) {
      const r = rig([mode, mode])
      assert.equal((await go(r)).id, 'm1')
      assert.equal(r.letters.size, 1)
      assert.equal(r.sent().length, 3)
      assert.equal(new Set(r.sent().map(c => JSON.stringify(c.body))).size, 1, '內文、編號、附件都是同一份')
    }
  })
}

test('#7201 後台明白說不行的（500、429、400、401）不再寄', async () => {
  for (const status of [500, 429, 400, 401]) {
    const r = rig([status, status])
    await assert.rejects(text(r))
    assert.equal(r.sent().length, 1, String(status))
  }
})

test('#7201 一直連不上：試完固定次數就說，跟電腦版同樣的間隔', async () => {
  const r = rig(Array(9).fill('offline'))
  await assert.rejects(text(r), /連不上 ASN/)
  assert.equal(r.sent().length, 4)
  assert.deepEqual([...RESEND_WAITS_MS], [200, 500, 1000])
})

test('#7201 已經等滿一次逾時的時間就不再等下一輪', async () => {
  const r = rig(Array(9).fill('offline'), { timeoutMs: 0 })
  await assert.rejects(text(r))
  assert.equal(r.sent().length, 1)
})

test('#9418 震動和檔案寄進兩人對話，回應掉了也用同一個編號再寄；收到的不是 ASN 的回應時也一樣；群組不會', async () => {
  const room = 'dm-0123456789abcdef0123', client_id = FILE_ID
  const nudge = r => r.host.invoke('relay_pair', { action: 'room_post', body: { room, nudge: true, client_id, expects_reply: false } })
  const attach = (r, to = room) => r.host.invoke('relay_send_attachment', { payload: { room: to, kind: 'file', name: 'a.txt', data: btoa('abc'), client_id } })
  for (const go of [nudge, attach]) {
    for (const mode of ['lost', 'cut', 502]) {
      const r = rig([mode], { action: 'room_post' })
      assert.equal((await go(r)).seq, 1)
      assert.deepEqual(r.sent().map(c => c.body.client_id), [client_id, client_id])
    }
  }
  const group = rig(['lost'], { action: 'room_post' })
  await assert.rejects(attach(group, 'g1'))
  assert.equal(group.sent().length, 1)
})

test('#9418 兩人對話剛關掉，改走舊路時同一個檔案不再上傳一次；群組被拒絕照舊重新上傳', async () => {
  const pair = { room: 'dm-0123456789abcdef0123' }, group = { room: 'g1' }, mail = { to_node: NODE }
  for (const [first, ups] of [[pair, 1], [group, 2]]) {
    const r = rig([404], { action: 'room_post' })
    const go = to => r.host.invoke('relay_send_attachment', { payload: { ...to, kind: 'file', name: 'a.txt', data: btoa('abc'), client_id: `22222222-2222-4222-8222-22222222222${ups}` } })
    await assert.rejects(go(first))
    assert.equal((await go(mail)).id, 'm1')
    assert.equal(r.calls.filter(c => c.called === 'attach_init').length, ups)
  }
})

test('#7201 沒有編號、後台分不出重複的動作（群組發話）不自動再寄', async () => {
  const r = rig(['lost', 'lost'], { action: 'room_post' })
  await assert.rejects(r.host.invoke('relay_room_post', { body: { room: 'r1', body: '嗨' } }))
  assert.equal(r.sent().length, 1)
})
