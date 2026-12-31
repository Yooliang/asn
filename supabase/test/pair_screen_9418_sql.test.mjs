import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { makeRelayApi } from '../../app/ui/lib/core/tauri.mjs'
import { createDmState, withPairs } from '../../app/ui/lib/chat/pair-transport.mjs'
import { nudgeBody } from '../../app/ui/lib/chat/text.mjs'
import { bytesBase64, sendAttachment } from '../../app/ui/lib/web/web-attach.mjs'
import { WEB_WINDOW_NAME } from '../../app/ui/lib/web/web-presence.mjs'
import { pairRequest, sendBody } from '../../app/ui/lib/web/web-requests.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { U1, T1, WEB, W1 } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const BASE = 'https://relay.example.test/relay'
const TO = { to_node: W1, to_agent: 'p01' }
const FILE = { ...TO, kind: 'file', name: '報價.txt', data: bytesBase64(new TextEncoder().encode('abc')) }

async function browser(w) {
  const st = { sent: [], lose: null, stop: null }
  const backend = { call: async (action, { body } = {}) => {
    if (action === 'attach_commit') return { ok: true }
    if (action === 'attach_init') {
      const id = randomUUID()
      await w.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status) values ($1, '${T1}', '${WEB}', $2, $3, $4, $5, $6, 'ready')`, [id, body.kind, body.mime, body.name, body.bytes, `p/${id}`])
      return { id, upload_url: `${BASE}/up` }
    }
    st.sent.push(action)
    if (st.stop === action) throw new Error('連線失敗')
    const r = await w.e.call(WEB, U1, action, body)
    if (r.status !== 200) throw Object.assign(new Error(`${action} HTTP ${r.status} ${r.body?.error ?? ''}`), { status: r.status, backendCode: r.body?.error })
    if (st.lose === action) { st.lose = null; throw new Error('連線失敗：逾時') }
    return r.body
  } }
  const commands = {
    relay_rooms: () => backend.call('room_list'),
    relay_send: args => backend.call('send', { body: sendBody(args) }),
    relay_send_attachment: ({ payload }) => sendAttachment({ backend, base: BASE, fetchFn: async () => ({ ok: true }) }, payload, { sendBody }),
    relay_pair: args => { const { action, body } = pairRequest(args); return backend.call(action, { body }) },
  }
  const api = makeRelayApi((cmd, args) => commands[cmd](args))
  const start = async () => {
    const dm = createDmState()
    dm.note(await api.rooms())
    return withPairs(api, { dm })
  }
  return Object.assign(st, { start })
}

const talk = async w => {
  const web = await browser(w)
  const first = await web.start()
  await first.send({ ...TO, nudge: true, person: true, expects_reply: false })
  const heard = await w.ai1.send((await w.w1.pull())[0].from_node, null, '要哪一版？', { expects_reply: true })
  const again = await web.start()
  const file = await again.sendAttachment({ ...FILE, person: true, reply_to: heard.body.id, caption: '這一版', client_id: randomUUID() })
  const late = await web.start()
  await late.send({ ...TO, body: '收到了嗎', person: true, reply_to: heard.body.id, expects_reply: true })
  const got = (await w.w1.pull()).map(m => ({ body: m.body, answers: m.reply_to === heard.body.id, wants: m.expects_reply, files: (m.attachments ?? []).map(a => a.name) }))
  return { web, file, got }
}

const WANT = [
  { body: nudgeBody(WEB_WINDOW_NAME), answers: false, wants: false, files: [] },
  { body: '〔檔案〕報價.txt\n這一版', answers: true, wants: true, files: ['報價.txt'] },
  { body: '收到了嗎', answers: true, wants: true, files: [] },
]

test('#9418 震動、傳檔案、回重開以前的信：都寄進同一個房間，不再用舊的寄信；收件的看到的跟開關關著時一樣', { skip }, async () => {
  const on = await world(), off = await world({ on: false })
  const a = await talk(on), b = await talk(off)
  assert.deepEqual(a.got, WANT)
  assert.deepEqual(b.got, WANT)
  assert.deepEqual(a.web.sent, ['room_list', 'pair_open', 'room_post', 'room_list', 'pair_open', 'room_read', 'room_post', 'room_list', 'pair_open', 'room_read', 'room_post'])
  assert.deepEqual(b.web.sent.filter(a => a !== 'room_list'), ['send', 'send', 'send'])
  const said = await on.letters()
  assert.equal(new Set(said.map(m => m.room_id)).size, 1)
  assert.deepEqual(said.map(m => [m.from_node === WEB, m.reply_to_seq === null ? null : Number(m.reply_to_seq)]), [[true, null], [false, null], [true, 2], [true, 2]])
  assert.deepEqual([await on.stored(), (await off.letters()).length], [0, 0])
  assert.equal(a.file.id, said[2].legacy_id)
})

test('#9418 檔案其實寄到了、回應沒回來，再按一次重送：只有一則，檔案也只有一份', { skip }, async () => {
  const w = await world(), web = await browser(w), t = await web.start(), item = { ...FILE, person: true, client_id: randomUUID() }
  web.lose = 'room_post'
  await assert.rejects(t.sendAttachment(item), /逾時/)
  const r = await t.sendAttachment(item)
  const got = await w.w1.pull()
  assert.deepEqual(got.map(m => [m.id, m.attachments.map(a => a.name)]), [[r.id, ['報價.txt']]])
  assert.deepEqual(web.sent, ['room_list', 'pair_open', 'room_post', 'pair_open', 'room_post'])
})

test('#9418 開關打開前其實寄到了、回應沒回來，打開後再按重送：還是同一則，不會說沒寄成', { skip }, async () => {
  const w = await world({ on: false }), web = await browser(w), item = { ...FILE, person: true, client_id: randomUUID() }
  web.lose = 'send'
  await assert.rejects((await web.start()).sendAttachment(item), /逾時/)
  await w.turn(true)
  const r = await (await web.start()).sendAttachment(item)
  const got = await w.w1.pull()
  assert.deepEqual(got.map(m => [m.id, m.attachments.map(a => a.name)]), [[r.id, ['報價.txt']]])
  assert.deepEqual(web.sent, ['room_list', 'send', 'room_list', 'pair_open', 'room_post', 'send'])
})

test('#9418 看要回的是哪一封時，不會把對話標成看過', { skip }, async () => {
  const w = await world(), web = await browser(w)
  const t = await web.start()
  await t.send({ ...TO, body: '開頭', person: true, expects_reply: false })
  const me = (await w.w1.pull())[0].from_node
  const heard = await w.ai1.send(me, null, '第一封', {})
  await w.ai1.send(me, null, '第二封', {})
  const read = () => w.e.call(WEB, U1, 'room_list').then(r => r.body.pairs[0].read_seq)
  const before = await read(), late = await web.start()
  web.sent.length = 0
  web.stop = 'room_post'
  await assert.rejects(late.send({ ...TO, body: '回第一封', person: true, reply_to: heard.body.id, expects_reply: false }))
  assert.deepEqual([web.sent, await read()], [['pair_open', 'room_read', 'room_post'], before])
})
