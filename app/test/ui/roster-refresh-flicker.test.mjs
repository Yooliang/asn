// 重抓名單時不能先把後台的舊狀態畫出去（#3035）：送出文字後門鈴觸發重抓，名字後面的小字會閃一下。
// 換上新名單到蓋回本機現讀之間，任何別的更新（這裡用真的收信）拍到的快照都要是本機現況。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { statusNote } from '../../ui/lib/roster/tabs.mjs'
import { contextLabel } from '../../ui/lib/account/context-usage.mjs'
import { memStore } from '../helpers.mjs'
import { fid, withCodes } from '../fake-relay.mjs'

// 後台名單比本機舊：後台還說閒置、上下文 81％，本機已經在忙、上下文 90％
const members = [withCodes({ id: 'T', agents: [{ name: '甲', status: 'idle', engine: 'claude', cwd_label: 'asn', context_pct: 81 }] })]
// 本機現讀的形狀照 Rust 的 local_windows
const local = { name: '甲', status: 'busy', detail: '背景工作中', context_pct: 90, elevated: false }

test('重抓名單等本機現讀時，中途收到信：畫面看到的仍是本機現況，不閃回後台舊值', async t => {
  let gate = null, inbox = []
  const transport = {
    list: async () => ({ members }), ack: async () => ({}),
    inbox: async () => ({ messages: inbox.splice(0) }),
    localWindows: async () => { if (gate) await gate.promise; return [local] },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0 })
  t.after(() => core.stop())
  await core.start()
  const row = f => [statusNote(f.status), contextLabel(f)?.text, f.psm]
  const get = () => core.snapshot().friends.find(f => f.id === fid('T', '甲'))
  const before = row(get())
  assert.deepEqual(before, [statusNote('busy'), '上下文 90%', 'asn・背景工作中'])

  const seen = []
  core.on('state', () => seen.push(row(get())))
  gate = Promise.withResolvers()
  const refreshing = core.refreshRoster()
  await new Promise(r => setImmediate(r))   // 名單回來了，停在等本機現讀
  inbox = [{ id: '11111111-1111-4111-8111-111111111111', from_node: 'T', from_agent: '甲', from_partner_id: fid('T', '甲').split('/')[1], to_agent: 'T-ASN', body: '收到', created_at: new Date().toISOString() }]
  await core.pull('bell')
  assert.ok(seen.length > 0, '收信要在重抓名單途中更新過畫面，這個測試才有意義')
  gate.resolve()
  await refreshing

  for (const s of seen) assert.deepEqual(s, before)
  assert.equal(get().unread, 1, '途中收到的信，換上名單後仍在')
})

test('本機現讀完全卡住：過了時限照後台名單換上，原因寫進 log 一次', async t => {
  const logs = []
  const transport = {
    list: async () => ({ members }), ack: async () => ({}), inbox: async () => ({ messages: [] }),
    localWindows: () => new Promise(() => {}),
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0, stepMs: 30, log: m => logs.push(m) })
  t.after(() => core.stop())
  const done = core.start().then(() => core.refreshRoster()).then(() => 'done')
  let timer
  assert.equal(await Promise.race([done, new Promise(r => { timer = setTimeout(r, 2_000, 'stuck') })]), 'done')
  clearTimeout(timer)
  const f = core.snapshot().friends.find(x => x.id === fid('T', '甲'))
  assert.equal(contextLabel(f)?.text, '上下文 81%')
  assert.equal(logs.filter(m => m === 'localWindows failed: localWindows 逾時').length, 1)
})

test('本機現讀失敗回的是字串（電腦端指令的形狀）：原文照樣寫進 log，同一句只記一次', async t => {
  const logs = []
  const transport = {
    list: async () => ({ members }), ack: async () => ({}), inbox: async () => ({ messages: [] }),
    localWindows: () => Promise.reject('讀不到本機視窗清單'),
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', localMs: 0, log: m => logs.push(m) })
  t.after(() => core.stop())
  await core.start()
  await core.refreshLocal()
  assert.deepEqual(logs.filter(m => m.startsWith('localWindows')), ['localWindows failed: 讀不到本機視窗清單'])
})
