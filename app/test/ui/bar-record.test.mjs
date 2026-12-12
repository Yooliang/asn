// 對話底部那一條留下的記錄（失敗、被截掉的長訊息、換班接手的結果）：寫進那位夥伴對話尾端的一行小字。
// 規矩：k:'sys'（跟「沒有傳出去：…」同一種，不是震動那種）、不算未讀、不動已讀位置、重新載入還在、往來記錄合併不洗掉、別位夥伴沒有；
// 三個頁面（名單、獨立對話視窗、手機）都把 ChatPane 的 bar-record 接到 core.addBarRecord。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { mergeHistory } from '../../ui/lib/chat/history.mjs'
import { lastIncomingAt, unreadAfter } from '../../ui/lib/chat/read-sync.mjs'
import { BAR_RECORD_MAX_CHARS } from '../../ui/lib/status/bar-status.mjs'
import { memStore } from '../helpers.mjs'
import { fid, withCodes } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const A = fid('W', 'W-甲'), B = fid('W', 'W-乙')
const members = () => ({ members: [withCodes({ id: 'W', name: '辦公室', agents: [
  { name: 'W-甲', status: 'idle', cwd_label: 'x' },
  { name: 'W-乙', status: 'idle', cwd_label: 'y' },
], offline_agents: [], archived_keys: [] })] })
const mk = (store, now) => new AsnCore({ transport: { list: async () => members(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9, ...(now ? { now } : {}), log: () => {} })

test('addBarRecord：在那位夥伴對話尾端加一行 k:sys，別位沒有；不算未讀、不動已讀位置；每次通知對話更新', async () => {
  const core = mk(memStore(), () => 5000)
  await core.start()
  const logs = []
  core.on('log', id => logs.push(id))
  const before = core.snapshot().friends.map(f => [f.id, f.unread])
  assert.equal(core.addBarRecord(A, '小甲：沒有成功：那台電腦沒回應，再按一次就會重試'), true)
  assert.deepStrictEqual(core.logOf(A), [{ k: 'sys', text: '小甲：沒有成功：那台電腦沒回應，再按一次就會重試', t: 5000 }], '欄位只有 k／text／t，沒有 nudge、mine、rid')
  assert.deepEqual(core.logOf(B), [], '別位夥伴沒有')
  assert.deepEqual(core.snapshot().friends.map(f => [f.id, f.unread]), before, '不增加未讀')
  assert.equal(lastIncomingAt(core.logOf(A)), 0); assert.equal(unreadAfter(core.logOf(A), 0), 0, '算收信的判斷不把它當來信')
  assert.deepEqual(logs, [A])
  await core.stop()
})

test('addBarRecord：不在名單、沒有字就不寫；空白壓成一個；太長只留前面一段', async () => {
  const core = mk(memStore())
  await core.start()
  assert.equal(core.addBarRecord(fid('X', 'X-丙'), '有字'), false, '不在名單（已移除、群組）')
  assert.equal(core.addBarRecord(A, '   \n  '), false)
  assert.equal(core.addBarRecord(A, undefined), false)
  assert.equal(core.logOf(A).length, 0)
  assert.equal(core.addBarRecord(A, '小甲：  已換班，\n新視窗接手了'), true)
  assert.equal(core.logOf(A)[0].text, '小甲： 已換班， 新視窗接手了')
  assert.equal(core.addBarRecord(A, '長'.repeat(BAR_RECORD_MAX_CHARS + 50)), true)
  assert.equal([...core.logOf(A)[1].text].length, BAR_RECORD_MAX_CHARS)
  await core.stop()
})

test('記錄上限 600：剛好放得下的不動；超長的交接檔位置只截路徑前段、檔名與設備名都在', async () => {
  const core = mk(memStore())
  await core.start()
  try {
    assert.equal(BAR_RECORD_MAX_CHARS, 600)
    const head = '小甲：已換班，新視窗接手了。交接檔位置：', tail = '（在 辦公室）', name = '\\交接-2026-12-13.md'
    const exact = { head, path: 'C:' + '長'.repeat(BAR_RECORD_MAX_CHARS - head.length - tail.length - 2 - name.length) + name, tail }
    assert.equal(core.addBarRecord(A, exact), true)
    assert.equal(core.logOf(A)[0].text, head + exact.path + tail)
    assert.equal(core.logOf(A)[0].text.length, BAR_RECORD_MAX_CHARS)
    assert.equal(core.addBarRecord(A, { head, path: 'C:' + '長'.repeat(900) + name, tail }), true)
    const got = core.logOf(A)[1].text
    assert.equal(got.length, BAR_RECORD_MAX_CHARS)
    assert.ok(got.startsWith(head + 'C:') && got.endsWith('…' + name + tail), got)
  } finally {
    await core.stop()
  }
})

test('檔名加設備名比剩餘空間還長：退回直接截前 600 字', async () => {
  const core = mk(memStore())
  await core.start()
  try {
    const head = '小甲：已換班，新視窗接手了。交接檔位置：', tail = '（在 辦公室）', path = 'C:\\' + '長'.repeat(700) + '.md'
    assert.equal(core.addBarRecord(A, { head, path, tail }), true)
    assert.equal(core.logOf(A)[0].text, (head + path + tail).slice(0, BAR_RECORD_MAX_CHARS))
  } finally {
    await core.stop()
  }
})

test('設備名含斜線：檔名照樣保住，設備名整段在句尾', async () => {
  const core = mk(memStore())
  await core.start()
  try {
    const head = '小甲：已換班，新視窗接手了。交接檔位置：', tail = '（在 北/南 辦公室）', name = '/交接-2026-12-13.md'
    assert.equal(core.addBarRecord(A, { head, path: '/home/' + '長'.repeat(900) + name, tail }), true)
    const got = core.logOf(A)[0].text
    assert.equal(got.length, BAR_RECORD_MAX_CHARS)
    assert.ok(got.endsWith('…' + name + tail), got)
  } finally {
    await core.stop()
  }
})


test('重新載入還在（存檔後新開一個 core 讀得到）', async () => {
  const store = memStore()
  const c1 = mk(store)
  await c1.start()
  c1.addBarRecord(A, '小甲：已換班，新視窗接手了')
  await c1.stop()   // stop 會把存檔寫完
  const c2 = mk(store)
  await c2.start()
  assert.deepEqual(c2.logOf(A).map(m => [m.k, m.text]), [['sys', '小甲：已換班，新視窗接手了']])
  await c2.stop()
})

test('往來記錄合併（打開對話向後台補信）不會洗掉這一行', () => {
  const log = [{ k: 'sys', text: '小甲：沒有成功：x', t: 1 }]
  const { log: merged } = mergeHistory(log, [], '小甲')
  assert.deepEqual(merged.filter(m => m.k === 'sys').map(m => m.text), ['小甲：沒有成功：x'])
})

test('三個頁面都把對話窗的 bar-record 接到 core.addBarRecord（整合的名單頁、獨立的對話視窗、手機）', () => {
  assert.match(read('ui/pages/list/list.html'), /@bar-record="addBarRecord"/)
  assert.match(read('ui/pages/m/m.html'), /@bar-record="addBarRecord"/)
  assert.match(read('ui/pages/chat/chat.html'), /@bar-record="barRecord"/)
  assert.match(jsSource('ui/pages/list/list.js'), /nudgeTo, addBarRecord, sendAttachTo/)
  assert.match(jsSource('ui/pages/m/use-chats.mjs'), /const addBarRecord = e => \{ if \(!isRoomChat\(e\?\.friendId\)\) core\.addBarRecord\(e\?\.friendId, e\?\.text, e\?\.rid, e\?\.look\) \}/)
  assert.match(jsSource('ui/pages/m/m.js'), /nudgeTo, addBarRecord, sendAttachTo/)
  // 獨立對話視窗：請名單視窗代寫（跟震動、傳附件同一條 asn:cmd 路）；名單頁收到指令寫進對話
  const chat = read('ui/pages/chat/chat.js')   // 同一個函式：交給對話窗（回傳給畫面），也給對話裡的選項框用
  assert.match(chat, /const barRecord = e => emit\('asn:cmd', \{ op: 'bar-record', id: e\?\.friendId \|\| id, text: e\?\.text, rid: e\?\.rid, look: e\?\.look \}\)/)
  assert.match(chat, /^ +barRecord,$/m)
  const open = read('ui/pages/list/chat-open.mjs')
  assert.match(open, /c\.op === 'bar-record'\) \{ if \(!isRoomChat\(c\.id\)\) core\.addBarRecord\(c\.id, c\.text, c\.rid, c\.look\) \}/)
  assert.match(open, /export const addBarRecord = e => \(isRoomChat\(e\?\.friendId\) \? false : core\.addBarRecord\(e\?\.friendId, e\?\.text, e\?\.rid, e\?\.look\)\)/)
})

test('對話窗宣告了 bar-record 這個事件（不宣告，頁面接不到）', () => {
  assert.match(jsSource('ui/lib/chat/chatpane.mjs'), /emits: \[[^\]]*'bar-record'[^\]]*\]/)
})
