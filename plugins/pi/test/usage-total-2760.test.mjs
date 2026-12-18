import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usageTotalsOf, windowRecord } from '../inbox.mjs'

const usage = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } })
const reply = (...n) => ({ type: 'message', message: { role: 'assistant', usage: usage(...n) } })
const base = { sessionId: 'sid1', name: 'pi-x', pid: 1, cwd: '/x', state: 'idle', at: 1 }

test('#2760 pi 累積用量跟 pi 頁尾同一個算法：回覆、工具結果、用量紀錄、分支摘要與壓縮各自的用量都加進去', () => {
  const entries = [
    { type: 'session_info' },
    { type: 'message', message: { role: 'user', content: 'hi' } },
    reply(100, 20, 1000, 50),
    { type: 'message', message: { role: 'toolResult' } },
    { type: 'message', message: { role: 'toolResult', usage: null } },
    { type: 'message', message: { role: 'toolResult', usage: usage(3, 4, 0, 0) } },
    { type: 'usage', usage: usage(10, 1, 0, 0) },
    { type: 'compaction', usage: usage(500, 60, 0, 0) },
    { type: 'compaction' },
    { type: 'compaction', usage: null },
    { type: 'branch_summary', usage: usage(7, 8, 9, 10) },
    { type: 'custom', customType: 'asn-name', data: { name: 'x' } },
    reply(1, 2, 3000, 0),
  ]
  assert.deepEqual(usageTotalsOf(entries), { input: 621, output: 95, cacheRead: 4009, cacheWrite: 60 })
})

test('#2760 從別的對話分支出來的 pi 對話，只算分支之後的用量：複製過來的舊紀錄在父對話已經算過', () => {
  const at = iso => ({ timestamp: iso })
  const header = { type: 'session', id: 'child', timestamp: '2026-12-18T10:00:00.000Z', parentSession: '/s/parent.jsonl' }
  const entries = [
    { ...reply(100, 20, 1000, 50), ...at('2026-12-18T09:00:00.000Z') },
    { type: 'compaction', usage: usage(500, 60, 0, 0), ...at('2026-12-18T09:30:00.000Z') },
    { ...reply(7, 8, 9, 10), ...at('2026-12-18T10:00:00.000Z') },
    { ...reply(1, 2, 3, 4), ...at('2026-12-18T10:05:00.000Z') },
  ]
  assert.deepEqual(usageTotalsOf(entries, header), { input: 8, output: 10, cacheRead: 12, cacheWrite: 14 })
  assert.deepEqual(usageTotalsOf(entries, { ...header, parentSession: undefined }), { input: 608, output: 90, cacheRead: 1012, cacheWrite: 64 }, '不是分支出來的照全部算')
  assert.equal(usageTotalsOf(entries.slice(0, 2), header), null, '分支後還沒有新用量：不放 0')
  assert.equal(usageTotalsOf([...entries, reply(1, 1, 1, 1)], header), null, '分支出來的對話有一筆沒時間：分不出新舊，整個不寫')
  assert.equal(usageTotalsOf(entries, { ...header, timestamp: 'x' }), null, '分支時間讀不懂：分不出新舊，整個不寫')
})

test('#2760 pi 累積用量讀不準就整個沒有，不送少算或亂掉的數字，也不放 0', () => {
  const bad = {
    回覆沒有用量: [reply(1, 1, 1, 1), { type: 'message', message: { role: 'assistant' } }],
    回覆用量是空: [reply(1, 1, 1, 1), { type: 'message', message: { role: 'assistant', usage: null } }],
    字串: [reply(1, 1, 1, 1), { type: 'message', message: { role: 'assistant', usage: { ...usage(1, 1, 1, 1), input: '5' } } }],
    負數: [reply(1, 1, 1, 1), { type: 'usage', usage: usage(-1, 0, 0, 0) }],
    小數: [reply(1, 1, 1, 1), { type: 'compaction', usage: usage(1.5, 0, 0, 0) }],
    NaN: [{ type: 'message', message: { role: 'toolResult', usage: usage(NaN, 0, 0, 0) } }],
    Infinity: [reply(Infinity, 0, 0, 0)],
    少一欄: [{ type: 'message', message: { role: 'assistant', usage: { input: 1, output: 1, cacheRead: 1 } } }],
    超過安全整數: [reply(Number.MAX_SAFE_INTEGER, 0, 0, 0), reply(1, 0, 0, 0)],
    全是零: [reply(0, 0, 0, 0)],
    沒有回覆: [{ type: 'message', message: { role: 'user' } }],
    空的: [],
    不是陣列: null,
  }
  for (const [label, entries] of Object.entries(bad)) assert.equal(usageTotalsOf(entries), null, label)
})

test('#2760 pi 登記檔的 usageTotal：四個數都對才寫，壞值或全是零就不寫', () => {
  assert.deepEqual(windowRecord({ ...base, totals: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 } }).usageTotal, { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 })
  for (const totals of [undefined, null, { input: 1, output: 2, cacheRead: 3 }, { input: -1, output: 2, cacheRead: 3, cacheWrite: 0 }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, { input: 1.5, output: 0, cacheRead: 0, cacheWrite: 0 }]) {
    assert.equal('usageTotal' in windowRecord({ ...base, totals }), false, JSON.stringify(totals))
  }
  const rec = windowRecord({ ...base, totals: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 9 } })
  assert.deepEqual(Object.keys(rec.usageTotal), ['input', 'output', 'cacheRead', 'cacheWrite'], '只帶四個數，不帶花費')
})
