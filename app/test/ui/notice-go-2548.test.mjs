// #2548 第 1 張：登入失效、夥伴要重新登入、額度（扣信）的通知，點下去帶到「設備與帳號 → 那台電腦」。
// 從收信（core）一路到畫面用的去處（noticeGoRows）跑一次真資料；對不到那台（舊通知、沒有寄件節點）照舊只顯示文字。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { NOTICE_ID, noticeGoOf, noticeGoRows, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const src = f => fs.readFileSync(path.join(UI, f), 'utf8')
const NAME = 'T-ASN'
const roster = () => [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }]
const base = { to_agent: NAME, trust: 'member', created_at: new Date().toISOString() }

test('三種通知各自帶出「那台電腦」：登入失效、夥伴重新登入、額度', () => {
  assert.deepEqual(noticeGoOf('notice:login', 'NODE-A'), { page: 'acct', label: '去重新登入', node: 'NODE-A' })
  assert.deepEqual(noticeGoOf('notice:waiting_login', 'NODE-B'), { page: 'acct', label: '去重新登入', node: 'NODE-B' })
  assert.deepEqual(noticeGoOf('notice:quota', 'NODE-C'), { page: 'acct', label: '查看那台電腦', node: 'NODE-C' })
})

test('對不到那台（沒有節點、空字串、非字串）或不是這幾種：沒有去處，照舊只顯示文字', () => {
  for (const k of ['notice:login', 'notice:waiting_login', 'notice:quota']) {
    assert.equal(noticeGoOf(k), null)
    assert.equal(noticeGoOf(k, ''), null)
    assert.equal(noticeGoOf(k, '  '), null)
    assert.equal(noticeGoOf(k, 42), null)
  }
  assert.equal(noticeGoOf('notice:stuck_other', 'N'), null)
  assert.equal(noticeGoOf('chat', 'N'), null)
  assert.equal(noticeGoOf(undefined, 'N'), null)
  // 新設備照舊：不需要節點，也不帶節點
  assert.deepEqual(noticeGoOf('notice:new_device'), { page: 'devices', label: '查看設備' })
})

test('noticeGoRows：每一則各自一列、帶自己的節點；舊通知（沒有節點）不列', () => {
  const T = Date.now()
  const log = [
    { k: 'them', t: T - 4, id: 'old', kind: 'notice:login', text: '舊的登入失效\n沒有節點' },
    { k: 'them', t: T - 3, id: 'a', kind: 'notice:login', node: 'NODE-A', text: '辦公室：Claude 登入失效\n請重新登入' },
    { k: 'them', t: T - 2, id: 'b', kind: 'notice:waiting_login', node: 'NODE-B', text: '夥伴要重新登入\n…' },
    { k: 'them', t: T - 1, id: 'c', kind: 'notice:quota', node: 'NODE-C', text: '額度用完\n…' },
  ]
  const rows = noticeGoRows(log)
  assert.deepEqual(rows.map(r => [r.key, r.go.node, r.go.label]), [['c', 'NODE-C', '查看那台電腦'], ['b', 'NODE-B', '去重新登入'], ['a', 'NODE-A', '去重新登入']])
  assert.equal(noticeRows(log).find(r => r.key === 'old').go, null)
})

test('收信一路到去處（真資料形狀）：通知的寄件節點存進對話記錄、存檔後重開仍在，點下去對到那台', async () => {
  const msgs = [
    { id: '00000000-0000-4000-8000-000000000011', from_node: 'W', from_agent: 'W-政策', kind: 'notice:login', body: '辦公室：Claude 登入失效\n請重新登入', ...base },
    { id: '00000000-0000-4000-8000-000000000012', from_node: 'W', from_agent: 'W-政策', kind: 'notice:quota', body: '辦公室：Claude 額度用完\n約 12:00 重置', ...base },
  ]
  const store = memStore()
  const mk = inbox => new AsnCore({ transport: { list: async () => ({ members: roster() }), inbox: async () => ({ messages: inbox }), ack: async () => ({}) }, store, selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const core = mk(msgs)
  try {
    await core.start()
    const rows = noticeGoRows(core.logOf(NOTICE_ID))
    assert.deepEqual(rows.map(r => [r.go?.page, r.go?.node]), [['acct', 'W'], ['acct', 'W']])
  } finally { await core.stop() }
  const core2 = mk([])
  try {
    await core2.start()
    assert.deepEqual(noticeGoRows(core2.logOf(NOTICE_ID)).map(r => r.go.node), ['W', 'W'], '重開後還在')
  } finally { await core2.stop() }
})

test('畫面：手機與電腦共用 noticeGoRows／noticeRows 的 go；手機開「設備與帳號」那台、電腦開設備頁', () => {
  assert.match(jsSource('ui/pages/m/m.js'), /go\?\.page === 'acct'\) void openAcct\(\{ tab: 'devices', node: go\.node \}\)/)
  assert.match(jsSource('ui/pages/list/list.js'), /go\?\.page === 'acct'\) return narrowGoto\.panel\('setting', 'devices', go\.node\)/)
  assert.match(src('lib/core/core.mjs'), /node: m\.from_node\.slice\(0, 64\)/)
})
