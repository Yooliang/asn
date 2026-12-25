import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fid, startFakeRelay } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { UNSENT_TEXT, createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { backend, mountPane } from '../helpers/saved-loc-pane.mjs'

const id = fid('W', 'W-政策')
const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

async function world(t) {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }] })
  const base = httpTransport(relay.url, 'T-ASN'), store = memStore(), w = { send: null, ids: [], store }
  t.after(() => relay.close())
  w.boot = async () => {
    const seen = []
    const core = new AsnCore({ transport: { ...base, send: p => { w.ids.push(p.client_id); return w.send ? w.send() : base.send(p) } }, store, selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
    const unsent = createUnsent({ post: createPostText({ hub: null, getCore: () => core }), changed: i => { seen.push(i); core.saveSoon() } })
    core.unsent = unsent
    t.after(() => core.stop())
    await core.start()
    return { core, unsent, seen, rows: () => unsent.rows(id), quit: async () => { await core.flush(); core.stop?.() } }
  }
  return w
}

test('#7111 沒送到的那一則，ASN 重開後還在；重送用原本的編號，送到就收掉也不再存', async t => {
  const w = await world(t)
  w.send = () => Promise.reject(new Error('relay_send 連線失敗'))
  const a = await w.boot()
  await a.unsent.send(id, '斷網時說的', { replySeq: 7 })
  const why = a.rows()[0].why
  await waitFor(() => w.store.data?.unsent?.length === 1, { what: '失敗後不用等關掉就自己存' })
  await a.quit()
  const b = await w.boot()
  assert.deepEqual(b.rows().map(r => [r.text, r.why, r.busy]), [['斷網時說的', why, false]])
  assert.deepEqual(b.seen, [id], '讀回來要叫畫面重畫那個對話')
  const m = await mountPane(backend(), [], { log: b.rows(), extra: () => ({ friend: { id, nick: '政策', status: 'idle' } }) })
  const seen = m.find('.msgs').textContent
  m.unmount()
  assert.match(seen, /斷網時說的.*重送.*修改.*刪除/s)
  assert.equal(b.unsent.saved().unsent[0].opts.replySeq, 7, '回覆的是哪一則也要留著')
  w.send = null
  await b.unsent.act(id, b.rows()[0].n, 'retry')
  assert.equal(b.rows().length, 0)
  assert.equal(w.ids[1], w.ids[0])
  await b.quit()
  assert.equal('unsent' in w.store.data, false)
})

test('#7111 還在送的時候 ASN 就關掉：重開後那一則還在，寫不確定有沒有收到，可以再按', async t => {
  const w = await world(t)
  w.send = () => Promise.reject(new Error('relay_send 連線失敗'))
  const a = await w.boot()
  await a.unsent.send(id, '送到一半', {})
  w.send = () => new Promise(() => {})
  void a.unsent.act(id, a.rows()[0].n, 'retry')
  await a.quit()
  const b = await w.boot()
  assert.deepEqual(b.rows().map(r => [r.text, r.why, r.busy, r.first]), [['送到一半', UNSENT_TEXT.cut, false, false]])
  await b.quit()
})

test('#7111 存檔裡的內容壞掉不當掉；太多太長只留最近的；群組已經收下的不存', async () => {
  const mk = () => createUnsent({ post: async () => ({ ok: false, error: '連線失敗' }), now: () => ++t, newId: () => 'n1' })
  let t = 0
  const out = mk()
  for (const bad of [undefined, null, 'x', {}, [null, 3, { id: 'a' }, { id: 'a', text: 5 }, { text: '沒有對話' }]]) out.restore(bad)
  assert.deepEqual(out.saved(), {})
  out.restore([{ id: 'a', text: '舊的', opts: { clientId: 9, replySeq: 'x', other: 1 } }])
  assert.deepEqual(out.saved().unsent, [{ id: 'a', text: '舊的', opts: { clientId: 'n1' }, why: UNSENT_TEXT.cut, t: 1 }])
  for (let i = 0; i < 60; i++) await out.send('b', `第${i}句`)
  assert.deepEqual([out.saved().unsent.length, out.saved().unsent[0].text, out.saved().unsent.at(-1).text], [50, '第10句', '第59句'])
  await out.send('c', '長'.repeat(199_998))
  assert.equal(out.saved().unsent.length, 1, '加起來太長就先留最近的')
  const room = createUnsent({ post: (i, text, o) => { o.sent(5); return new Promise(() => {}) } })
  void room.send('room:g', '收下了')
  assert.deepEqual(room.saved(), {})
})

test('#7111 名單畫面有接上：存檔時帶著，變動就存', () => {
  const s = src('ui/pages/list/core-roster.mjs')
  assert.match(s, /^core\.unsent = unsent$/m)
  assert.match(s, /changed: id => \{ pushLog\(id\); core\.saveSoon\(\) \}/)
})

test('#7111 重開後同一個對話的幾則都在、順序不變，這次先打的排在後面；語音的重送還是語音', async () => {
  const seen = []
  const post = async (id, text, opts) => { seen.push([text, opts.voice, opts.clientId]); return { ok: false, error: '連不上' } }
  let t = 0
  const make = () => createUnsent({ post, now: () => ++t, newId: () => `id-${++t}` })
  const before = make()
  await before.send('a', '第一句', { voice: true })
  await before.send('a', '第二句')
  await before.send('b', '別人')
  const file = JSON.parse(JSON.stringify(before.saved().unsent))
  const after = make()
  await after.send('a', '剛打的')
  after.restore([...file, null, { id: 'a' }, { id: '', text: '沒有對象' }, { text: '沒有對象' }, { id: 'a', text: '' }, { id: 'a', text: '舊檔沒有別的欄' }])
  const rows = after.rows('a')
  assert.deepEqual(rows.map(r => r.text), ['第一句', '第二句', '舊檔沒有別的欄', '剛打的'])
  assert.equal(new Set(rows.map(r => r.n)).size, 4)
  assert.equal(rows[1].t, before.rows('a')[1].t)
  assert.deepEqual([after.rows('').length, after.rows('b').length, after.rows('沒開過').length], [0, 1, 0])
  await after.act('a', rows[0].n, 'retry')
  assert.deepEqual(seen.at(-1), seen[0])
  assert.equal(seen[0][1], true)
  await after.act('a', rows[0].n, '不認得的按鈕')
  assert.equal(after.rows('a').length, 4)
  after.clear('a')
  assert.deepEqual([after.rows('a').length, after.rows('b').length], [0, 1])
})
