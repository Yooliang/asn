// 夥伴操作請求的「兩半接起來」守門（#2479）：畫面（buildOpRequest）送出的內容，要和 Rust 那層（build_partner_op_body）收得下的內容是同一個形狀。
// 兩半各自都綠、接起來卻壞過一次：畫面改成只送夥伴代號、不送名字，Rust 那層卻還要求名字，電腦版與手機的所有夥伴操作都被擋在「視窗名字不對」。
// 做法：test/fixtures/partner-op-request.json 是合約檔（後台名單的樣子＋畫面對各個動作實際送出的內容）。
// 這支測試驗證畫面端送出的內容與合約檔逐項一致；Rust 端 src-tauri/src/relay/partner_op_contract_tests.rs 讀同一份檔、逐項餵給 build_partner_op_body。
// 任何一邊改了形狀（多送、少送、改欄位名），另一邊的測試就紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { OPS, buildOpRequest } from '../../ui/lib/partner/partner-ops.mjs'
import { isPartnerId } from '../../ui/lib/partner-id.mjs'

const CONTRACT = JSON.parse(fs.readFileSync(new URL('../fixtures/partner-op-request.json', import.meta.url), 'utf8'))
// 名單用真的 buildFriends 轉成好友（好友的 partnerId 就是從這裡來的），不自己造
const FRIENDS = buildFriends(CONTRACT.members)
const friendOf = c => {
  const f = FRIENDS.find(x => x.id === c.friend)
  assert.ok(f, `${c.label}：合約檔的名單轉不出好友 ${c.friend}`)
  return f
}
const sent = c => buildOpRequest(friendOf(c), c.op, c.input)

test('合約檔：名單轉得出每個案例要用的好友，案例不空', () => {
  assert.ok(CONTRACT.cases.length >= OPS.length, '案例至少要有每個動作各一筆')
  assert.equal(FRIENDS.length, 4, '名單轉成 3 位有代號的夥伴與 1 個程式條目')
  for (const c of CONTRACT.cases) friendOf(c)
})

test('畫面送出的內容與合約檔逐項一致（Rust 端讀同一份檔，兩邊接得起來）', () => {
  for (const c of CONTRACT.cases) assert.deepEqual(sent(c), c.body, c.label)
})

test('有夥伴代號的夥伴：送出的內容含代號、不含名字；代號就是名單上那位的代號', () => {
  const coded = CONTRACT.cases.filter(c => friendOf(c).partnerId)
  assert.ok(coded.length >= OPS.length)
  for (const c of coded) {
    const req = sent(c)
    assert.ok(!('name' in req), `${c.label}：有代號的夥伴不送名字`)
    assert.ok(isPartnerId(req.partner_id), `${c.label}：代號格式要對`)
    assert.equal(req.partner_id, friendOf(c).partnerId, c.label)
  }
})

test('每個動作都有一筆有夥伴代號的案例（新增動作忘了補合約就紅）', () => {
  const covered = new Set(CONTRACT.cases.filter(c => friendOf(c).partnerId).map(c => c.op))
  assert.deepEqual([...covered].sort(), [...OPS].sort())
})

test('程式掃描出來的條目本來就沒有代號：才送條目名，不送 partner_id', () => {
  const procs = CONTRACT.cases.filter(c => !friendOf(c).partnerId)
  assert.ok(procs.length >= 1)
  for (const c of procs) {
    const req = sent(c)
    assert.ok(!('partner_id' in req), c.label)
    assert.equal(typeof req.name, 'string')
    assert.ok(req.name.length > 0, c.label)
  }
})
