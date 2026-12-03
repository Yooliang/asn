// scripts/smoke-roster.mjs：冒煙假後台的帳號名單小零件（#2479 清債，原本在 smoke-fixtures、zSetPage、mheadtags 各抄一份）。
// 期待的內容是改前舊程式（smoke-fixtures 的 layoutAcctList／mcloudAcctList／MCLOUD_MEMBERS）在固定時間算出來的原樣，逐字寫死，免得跟著程式一起錯。
import test from 'node:test'
import assert from 'node:assert/strict'
import { cloudAcctList, normalWin, officeMember, officeNode, phoneAcctList, readMinute, staleNode, testMachine, toMinute } from '../scripts/smoke-roster.mjs'
import { layoutAcctList, mcloudAcctList, MCLOUD_MEMBERS } from '../scripts/smoke-fixtures.mjs'

const NOW = 1_900_000_000_000
const WORK = { vendor: 'claude', email: 'work@example.com', plan: 'claude_pro', current: true }
const ME = { vendor: 'claude', email: 'me@example.com', plan: 'claude_max', current: false }

test('toMinute／readMinute：時間取到整分鐘；讀取時間是 10 分鐘前', () => {
  assert.equal(toMinute(NOW), '2030-03-17T17:46:00.000Z')   // NOW 是 17:46:40，砍掉秒
  assert.equal(toMinute(NOW + 19_999), '2030-03-17T17:46:00.000Z')
  assert.equal(toMinute(NOW + 20_000), '2030-03-17T17:47:00.000Z')
  assert.equal(readMinute(NOW), '2030-03-17T17:36:00.000Z')
})

test('phoneAcctList：辦公室在線、兩個帳號；工作機 9 天前回報、不在線（與改前 layoutAcctList 逐字相同）', () => {
  const want = { by: 'node', values: {
    Q: { asn_online: true, reported_at: '2030-03-17T17:41:00.000Z', accounts: [WORK, ME] },
    R: { asn_online: false, reported_at: '2030-03-08T17:46:00.000Z', accounts: [WORK, ME] },
  }, fallback: null }
  assert.equal(JSON.stringify(phoneAcctList(NOW)), JSON.stringify(want))
  assert.equal(JSON.stringify(layoutAcctList(NOW)), JSON.stringify(want))
})

test('cloudAcctList：辦公室有 work@，指定的雲端節點都沒有帳號；與改前 mcloudAcctList 逐字相同', () => {
  const want = { by: 'node', values: {
    Q: { asn_online: true, reported_at: '2030-03-17T17:41:00.000Z', accounts: [WORK] },
    A: { asn_online: false, reported_at: '', accounts: [] },
    J: { asn_online: false, reported_at: '', accounts: [] },
    G: { asn_online: false, reported_at: '', accounts: [] },
  }, fallback: null }
  assert.equal(JSON.stringify(cloudAcctList(NOW, ['A', 'J', 'G'])), JSON.stringify(want))
  assert.equal(JSON.stringify(mcloudAcctList(NOW)), JSON.stringify(want))
  assert.deepEqual(Object.keys(cloudAcctList(NOW, ['G']).values), ['Q', 'G'])
})

test('每次都給新物件：改了一份不會動到另一份', () => {
  const a = officeNode(NOW), b = officeNode(NOW)
  a.accounts[0].plan = 'changed'
  assert.equal(b.accounts[0].plan, 'claude_pro')
  assert.notEqual(staleNode(NOW).accounts[0], staleNode(NOW).accounts[0])
  assert.notEqual(officeMember(), officeMember())
  assert.deepEqual(MCLOUD_MEMBERS[0], { id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'claude', cwd_label: 'demo' }] })
  assert.deepEqual(officeMember(), MCLOUD_MEMBERS[0])
})

test('testMachine／normalWin：測試機（代號 P）與沒特殊狀態的 normal-win（與改前 awaiting、elevated 各抄的一份逐字相同）', () => {
  assert.equal(JSON.stringify(normalWin()), JSON.stringify({ name: 'normal-win', status: 'idle', engine: 'claude', cwd_label: 'demo' }))
  assert.equal(JSON.stringify(testMachine([normalWin()])), JSON.stringify([{ id: 'P', name: '測試機', agents: [{ name: 'normal-win', status: 'idle', engine: 'claude', cwd_label: 'demo' }] }]))
  assert.notEqual(normalWin(), normalWin(), '每次都給新物件')
})
