import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import * as readSync from '../../ui/lib/chat/read-sync.mjs'
import { NUDGE_TAG } from '../../ui/lib/chat/text.mjs'
import { NOTICE_ID } from '../../ui/lib/notice/notice.mjs'
import { memStore } from '../helpers.mjs'

const P = `p_${'a'.repeat(20)}`, FID = `W/${P}`
const T0 = 1_770_000_000_000
const mail = (n, body = `第 ${n} 則`) => ({ id: `0000000${n}-1111-4111-8111-111111111111`, from_node: 'W', from_agent: '小明', from_partner_id: P, to_agent: 'ME', body, created_at: new Date(T0 + n * 1000).toISOString() })
const rest = ms => new Promise(r => setTimeout(r, ms))

function rig(t, { history } = {}) {
  const server = { mails: [], ackFails: false, archived: false, lists: 0, listFails: false }
  const store = memStore()
  const open = async (heard = () => {}) => {
    const notes = []
    const core = new AsnCore({
      transport: {
        list: async () => { server.lists++; if (server.slowList) await rest(5); if (server.listFails) throw new Error('HTTP 500'); return { members: [{ id: 'T', agents: [] }, { id: 'W', agents: [{ name: '小明', status: 'idle', cwd_label: 'x', partner_id: P, archived: server.archived }] }] } },
        inbox: async () => ({ messages: server.mails.map(m => ({ ...m })) }),
        ack: async ids => { if (server.ackFails) throw new Error('連線失敗'); server.mails = server.mails.filter(m => !ids.includes(m.id)) },
        ...(history ? { history } : {}),
      },
      store, selfNode: 'T', windowName: 'ME', now: () => T0 + 60_000, pollMs: 1e8, rosterMs: 1e8, localMs: 0, statusPollMs: 1e8, soonGapMs: 5,
    })
    core.on('notify', n => { if (n.kind === 'msg' || n.kind === 'nudge') notes.push(n.line); heard(n) })
    t.after(() => core.stop())
    await core.start()
    return { core, notes, unread: () => core.friends.get(FID).unread }
  }
  return { server, store, open }
}

test('#8529 收到了、回報沒送到就重新整理：未讀不多算、不再提示，回報成功後不再記著', async t => {
  const { server, store, open } = rig(t)
  server.mails = [mail(1), mail(2, NUDGE_TAG)]
  server.ackFails = true
  let page = await open()
  assert.deepEqual([page.unread(), page.notes.length], [2, 2])
  await page.core.stop()
  for (let i = 0; i < 2; i++) {
    page = await open()
    assert.deepEqual([page.unread(), page.notes.length], [2, 0])
    assert.equal(page.core.logOf(FID).length, 2)
    await page.core.stop()
  }
  assert.equal(store.data.counted.length, 2)
  server.mails.push(mail(3))
  server.ackFails = false
  page = await open()
  assert.deepEqual([page.unread(), page.notes, server.mails.length], [3, ['第 3 則'], 0])
  await page.core.stop()
  assert.equal(store.data.counted, undefined)
})

test('#8529 代收的舊信一次五封合成一則提示：重新整理後不再跳；不知道是誰寄的那行說明也不多一行', async t => {
  const { server, open } = rig(t)
  server.mails = [...[1, 2, 3, 4, 5].map(n => ({ ...mail(n), spooled: true })), { ...mail(6), from_partner_id: null }]
  server.ackFails = true
  const all = []
  for (let i = 0; i < 2; i++) {
    const page = await open(n => all.push(n))
    assert.equal(page.unread(), 5)
    const notice = page.core.friends.get(NOTICE_ID)
    assert.deepEqual([all.length, notice.unread, page.core.logOf(NOTICE_ID).length], [2, 1, 2], `第 ${i + 1} 次打開`)
    await page.core.stop()
  }
})

test('#8529 看過了才重新整理：後台再送一次同一則，也不會又變成未讀', async t => {
  const { server, open } = rig(t)
  server.mails = [mail(1)]
  server.ackFails = true
  let page = await open()
  page.core.markRead(FID)
  await page.core.stop()
  page = await open()
  assert.deepEqual([page.unread(), page.notes], [0, []])
})

test('#8529 對話記錄先補進來、信後到：那一則還沒算過，照算未讀、照樣提示', async t => {
  const { server, open } = rig(t, { history: async () => ({ messages: [{ ...mail(1), dir: 'them' }] }) })
  const page = await open()
  await page.core.syncHistory(FID, { force: true })
  assert.deepEqual([page.core.logOf(FID).length, page.unread()], [1, 0])
  server.mails = [mail(1)]
  await page.core.pull('bell')
  assert.deepEqual([page.core.logOf(FID).length, page.unread(), page.notes], [1, 1, ['第 1 則']])
})

test('#8529 記著的信件編號有上限，滿了先丟最舊的；存檔壞掉當沒有', () => {
  const { COUNTED_KEEP, createCounted } = readSync
  const c = createCounted()
  c.restore(Array.from({ length: COUNTED_KEEP + 5 }, (_, i) => `m${i}`))
  assert.deepEqual([c.saved().counted.length, c.has('m4'), c.has('m5')], [COUNTED_KEEP, false, true])
  for (const bad of [null, 'x', {}, [1, '', null, 'x'.repeat(65)]]) { const e = createCounted(); e.restore(bad); assert.deepEqual(e.saved(), {}) }
})

test('#8529 封存中的夥伴寄信來：名單馬上重抓一次，他回到名單、未讀也在；連來五封不會一封抓一次', async t => {
  const { server, open } = rig(t)
  server.archived = true
  const page = await open()
  assert.equal(page.core.friends.get(FID).archived, true)
  await rest(10)
  const from = server.lists
  Object.assign(server, { archived: false, slowList: true })
  server.mails = [1, 2, 3, 4, 5].map(n => mail(n))
  await page.core.pull('bell')
  await rest(60)
  assert.deepEqual([page.core.friends.get(FID).archived, page.unread()], [false, 5])
  const asked = server.lists - from
  assert.ok(asked >= 1 && asked <= 2, `抓了 ${asked} 次`)
  server.mails = [mail(6)]
  await page.core.pull('bell')
  await rest(40)
  assert.equal(server.lists - from, asked)
})

test('#8529 那次重抓名單沒成功：他再寄一封就再抓', async t => {
  const { server, open } = rig(t)
  server.archived = true
  const page = await open()
  await rest(10)
  server.archived = false
  server.listFails = true
  server.mails = [mail(1)]
  await page.core.pull('bell')
  await rest(30)
  assert.equal(page.core.friends.get(FID).archived, true)
  server.listFails = false
  server.mails = [mail(2)]
  await page.core.pull('bell')
  await rest(30)
  assert.equal(page.core.friends.get(FID).archived, false)
})
