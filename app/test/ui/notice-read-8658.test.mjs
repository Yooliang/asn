import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { NOTICE_ID, noticeInCat, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { NOTICE_SLOTS, noticeSlots } from '../../ui/lib/notice/notice-read.mjs'
import { batchOf, cleanMarks, readKey } from '../../ui/lib/chat/read-sync.mjs'
import { memStore } from '../helpers.mjs'
import { PID as pidOf, fid } from '../fake-relay.mjs'

const PID = pidOf('H', '小文'), FID = fid('H', '小文')
const T = Date.now() - 60_000
const notice = (n, kind, text, x = {}) => ({ id: `n${n}`, to_agent: 'D-ASN', from_node: 'H', from_agent: 'ASN 通知', kind: `notice:${kind}`, body: text, created_at: new Date(T + n).toISOString(), ...x })

function account() {
  const marks = {}, sent = []
  const device = ({ store = memStore(), watched = async () => false, ...opts } = {}) => {
    const mail = [], state = { offline: false }, told = []
    const core = new AsnCore({
      transport: {
        list: async () => ({ members: [{ id: 'H', agents: [{ name: '小文', status: 'idle', partner_id: PID }] }] }),
        inbox: async () => ({ messages: mail.splice(0) }), ack: async () => ({}),
        readSync: async b => {
          if (state.offline) throw new Error('連線失敗')
          sent.push(...b.marks)
          for (const m of b.marks) marks[m.key] = Math.max(marks[m.key] ?? 0, m.at)
          return { ok: true, marks: { ...marks } }
        },
      },
      store, selfNode: 'D', windowName: 'D-ASN', pollMs: 3_600_000, rosterMs: 3_600_000, isChatVisible: watched, isChatWatched: watched, ...opts,
    })
    core.on('notify', n => told.push(n.line))
    const count = id => core.friends.get(id)?.unread ?? 0
    return {
      core, state, told, count,
      get: async (...list) => { mail.push(...list); await core.pull('test') },
      read: async shows => { core.markRead(NOTICE_ID, shows); await core.syncReads(true) },
      sync: () => core.syncReads(true),
      unread: () => noticeRows(core.logOf(NOTICE_ID), { unread: count(NOTICE_ID) }).filter(r => r.unread).map(r => r.title).reverse(),
    }
  }
  return { marks, sent, device }
}
const run = (title, body) => test(title, async () => {
  const acct = account(), made = []
  const device = async opts => { const d = acct.device(opts); made.push(d); await d.core.start(); return d }
  try { await body({ ...acct, device }) } finally { for (const d of made) await d.core.stop() }
})

run('#8658 通知在一台看過，別台跟夥伴的對話一樣清掉；兩個方向都是', async ({ device }) => {
  const phone = await device(), desk = await device()
  const list = [notice(1, 'login', '登入失效'), notice(2, 'quota', '額度用完'), { id: 'm3', to_agent: 'D-ASN', from_node: 'H', from_agent: '小文', from_partner_id: PID, body: '嗨', created_at: new Date(T + 3).toISOString() }]
  await phone.get(...list); await desk.get(...list)
  assert.deepEqual([desk.count(NOTICE_ID), desk.count(FID)], [2, 1])
  phone.core.markRead(FID)
  await phone.read()
  assert.deepEqual([phone.count(NOTICE_ID), phone.count(FID)], [0, 0])
  await desk.sync()
  assert.deepEqual([desk.count(NOTICE_ID), desk.count(FID)], [0, 0])
  const next = notice(4, 'quota', '又用完')
  await phone.get(next); await desk.get(next)
  await desk.read()
  await phone.core.syncReads()
  assert.deepEqual(phone.unread(), [], '只剩通知未讀，平常那一輪也會去問')
})

run('#8658 看過的那一台沒收到的通知，別台還是未讀；數字和點都留在那一則上', async ({ device }) => {
  const phone = await device(), desk = await device()
  await phone.get(notice(1, 'login', '登入失效'), notice(2, 'quota', '額度用完'), notice(3, 'quota', '又用完'))
  await desk.get(notice(2, 'quota', '額度用完'), notice(3, 'quota', '又用完'))
  await desk.read()
  await phone.sync()
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread()], [1, ['登入失效']])
  await phone.sync()
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread()], [1, ['登入失效']], '再同步一次也不會被清掉')
})

run('#8658 開著篩選：只有顯示出來的那幾則算看過，也只送那幾則', async ({ device, sent }) => {
  const phone = await device(), desk = await device()
  const list = [notice(1, 'quota', '額度用完'), notice(2, 'login', '登入失效'), notice(3, 'quota', '又用完')]
  await phone.get(...list); await desk.get(...list)
  await phone.read(m => noticeInCat('quota', m.kind))
  await desk.sync()
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread(), desk.unread()], [1, ['登入失效'], ['登入失效']])
  assert.deepEqual(sent.map(m => m.at).sort((a, b) => a - b), [T + 1, T + 3])
  await phone.read()
  await desk.sync()
  assert.deepEqual([phone.unread(), desk.unread()], [[], []])
})

