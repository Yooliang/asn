import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { recordSent } from '../../ui/lib/chat/history.mjs'
import { nudgeBody } from '../../ui/lib/chat/text.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore, relayApi } from '../helpers.mjs'

const NAME = 'T-ASN'
const ID = fid('W', 'W-政策')
const THUMB = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAw'
const AT = '2026-12-13T08:00:00Z'
const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]

async function setup(t, extra = {}) {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const base = httpTransport(relay.url, NAME)
  const api = relayApi(relay.url)
  let release
  const gate = new Promise(r => { release = r })
  const transport = { ...base, history: (node, agent, partner_id) => api('chat_history', { method: 'POST', body: { node, agent, partner_id } }), ...extra(gate) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  await core.start()
  t.after(async () => { release(); await core.stop(); await relay.close() })
  return { relay, core, release }
}

const mineRow = (body, extra = {}) => ({ id: U(900), ids: [U(900)], dir: 'me', body, created_at: AT, reply_to: null, delivered_at: null, acked_at: null, ...extra })

test('文字：寄信還沒回來時往來記錄先補進，回來後仍只有一筆，語音標示補上', async t => {
  const { relay, core, release } = await setup(t, gate => ({ send: async () => { await gate; return { id: U(900) } } }))
  relay.historyRows = [mineRow('你好')]
  const pending = core.send(ID, '你好', { voice: true })
  assert.equal(await core.syncHistory(ID, { force: true }), 1)
  assert.equal(core.logOf(ID).filter(m => m.k === 'me').length, 1)
  release()
  assert.equal((await pending).ok, true)
  const mine = core.logOf(ID).filter(m => m.k === 'me')
  assert.equal(mine.length, 1)
  assert.equal(mine[0].id, U(900))
  assert.equal(mine[0].voice, true)
})

test('附件：寄出還沒回來時往來記錄先補進，回來後仍只有一筆，縮圖沒有掉', async t => {
  const { relay, core, release } = await setup(t, gate => ({ sendAttachment: async () => { await gate; return { id: U(900), attachment_id: U(77), name: 'cat.webp', bytes: 1234 } } }))
  relay.historyRows = [mineRow('這張', { attachments: [{ id: U(77), kind: 'image', name: 'cat.webp', mime: 'image/webp', bytes: 1234 }] })]
  const pending = core.sendAttachment(ID, { name: 'cat.webp', data: 'UklG', width: 640, height: 480, thumb: THUMB }, '這張')
  assert.equal(await core.syncHistory(ID, { force: true }), 1)
  release()
  assert.equal((await pending).ok, true)
  const mine = core.logOf(ID).filter(m => m.k === 'me')
  assert.equal(mine.length, 1)
  assert.equal(mine[0].photos.length, 1)
  assert.equal(mine[0].photos[0].thumb, THUMB)
})

test('震動：寄出還沒回來時往來記錄先補進，回來後只有一行提示', async t => {
  const { relay, core, release } = await setup(t, gate => ({ send: async () => { await gate; return { id: U(900) } } }))
  relay.historyRows = [mineRow(nudgeBody(NAME))]
  const pending = core.nudge(ID)
  assert.equal(await core.syncHistory(ID, { force: true }), 1)
  release()
  assert.equal((await pending).ok, true)
  assert.equal(core.logOf(ID).filter(m => m.nudge === true).length, 1)
})

test('recordSent：沒有同編號才新增；同編號只補沒有的欄位、不覆蓋已有的', () => {
  const log = [{ k: 'me', text: '後台的', t: 1, id: 'a' }]
  const hit = recordSent(log, { k: 'me', text: '本機的', t: 2, id: 'a', voice: true })
  assert.equal(log.length, 1)
  assert.equal(hit.text, '後台的')
  assert.equal(hit.voice, true)
  recordSent(log, { k: 'me', text: 'x', t: 3, id: 'b' })
  recordSent(log, { k: 'sys', text: 'y', t: 4 })
  assert.equal(log.length, 3)
})
