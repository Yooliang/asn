import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { dismissResult } from '../helpers/page-result.mjs'
import { createOpRunner } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { OP_RECORD_ON_DONE, opLineNote, opWantsRecord } from '../../ui/lib/mobile/mobile-ops.mjs'
import { lastIncomingAt, unreadAfter } from '../../ui/lib/chat/read-sync.mjs'
import { startFakeRelay, fid, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'

const read = p => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const NAME = 'T-ASN'
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }] },
].map(withCodes)
const run = (op, phase, text) => ({ op, name: '小書', seq: 3, view: { phase, done: phase !== 'working', text } })

test('#2425 P9 改名、切換模型、關閉、換班接手、喚醒、重開、停下這一輪、開新對話做完（成功與失敗）都留一行（#2036）；詳情與移除成功不留', () => {
  assert.deepEqual([...OP_RECORD_ON_DONE].sort(), ['close', 'handover', 'interrupt', 'model', 'new_chat', 'rename', 'restart', 'resume'])
  for (const op of ['rename', 'model', 'close', 'handover', 'resume', 'restart', 'interrupt', 'new_chat']) {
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

test('#2425 P9 接線：記錄由操作執行器完成時寫，電腦名單右鍵、對話功能列、手機三條路都接上，畫面把 event 畫成震動的樣式', () => {
  assert.match(read('../../ui/lib/partner/partner-ops-ui.mjs'), /onRecord\(\{ friendId: id, text: rec\.recText \?\? rec\.text/)
  assert.match(read('../../ui/pages/list/buddy-menu.mjs'), /onRecord: e => \{ if \(!isRoomChat\(e\.friendId\)\) core\.addBarRecord\(e\.friendId, e\.text, e\.rid, e\.look\) \}/)
  assert.match(read('../../ui/lib/chat/actionbar.mjs'), /onRecord: e => emit\('op-record', e\)/)
  assert.match(read('../../ui/lib/chat/chatpane/pane-term.mjs'), /const onOpRecord = e => \{ emit\('bar-record', e\); if \(e\?\.op === 'model' && e\?\.tone === 'ok' && \(!e\.friendId \|\| e\.friendId === props\.friend\?\.id\)\) reprobeTerm\(\) \}/)
  assert.ok(['op_working', 'op_done', 'op_failed'].every(k => MESSAGES.find(r => r.key === k).record === false), '夥伴操作的條上訊息自己不留記錄，記錄由操作執行器寫')
  assert.match(read('../../ui/lib/chat/chatpane/pane-bar.mjs'), /tell\(n\.phase === 'failed' \? 'op_failed' : n\.phase === 'done' \? 'op_done' : 'op_working', \{ text: n\.text \}\)/)
  assert.match(read('../../ui/pages/chat/chat.js'), /rid: e\?\.rid, look: e\?\.look/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /else if \(c\.op === 'bar-record'\) addBarRecord\(\{ friendId: c\.id, text: c\.text, rid: c\.rid, look: c\.look \}\)/)
  assert.match(read('../../ui/lib/chat/chatpane/template.mjs'), /:class="\{ nudge: m\.nudge \|\| m\.event \}"/)
})

const runnerOf = (result, got) => createOpRunner({ api: {}, state: { runs: {} }, run: async () => result, onRecord: e => got.push(e), setTimer: () => 0, clearTimer: () => {} })
const FR = { id: 'T/小書', node: 'T', agent: '小書', nick: '小書' }

test('#2425 P9 名單右鍵那種沒有窗格的執行器：做完（成功與失敗）各寫一行，進行中、詳情、移除成功不寫', async () => {
  for (const op of ['rename', 'model', 'close', 'handover', 'resume', 'restart']) {
    for (const phase of ['done', 'failed']) {
      const got = []
      await runnerOf({ phase, done: true, text: phase === 'done' ? '好了' : '沒有成功：不行' }, got).start(FR, op, {})
      assert.equal(got.length, 1, `${op} ${phase}`)
      assert.equal(got[0].friendId, 'T/小書')
      assert.equal(got[0].look, 'event')
      assert.equal(got[0].tone, phase === 'done' ? 'ok' : 'fail')
      assert.match(got[0].text, /^小書：/)
    }
  }
  dismissResult()
  for (const [op, phase] of [['info', 'done'], ['remove', 'done'], ['resume', 'unconfirmed']]) {
    const got = []
    await runnerOf({ phase, done: true, text: '字' }, got).start(FR, op, {})
    assert.equal(got.length, 0, `${op} ${phase}`)
  }
})

test('#2425 P9 人不在那個對話也寫：記錄不靠窗格，晚點才打開對話，一行已經在記錄裡；再進再出不多寫', async () => {
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  const r = createOpRunner({ api: {}, state: { runs: {} }, run: async () => ({ phase: 'done', done: true, text: '已喚醒' }), onRecord: e => core.addBarRecord(e.friendId, e.text, e.rid, e.look), setTimer: () => 0, clearTimer: () => {} })
  await r.start({ id, node: 'W', agent: 'W-政策', nick: '小書' }, 'resume', {})
  assert.equal(core.logOf(id).filter(m => m.k === 'sys').length, 1)
  assert.equal(core.logOf(id).find(m => m.k === 'sys').event, true)
  for (let i = 0; i < 3; i++) core.viewOf(id)
  assert.equal(core.logOf(id).filter(m => m.k === 'sys').length, 1)
  await core.stop(); await relay.close()
})

test('#2425 P9 後台小字先到或後到都只有一行：帶 noted 就不寫；帶 noteRid 取代那一則，後到的小字不再重複', async () => {
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-政策')
  const fr = { id, node: 'W', agent: 'W-政策', nick: '小書' }
  const mk = result => createOpRunner({ api: {}, state: { runs: {} }, run: async () => result, onRecord: e => core.addBarRecord(e.friendId, e.text, e.rid, e.look), setTimer: () => 0, clearTimer: () => {} })
  await mk({ phase: 'done', done: true, text: '已換班', noted: true }).start(fr, 'handover', {})
  assert.equal(core.logOf(id).filter(m => m.k === 'sys').length, 0, '後台已寄小字，這邊不再多寫')
  core.logOf(id).push({ k: 'sys', rid: 'N1', text: '後台那句', t: 1 })
  await mk({ phase: 'failed', done: true, text: '沒有成功：原因', noteRid: 'N1' }).start(fr, 'restart', {})
  const rows = core.logOf(id).filter(m => m.k === 'sys')
  assert.equal(rows.length, 1, '先到的後台小字被同編號取代，不是再多一行')
  assert.match(rows[0].text, /^小書：沒有成功：原因/)
  assert.equal(rows[0].event, true)
  await mk({ phase: 'failed', done: true, text: '沒有成功：原因', noteRid: 'N2' }).start(fr, 'restart', {})
  assert.equal(core.logOf(id).filter(m => m.k === 'sys').length, 2)
  await core.stop(); await relay.close()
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