run('#8658 開著篩選時來了別類的：算未讀、會提示；來了同一類的當場算看過', async ({ device, sent }) => {
  const phone = await device({ watched: async (id, kind) => id === NOTICE_ID && noticeInCat('quota', kind) })
  await phone.get(notice(1, 'login', '登入失效'))
  assert.deepEqual(phone.unread(), ['登入失效'])
  await phone.get(notice(2, 'quota', '額度用完'))
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread()], [1, ['登入失效']])
  await phone.sync()
  assert.deepEqual(sent.map(m => m.at), [T + 2])
})

run('#8658 別台先看過、這台才收到：不算未讀也不提示，前面還沒看的不受影響', async ({ device }) => {
  const phone = await device(), desk = await device()
  await desk.get(notice(1, 'login', '登入失效'))
  await phone.get(notice(2, 'quota', '額度用完'))
  await phone.read()
  await desk.sync()
  desk.told.length = 0
  await desk.get(notice(2, 'quota', '額度用完'))
  assert.deepEqual([desk.count(NOTICE_ID), desk.unread(), desk.told], [1, ['登入失效'], []])
})

run('#8658 沒網路時看過的記著，重開後補送；還沒看的那一則重開也認得', async ({ device }) => {
  const store = memStore()
  const phone = await device({ store }), desk = await device()
  const list = [notice(1, 'login', '登入失效'), notice(2, 'quota', '額度用完')]
  await phone.get(...list); await desk.get(...list)
  phone.state.offline = true
  await phone.read(m => noticeInCat('quota', m.kind))
  await phone.core.stop()
  const again = await device({ store })
  await again.sync(); await desk.sync()
  assert.deepEqual([again.unread(), desk.unread()], [['登入失效'], ['登入失效']])
})

run('#8658 後台的位子已經被較新的佔走：換一個位子再送，不會漏掉', async ({ device, marks }) => {
  marks['notice:0'] = marks['notice:1'] = T + 9
  const desk = await device(), phone = await device()
  await desk.get(notice(5, 'quota', '額度用完'))
  await phone.sync()
  for (const k of Object.keys(phone.core.readMarks)) delete phone.core.readMarks[k]
  await phone.get(notice(5, 'quota', '額度用完'))
  await phone.read()
  await phone.sync(); await desk.sync()
  assert.deepEqual(desk.unread(), [])
  assert.equal(marks['notice:0'], T + 9)
})

run('#8658 往來記錄被裁短、比未讀數少：同步和篩選只扣真的標到的，按全部已讀才清成零', async ({ device }) => {
  const phone = await device(), desk = await device()
  const list = [notice(1, 'login', '登入失效'), notice(2, 'login', '又失效'), notice(3, 'quota', '額度用完'), notice(4, 'quota', '又用完')]
  await phone.get(...list); await desk.get(...list)
  phone.core.logOf(NOTICE_ID).splice(0, 2)
  await phone.sync()
  assert.equal(phone.count(NOTICE_ID), 4, '別台一則都沒看過')
  await desk.read(m => m.t === T + 3)
  await phone.sync()
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread()], [3, ['又用完']])
  await phone.read(m => noticeInCat('quota', m.kind))
  assert.deepEqual([phone.count(NOTICE_ID), phone.unread()], [2, []])
  await phone.read()
  assert.equal(phone.count(NOTICE_ID), 0)
})

test('#8658 位子固定一百個：佔滿了換掉最舊的，比全部都舊的不送，一次最多一百則，看過的不重送', () => {
  const times = Array.from({ length: 130 }, (_, i) => 1000 + i)
  const first = noticeSlots(times, {})
  assert.deepEqual(Object.values(first).sort((a, b) => a - b), times.slice(-NOTICE_SLOTS))
  assert.deepEqual(noticeSlots(times.slice(-3), first), {})
  assert.deepEqual(noticeSlots([5], first), {})
  const more = noticeSlots([5000, 5001], first)
  assert.deepEqual(Object.keys(more).map(k => first[k]).sort(), [1030, 1031])
  assert.equal(batchOf({ ...first }).length, NOTICE_SLOTS)
})

test('#8658 只多認這一百個鍵；通知對話沒有「看到哪個時間」那種鍵', () => {
  assert.deepEqual(cleanMarks({ 'notice:0': 5, 'notice:99': 6, 'notice:100': 7, 'notice:me': 8, 'notice:': 9, 'g:room_1': 3 }), { 'notice:0': 5, 'notice:99': 6, 'g:room_1': 3 })
  assert.equal(readKey({ id: NOTICE_ID, isNotice: true, node: 'notice' }), null)
})
