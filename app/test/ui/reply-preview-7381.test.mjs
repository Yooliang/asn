import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { composeReply } from '../../ui/lib/chat/reply-quote.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { memStore } from '../helpers.mjs'
import { fid, withCodes } from '../fake-relay.mjs'

const old = '這是一句很久以前說的話，長到剛好把名單那一行的四十個字全部用完，一個字都不剩喔'
const reply = composeReply({ author: '審稿', excerpt: old }, '改好了，請看第三頁')
const A = fid('W', 'W-甲')

async function receive(t, body) {
  const agent = withCodes({ id: 'W', name: '辦公室', agents: [{ name: 'W-甲', status: 'idle', cwd_label: 'x' }], offline_agents: [], archived_keys: [] })
  const mail = { id: '00000000-0000-4000-8000-000000000001', from_node: 'W', from_agent: 'W-甲', from_partner_id: agent.agents[0].partner_id, to_agent: 'ME-ASN', trust: 'member', body, created_at: new Date().toISOString() }
  const box = [mail]
  const core = new AsnCore({ transport: { list: async () => ({ members: [agent] }), inbox: async () => ({ messages: box.splice(0) }), ack: async () => {} }, store: memStore(), selfNode: 'ME', windowName: 'ME-ASN', log: () => {} })
  const lines = []
  core.on('notify', n => { if (n.kind === 'msg') lines.push(n.line) })
  await core.start()
  await core.pull('test')
  t.after(() => core.stop())
  return { lines, last: lastWords(core.viewOf(A)) }
}

test('#7381 夥伴用回覆發言：名單最後一句和新訊息通知都是新內容，不是被引用的舊話', async t => {
  assert.deepEqual(await receive(t, reply), { lines: ['改好了，請看第三頁'], last: '改好了，請看第三頁' })
})

test('#7381 沒有引用的訊息照舊；只有引用、沒有新內容時顯示原文，不變成空白', async t => {
  assert.deepEqual(await receive(t, '早安\n第二行'), { lines: ['早安\n第二行'], last: '早安 第二行' })
  assert.deepEqual(await receive(t, '↩ 回覆 審稿：舊話'), { lines: ['↩ 回覆 審稿：舊話'], last: '↩ 回覆 審稿：舊話' })
})

test('#7381 群組列：後台給的前 120 字裡有引用時只留新內容；切在引用裡就照舊', () => {
  const row = body => roomItems([{ id: 'g1', name: '群', members: [], last_seq: 1, last_from_name: '小明', last_from_kind: 'human', last_body: [...body].slice(0, 120).join(''), created_at: '2026-12-24T00:00:00Z' }])[0].last
  assert.equal(row(reply), '小明：改好了，請看第三頁')
  assert.equal(row('大家好'), '小明：大家好')
  assert.match(row(`↩ 回覆 審稿：${'舊'.repeat(130)}\n新話`), /^小明：↩ 回覆 審稿：舊/)
})
