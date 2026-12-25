import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { memStore } from '../helpers.mjs'
import { fid, withCodes } from '../fake-relay.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnCore } = await import('../../ui/lib/core/core.mjs')
const { createSendAttachTo } = await import('../../ui/lib/photo/attach-send.mjs')

const A = fid('W', 'W-甲')
const FULL = '這台設備的照片空間滿了（照片保存 30 天後自動清掉），晚點再傳。'
const fileOf = (name, type = 'text/plain') => new File(['abc'], name, { type })

async function open(t, { id = A, hub = null, send = async () => { throw new Error('attachment HTTP 413 quota_exceeded') } } = {}) {
  const list = async () => ({ members: [withCodes({ id: 'W', name: '辦公室', agents: [{ name: 'W-甲', status: 'idle', cwd_label: 'x' }], offline_agents: [], archived_keys: [] })] })
  const core = new AsnCore({ transport: { list, inbox: async () => ({ messages: [] }), ack: async () => {}, sendAttachment: send }, store: memStore(), selfNode: 'ME', windowName: 'ME-ASN', log: () => {} })
  await core.start()
  const rows = []
  const attach = createSendAttachTo({ hub, getCore: () => core, afterRoomPost() {} })
  const m = mountComponent({ inheritAttrs: false, setup: (_, { attrs }) => () => Vue.h(ChatPane, { ...attrs }) }, V => V.reactive({
    friend: { id, node: 'W', agent: 'W-甲', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20), room: id !== A }, log: [], noBar: false, phone: false, active: true,
    onAttach: (photo, caption, done) => attach(id, photo, caption, done),
    onBarRecord: e => { if (id === A) core.addBarRecord(e.friendId, e.text); else rows.push(e.text) },
  }))
  t.after(async () => { m.unmount(); await core.stop() })
  const pend = () => m.findAll('.pend-att')
  const failed = n => waitFor(() => pend().filter(el => el.getAttribute('data-state') === 'fail').length === n, { what: `${n} 個失敗` })
  const pick = async files => {
    const input = m.find('input[type="file"][multiple]')
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await m.trigger(input, 'change')
  }
  const bar = () => m.find('.typing')?.textContent ?? ''
  const lines = () => (id === A ? core.logOf(A).filter(x => x.k === 'sys').map(x => x.text) : rows)
  return { m, pend, failed, pick, bar, lines }
}

test('#7365 一對一兩個檔案都沒傳出去：訊息串一個檔案一行、寫檔名和原因；卡片和狀態列照舊說', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt'), fileOf('b.txt')])
  await w.failed(2)
  await waitFor(() => /沒有傳出/.test(w.bar()), { what: '狀態列提示' })
  assert.deepEqual(w.lines(), [`沒有傳出去：a.txt（${FULL}）`, `沒有傳出去：b.txt（${FULL}）`])
  assert.ok(w.pend().every(el => el.textContent.includes(FULL) && el.querySelector('[data-act="retry"]')))
  assert.match(w.bar(), /^2 個沒有傳出：a\.txt/)
})

test('#7365 重送又失敗：訊息串只多一行', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  await w.failed(1)
  await waitFor(() => w.bar().includes(FULL), { what: '狀態列提示' })
  assert.equal(w.lines().length, 1)
  await w.m.trigger(w.pend()[0].querySelector('[data-act="retry"]'), 'click')
  await waitFor(() => w.lines().length > 1, { what: '重送的記錄' })
  await w.failed(1)
  assert.deepEqual(w.lines(), [`沒有傳出去：a.txt（${FULL}）`, `沒有傳出去：a.txt（${FULL}）`])
})

test('#7365 還沒送到後台就失敗、群組裡失敗、超過上限沒送：核心沒有留行，狀態列那句照舊留下', async t => {
  const local = await open(t)
  await local.pick([fileOf('a.exe', 'application/x-msdownload')])
  await local.failed(1)
  await waitFor(() => local.lines().length > 0, { what: '本機失敗的記錄' })
  assert.equal(local.lines().length, 1)

  const room = await open(t, { id: 'room:g1', hub: { postAttachment: async () => false, st: { note: '你不在這個群組裡' } } })
  await room.pick([fileOf('a.txt')])
  await room.failed(1)
  await waitFor(() => room.lines().length > 0, { what: '群組失敗的記錄' })
  assert.deepEqual(room.lines(), ['你不在這個群組裡'])

  const many = await open(t)
  await many.pick(Array.from({ length: 12 }, (_, i) => fileOf(`${i}.txt`)))
  await many.failed(10)
  await waitFor(() => many.lines().some(x => x.includes('另外 2 個沒有送出')), { what: '超過上限的記錄' })
})

test('#7365 全是照片寫「張」，有別的檔案寫「個」；一個都沒成功不寫 0', async () => {
  const { sendInOrder, queueSummary } = await import('../../ui/lib/photo/photo.mjs')
  const run = async (files, ok = () => false) => queueSummary(await sendInOrder(files, async f => (ok(f) ? { ok: true } : { ok: false, error: '壞了' })))
  const [p, q, z] = [fileOf('p.png', 'image/png'), fileOf('q.png', 'image/png'), fileOf('z.zip', 'application/zip')]
  assert.equal(await run([p, q]), '2 張沒有傳出：p.png（壞了）、q.png（壞了）')
  assert.equal(await run([p, z]), '2 個沒有傳出：p.png（壞了）、z.zip（壞了）')
  assert.equal(await run([p, z], f => f === p), '1 個已傳出，1 個沒有傳出：z.zip（壞了）')
})
