import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'

const REAL = Date.UTC(2026, 11, 25, 5, 0, 0)
const MIN = 60_000
const friends = [{ id: '甲', nick: '甲', unread: 0 }, { id: '乙', nick: '乙', unread: 0 }]
const logs = { 甲: [{ k: 'me', t: REAL - 30 * MIN }, { k: 'them', t: REAL - 10_000 }], 乙: [{ k: 'them', t: REAL - 60 * MIN }] }
const rooms = [{ chatId: 'r:剛有人說話', at: REAL - 5_000 }, { chatId: 'r:兩小時前', at: REAL - 120 * MIN }]
const listAt = clock => chatListRows({ friends, logOf: id => logs[id], rooms, now: clock }).map(r => r.id)
const WANT = ['r:剛有人說話', '甲', '乙', 'r:兩小時前']

for (const [name, slow] of [['準的', 0], ['慢兩分鐘', 2 * MIN], ['慢八小時（時區設錯）', 480 * MIN], ['快五分鐘', -5 * MIN]]) {
  test(`#8038 設備時間${name}：剛回話的夥伴與群組照樣在對話清單、排最上面`, () => assert.deepEqual(listAt(REAL - slow), WANT))
}

test('#8038 時間壞掉的記錄（好幾年後）照舊不排到最上面', () => {
  const rows = chatListRows({ friends, logOf: id => (id === '乙' ? [{ k: 'them', t: REAL + 3 * 365 * 24 * 60 * MIN }] : logs[id]), rooms: [], now: REAL })
  assert.deepEqual(rows.map(r => r.id), ['甲'])
})
