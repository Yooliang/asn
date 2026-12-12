import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { OP_RECORD_ON_DONE, opLineNote, opWantsRecord } from '../../ui/lib/mobile/mobile-ops.mjs'
import { lastIncomingAt, unreadAfter } from '../../ui/lib/chat/read-sync.mjs'
import { startFakeRelay, fid, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const read = p => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const NAME = 'T-ASN'
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }] },
].map(withCodes)
const run = (op, phase, text) => ({ op, name: '小書', seq: 3, view: { phase, done: phase !== 'working', text } })

test('#2425 P9 改名、切換模型、關閉、換班接手、喚醒、重開做完（成功與失敗）都留一行（#2036）；詳情與移除成功不留', () => {
  assert.deepEqual([...OP_RECORD_ON_DONE].sort(), ['close', 'handover', 'model', 'rename', 'restart', 'resume'])
  for (const op of ['rename', 'model', 'close', 'handover', 'resume', 'restart']) {
    assert.equal(opWantsRecord(op, 'done'), true, `${op} 成功`)
    assert.equal(opWantsRecord(op, 'failed'), true, `${op} 失敗`)
    assert.equal(opWantsRecord(op, 'working'), false, `${op} 進行中`)
    assert.equal(opLineNote(run(op, 'done', '好了')).record, true)
  }
  for (const op of ['info', 'remove']) assert.equal(opWantsRecord(op, 'done'), false, `${op} 成功不留`)
})

test('#2425 P9 底部條留記錄時帶樣式欄位 look，不帶 nudge', () => {
  const got = []
  const bar = createBarStatus({ record: e => got.push(e) })
  bar.setFriend('f1')
  bar.show({ key: 'op', text: '小書：喚醒好了', tone: 'ok', seconds: 0, record: true, look: 'event', friendId: 'f1' })
  assert.equal(got.length, 1)
  assert.equal(got[0].look, 'event')
  assert.equal(got[0].nudge, undefined)
  bar.show({ key: 'x', text: '沒有傳出去', tone: 'fail', record: true, friendId: 'f1' })
  assert.equal(Object.hasOwn(got[1], 'look'), false)
})

test('#2425 P9 記錄列：event 欄位只管樣式，不是 nudge，不算未讀、不動已讀位置', async () => {
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  assert.equal(core.addBarRecord(id, '小書：模型換好了', 'r1', 'event'), true)
  assert.equal(core.addBarRecord(id, '小書：喚醒失敗', undefined, undefined), true)
  const log = core.logOf(id)
  const rows = log.filter(m => m.k === 'sys')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].event, true)
  assert.equal(rows[0].nudge, undefined)
  assert.equal(Object.hasOwn(rows[1], 'event'), false)
  assert.equal(lastIncomingAt(log), 0)
  assert.equal(unreadAfter(log, 0), 0)
  await core.stop(); await relay.close()
})

test('#2425 P9 接線：電腦與手機四條路都把 look 帶到核心，畫面把 event 畫成震動的樣式', () => {
  assert.match(read('../../ui/lib/chat/chatpane/pane-bar.mjs'), /rid: n\.rid, look: 'event'/)
  assert.match(read('../../ui/pages/chat/chat.js'), /rid: e\?\.rid, look: e\?\.look/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /core\.addBarRecord\(c\.id, c\.text, c\.rid, c\.look\)/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /core\.addBarRecord\(e\?\.friendId, e\?\.text, e\?\.rid, e\?\.look\)/)
  assert.match(read('../../ui/pages/m/use-chats.mjs'), /core\.addBarRecord\(e\?\.friendId, e\?\.text, e\?\.rid, e\?\.look\)/)
  assert.match(read('../../ui/lib/chat/chatpane/template.mjs'), /:class="\{ nudge: m\.nudge \|\| m\.event \}"/)
})

test('#2425 P9 後台寄來的操作結果小字（換班、失敗）也帶 event，ask 權限框與一般小字不帶', async () => {
  const { chatNoteEntry } = await import('../../ui/lib/chat/chat-note.mjs')
  const e = kind => chatNoteEntry({ kind, body: '字', nick: '小書', rid: 'r', t: 1 })
  for (const k of ['sys:handover_ok', 'sys:handover_noshow', 'sys:handover_kept', 'sys:op_failed', 'sys:fail_online', 'sys:fail_busy']) assert.equal(e(k).event, true, k)
  for (const k of ['sys:ask_allowed', 'sys:ask_denied', 'sys:something_new']) assert.equal(Object.hasOwn(e(k), 'event'), false, k)
  assert.equal(e('sys:handover_ok').nudge, undefined)
})

test('#2425 P9 先到的後台小字被畫面端的記錄取代時，也補上 event', async () => {
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  core.addBarRecord(id, '小書：先到的字', 'r9', undefined)
  core.addBarRecord(id, '小書：取代後的字', 'r9', 'event')
  const rows = core.logOf(id).filter(m => m.rid === 'r9')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].event, true)
  assert.equal(rows[0].text, '小書：取代後的字')
  await core.stop(); await relay.close()
})
