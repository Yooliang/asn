// #3163 操作失敗與詢問框允許／拒絕的小字改由後台記。
// 還原驗證：addBarRecord 不認 rid → 「同一件事一行」紅；ask-session 不看 noted → ask-session.test.mjs「電腦說記過了」紅；chatNoteEntry 一律接名字 → 句子那支紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { CHAT_NOTE_TEXT, chatNoteEntry, takeChatNote } from '../../ui/lib/chat/chat-note.mjs'
import { mergeHistory } from '../../ui/lib/chat/history.mjs'
import { opLineNote, runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { recordText } from '../../ui/lib/notice/ask-box.mjs'
import { resultOf } from '../../ui/lib/notice/perm-ask.mjs'
import { createDeskAskApi } from '../../ui/lib/notice/desk-ask-api.mjs'
import { createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { memStore } from '../helpers.mjs'

const golden = JSON.parse(fs.readFileSync(new URL('../golden/op-note-3163.json', import.meta.url), 'utf8'))
const RID = '00000000-0000-0000-0000-000000003163'
const view = (op, detail, result) => opProgressView({ status: 'failed', op, detail, result }, { op })

test('認得的原因：後台那一句和下令那台狀態列的字一模一樣', () => {
  for (const { code, op, detail } of golden.reasons) {
    assert.equal(CHAT_NOTE_TEXT[code], `：${runBanner({ view: view(op, detail) }).text}`, code)
  }
  assert.deepEqual(Object.keys(CHAT_NOTE_TEXT).filter(k => k.startsWith('fail_')).sort(), [...golden.reasons, ...golden.queued].map(r => r.code).sort())
})

test('#8686 pi 排隊後才沒換成的三種原因：對話裡寫得出是哪一種', () => {
  const line = code => chatNoteEntry({ kind: `sys:${code}`, body: 'x', nick: '小橘', rid: RID, t: 1 }).text
  for (const { code, text } of golden.queued) assert.equal(line(code), `小橘${text}`, code)
  assert.equal(line('fail_model_not_found'), '小橘：沒有成功：pi 找不到這個模型')
})

test('#8686 畫面還不認得的新代號：照後台寫好的整句顯示', () => {
  const row = chatNoteEntry({ kind: 'sys:fail_from_the_future', body: '小橘：沒有成功：新的原因', nick: '小橘', rid: RID, t: 1 })
  assert.equal(row.text, '小橘：沒有成功：新的原因')
})

test('詢問框三句不接名字；失敗那行接名字；判斷哪一種和 recordText 同一套', () => {
  const text = (code) => chatNoteEntry({ kind: `sys:${code}`, body: 'x', nick: '小橘', rid: RID, t: 1 }).text
  assert.deepEqual(['ask_allowed', 'ask_allowed_always', 'ask_denied', 'op_failed'].map(text), ['已同意', '已同意，之後不再詢問', '已拒絕', '小橘：沒有成功'])
  for (const { kind, label, code } of golden.ask) {
    const line = recordText({ full: [{ n: 2, label, kind }], options: [] }, 2, { ok: true })
    assert.equal(line, code ? CHAT_NOTE_TEXT[code] : '已選擇第 2 項', `${kind} ${label}`)
  }
})

test('原因認得：本機不寫；原因不認得：本機寫完整那行、帶後台那則的編號', () => {
  const line = result => opLineNote({ op: 'rename', name: '小橘', seq: 1, view: view('rename', '臨時狀況', result) })
  assert.equal(line({ noted: true }).record, false)
  const lost = line(undefined)   // 後台沒記到（超過每小時額度、舊版電腦）：照舊自己記一行
  assert.deepEqual([lost.record, lost.rid], [true, undefined])
  const n = line({ note_rid: RID })
  assert.deepEqual([n.record, n.rid, n.text], [true, RID, '小橘：沒有成功：臨時狀況，再按一次就會重試'])
  const got = []
  createBarStatus({ record: e => got.push(e), log: () => {} }).show({ key: 'op', text: n.text, tone: 'fail', record: true, rid: n.rid })
  assert.equal(got[0].rid, RID, '底部條的記錄要把編號帶到寫記錄的出口')
})

test('同一件事一行：後台那則先到或後到，下令那台都只留完整那行', () => {
  const FULL = '小橘：沒有成功：臨時狀況，再按一次就會重試'
  const mail = { id: RID, kind: 'sys:op_failed', body: '小橘：沒有成功', from_node: 'W', created_at: '2026-12-09T01:00:00Z' }
  for (const first of ['後台先到', '本機先寫']) {
    const core = new AsnCore({ transport: {}, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
    const id = 'W/p_0123456789abcdef0123'
    core.friends.set(id, { id, node: 'W', agent: '小橘', nick: '小橘', partnerId: 'p_0123456789abcdef0123' })
    const friends = core.friends
    const logOf = i => { if (!core.logs.has(i)) core.logs.set(i, []); return core.logs.get(i) }   // 和核心收信給的同一種：沒有就建
    const arrive = () => takeChatNote({ ...mail, from_agent: '小橘', from_partner_id: 'p_0123456789abcdef0123' }, { friends, logOf, changed: () => {}, log: () => {}, now: () => 1 })
    if (first === '後台先到') { arrive(); assert.equal(core.logOf(id).length, 1, '前提：後台那則收進這位的對話'); core.addBarRecord(id, FULL, RID) }
    else { core.addBarRecord(id, FULL, RID); arrive() }
    assert.deepEqual(core.logOf(id).map(m => m.text), [FULL], first)
    assert.equal(mergeHistory(core.logOf(id), [{ id: RID, dir: 'them', kind: 'sys:op_failed', body: mail.body, created_at: mail.created_at }], '小橘').added, 0, `${first}：往來記錄補回來也不多一行`)
  }
})

test('詢問框：電腦說記過了（noted）就帶到結果；舊電腦沒說照舊', async () => {
  const done = detail => resultOf({ recent: [{ id: RID, status: 'done', detail }] }, RID)
  assert.equal(done('noted').noted, true)
  assert.equal(done('').noted, undefined)
  for (const [answer, noted] of [[true, true], [false, undefined], [null, undefined]]) {
    const f = { id: 'T/p_0123456789abcdef0123', node: 'T', partnerId: 'p_0123456789abcdef0123' }
    const api = createDeskAskApi({ friend: () => f, selfNode: () => 'T', local: { offer: async () => ({ hash: 'a'.repeat(64) }), choose: async () => answer }, remote: {} })
    const [row] = (await api.permReqList()).requests
    await api.permReqDecide({ id: row.id, hash: row.body_hash, choiceN: 1 })
    assert.equal(resultOf(await api.permReqList(), row.id).noted, noted, `這台的框 choose 回 ${answer}`)
  }
})

const PATH_H = 'C:\\Users\\asn西川\\.asn\\handoff\\交接.md'
const handoverView = (result, device) => opProgressView({ status: 'ok', op: 'handover', result }, { op: 'handover', ...(device === undefined ? {} : { device }) })
const joined = r => (r ? r.head + r.path + r.tail : undefined)
const handoverLine = (result, device) => opLineNote({ op: 'handover', name: '小橘', seq: 1, view: handoverView(result, device) })

test('換班成功帶 note_rid：記錄字含路徑與設備名，底部條的字沒有路徑', () => {
  const n = handoverLine({ handoff_path: PATH_H, note_rid: RID }, '辦公室')
  assert.equal(n.text, '小橘：已換班，新視窗接手了')
  assert.equal(joined(n.recText), `小橘：已換班，新視窗接手了。交接檔位置：${PATH_H}（在 辦公室）`)
  assert.deepEqual([n.record, n.rid], [true, RID])
})

test('拿不到路徑只寫原句、沒有空括號；查不到設備名只寫位置；沒有編號不換行', () => {
  assert.equal(handoverLine({ note_rid: RID }, '辦公室').recText, undefined)
  assert.equal(handoverLine({ handoff_path: '', note_rid: RID }, '辦公室').recText, undefined)
  assert.equal(joined(handoverLine({ handoff_path: PATH_H, note_rid: RID }, '').recText), `小橘：已換班，新視窗接手了。交接檔位置：${PATH_H}`)
  assert.equal(joined(handoverLine({ handoff_path: PATH_H, note_rid: RID }, '12d01662').recText), `小橘：已換班，新視窗接手了。交接檔位置：${PATH_H}`)
  assert.equal(joined(handoverLine({ handoff_path: PATH_H, note_rid: RID }).recText), `小橘：已換班，新視窗接手了。交接檔位置：${PATH_H}`)
  assert.equal(handoverLine({ handoff_path: PATH_H, noted: true }, '辦公室').recText, undefined)
  assert.equal(handoverLine({ handoff_path: PATH_H }, '辦公室').recText, undefined)
})

test('只有換班帶交接檔位置：別的操作即使結果裡有路徑與編號也不帶', () => {
  for (const op of ['resume', 'restart', 'close', 'rename', 'model']) {
    const v = opProgressView({ status: 'ok', op, result: { handoff_path: PATH_H, note_rid: RID } }, { op, device: '辦公室' })
    assert.equal(v.phase, 'done', op)
    assert.equal(v.recText, undefined, op)
  }
})

test('交接檔路徑很長：交給記錄時整段原樣，不先截', () => {
  const long = 'C:\\' + '長'.repeat(1500) + '\\交接.md'
  assert.equal(handoverLine({ handoff_path: long, note_rid: RID }, '辦公室').recText.path, long)
})

test('換班成功的完整那行以編號就地換掉後台那則，往來記錄補回不覆蓋也不重複', () => {
  const FULL = `小橘：已換班，新視窗接手了。交接檔位置：${PATH_H}（在 辦公室）`
  const mail = { id: RID, kind: 'sys:handover_ok', body: '小橘', from_node: 'W', created_at: '2026-12-09T01:00:00Z' }
  for (const first of ['後台先到', '本機先寫']) {
    const core = new AsnCore({ transport: {}, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
    const id = 'W/p_0123456789abcdef0123'
    core.friends.set(id, { id, node: 'W', agent: '小橘', nick: '小橘', partnerId: 'p_0123456789abcdef0123' })
    const logOf = i => { if (!core.logs.has(i)) core.logs.set(i, []); return core.logs.get(i) }
    const arrive = () => takeChatNote({ ...mail, from_agent: '小橘', from_partner_id: 'p_0123456789abcdef0123' }, { friends: core.friends, logOf, changed: () => {}, log: () => {}, now: () => 1 })
    const rec = handoverLine({ handoff_path: PATH_H, note_rid: RID }, '辦公室')
    if (first === '後台先到') { arrive(); assert.equal(core.logOf(id).length, 1); core.addBarRecord(id, rec.recText, rec.rid, 'event') }
    else { core.addBarRecord(id, rec.recText, rec.rid, 'event'); arrive() }
    assert.deepEqual(core.logOf(id).map(m => m.text), [FULL], first)
    assert.equal(mergeHistory(core.logOf(id), [{ id: RID, dir: 'them', kind: 'sys:handover_ok', body: mail.body, created_at: mail.created_at }], '小橘').added, 0, first)
  }
})
