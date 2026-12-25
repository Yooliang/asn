import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore, LOG_KEEP_MIN, SAVE_BUDGET } from '../../ui/lib/core/core.mjs'
import { fitSave } from '../../ui/lib/core/fit-save.mjs'
import { WEB_SAVE_LIMIT } from '../../ui/lib/web/web-save-limit.mjs'
import { memStore } from '../helpers.mjs'

const bytes = s => new TextEncoder().encode(s).length
const row = (i, text) => ({ k: 'them', text, t: 1_790_000_000_000 + i, id: `m-${i}`, st: 'sent' })
const logsOf = (chats, per, text) => new Map(Array.from({ length: chats }, (_, c) => [`H/夥伴${c}`, Array.from({ length: per }, (_, i) => row(c * 7 + i, text))]))

function slowKeep({ base, logs, keepMax, keepMin, limit: { size, max } }) {
  const build = keep => ({ ...base, logs: Object.fromEntries([...logs].map(([id, l]) => [id, l.slice(-keep)])) })
  let keep = Math.min(keepMax, Math.max(keepMin, ...[...logs.values()].map(l => l.length)))
  while (keep > keepMin && size(JSON.stringify(build(keep))) > max) keep = Math.max(keepMin, Math.floor(keep * 0.75))
  return keep
}

test('#7615 每位留幾則，跟一次一次整份量出來的一樣', () => {
  for (let k = 0; k < 60; k++) {
    const logs = logsOf(1 + k % 5, 60 + k * 23, '中文"引號\n'.repeat(k % 9))
    for (const [name, limit] of [['電腦', { size: bytes, max: 200_000 }], ['網頁', { ...WEB_SAVE_LIMIT, max: 200_000 }]]) {
      const args = { base: { friends: [{ id: 'a' }] }, logs, keepMax: 2000, keepMin: 50, limit }
      const got = fitSave(args)
      if (!got.dropped.length) assert.equal(got.keep, slowKeep(args), `${name} 第 ${k} 種`)
      assert.equal(got.data.logs['H/夥伴0']?.at(-1).id, logs.get('H/夥伴0').at(-1).id)
    }
  }
})

test('#7615 對話遠超過上限時，第二次以後的存檔不再把整份重量好幾次', () => {
  let measured = 0
  const limit = { size: s => { measured += s.length; return bytes(s) }, max: SAVE_BUDGET }
  const logs = logsOf(20, 2000, '一段很長的回覆，'.repeat(60))
  const args = { base: {}, logs, keepMax: 2000, keepMin: LOG_KEEP_MIN, limit }
  const first = fitSave(args)
  assert.ok(first.trimmed)
  measured = 0
  logs.get('H/夥伴3').push(row(99_999, '新來的一則'))
  const next = fitSave(args)
  assert.equal(next.data.logs['H/夥伴3'].at(-1).text, '新來的一則')
  assert.ok(measured <= SAVE_BUDGET, `第二次還量了 ${measured} 個字`)
})

test('#7615 量過之後狀態才改的那一則，存出來是新的狀態', async () => {
  const store = memStore()
  const core = new AsnCore({ transport: {}, store, selfNode: 'H', windowName: 'T' })
  core.friends.set('H/甲', { id: 'H/甲', node: 'H', agent: '甲', nick: '甲', status: 'online' })
  core.logs.set('H/甲', [row(1, '第一則')])
  await core.flush()
  core.logs.get('H/甲')[0].st = 'read'
  await core.flush()
  assert.equal(store.data.logs['H/甲'][0].st, 'read')
})

test('#7615 仍然太大時，先不存最久沒聊的那幾位，跟名單順序無關；空的對話最先讓', () => {
  const chat = (from, n = 60, text = '圖'.repeat(1000)) => Array.from({ length: n }, (_, i) => ({ k: 'them', text, t: from + i, id: `${from + i}` }))
  const logs = new Map([['中', chat(2000)], ['空', []], ['新', chat(3000)], ['舊', chat(1000)]])
  const fit = max => fitSave({ base: {}, logs, keepMax: 2000, keepMin: 50, limit: { size: s => s.length, max } })
  const one = fit(110_000)
  assert.deepEqual(one.dropped, ['空', '舊'])
  assert.deepEqual(Object.keys(one.data.logs), ['中', '新'])
  assert.ok(JSON.stringify(one.data).length <= 110_000)
  const least = fit(30_000)
  assert.deepEqual(least.dropped, ['空', '舊', '中'])
  assert.equal(least.data.logs['新'].at(-1).id, '3059')
  assert.ok(JSON.stringify(least.data).length <= 30_000)
  const single = fitSave({ base: {}, logs: new Map([['只有', chat(1, 1)]]), keepMax: 2000, keepMin: 50, limit: { size: s => s.length, max: 10 } })
  assert.equal(single.data.logs['只有'].length, 1)
})
