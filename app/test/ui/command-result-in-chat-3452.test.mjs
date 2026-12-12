import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { U, fid, PID, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }, { name: 'W-忙', status: 'working', cwd_label: 'x' }] },
].map(withCodes)
const POLICY = fid('W', 'W-政策')
const OTHER = fid('W', 'W-忙')

function setup() {
  const inbox = []
  const sent = []
  const transport = {
    list: async () => ({ members }),
    inbox: async () => ({ messages: inbox.splice(0) }),
    ack: async () => ({}),
    send: async p => { sent.push(p); return { id: U(500 + sent.length) } },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs: 300_000 })
  const notes = []
  core.on('notify', n => notes.push(n))
  return { core, inbox, sent, notes }
}

const mailroom = (i, body, extra = {}) => ({ id: U(800 + i), from_node: 'W', from_agent: 'W-收發室', to_agent: NAME, body, trust: 'member', created_at: new Date().toISOString(), ...extra })
const noticeLog = core => core.logOf('notice:me')

test('_3452_對某位夥伴送的 /指令_收發室回的結果進那位的對話框當系統提示_不進通知頁', async () => {
  const { core, inbox, sent, notes } = setup()
  await core.refreshRoster()
  assert.equal((await core.send(POLICY, '/effort high')).ok, true)
  inbox.push(mailroom(1, '已執行 /effort', { reply_to: U(501) }))
  await core.pull('test')
  assert.equal(sent[0].body, '/effort high')
  const row = core.logOf(POLICY).at(-1)
  assert.deepEqual({ k: row.k, text: row.text }, { k: 'sys', text: '已執行 /effort' })
  assert.deepEqual(noticeLog(core), [], '通知頁沒有這一則')
  assert.ok(!core.snapshot().friends.some(f => f.id === 'notice:me' && f.unread > 0))
  assert.equal(core.logOf(OTHER).length, 0, '別位的對話不受影響')
  assert.equal(core.snapshot().friends.find(f => f.id === POLICY).unread, 0, '自己下的指令的結果不算未讀')
  assert.deepEqual(notes.map(n => [n.kind, n.friend.id, n.line]), [['msg', POLICY, '已執行 /effort']], '提示照常跳，掛在那位夥伴')
})

test('_3452_沒執行的結果也一樣進那位的對話框_回覆對象不改成收發室那封', async () => {
  const { core, inbox, sent } = setup()
  await core.refreshRoster()
  await core.send(POLICY, '/model opus')
  inbox.push(mailroom(2, '沒執行 /model：視窗已經關了、換了，或外掛沒有回報', { reply_to: U(501) }))
  await core.pull('test')
  assert.equal(core.logOf(POLICY).at(-1).text, '沒執行 /model：視窗已經關了、換了，或外掛沒有回報')
  await core.send(POLICY, '好')
  assert.equal(sent[1].reply_to, undefined, '下一封不回覆收發室的那封')
})

test('_3452_同一封結果重送_對話框只留一列', async () => {
  const { core, inbox } = setup()
  await core.refreshRoster()
  await core.send(POLICY, '/effort high')
  inbox.push(mailroom(3, '已執行 /effort', { reply_to: U(501) }))
  await core.pull('test')
  inbox.push(mailroom(3, '已執行 /effort', { reply_to: U(501) }))
  await core.pull('test')
  assert.equal(core.logOf(POLICY).filter(x => x.k === 'sys').length, 1)
})

test('_3452_對不到本人送出的 /指令_照舊進通知頁不吞掉', async () => {
  const { core, inbox } = setup()
  await core.refreshRoster()
  await core.send(POLICY, '一般的話')
  inbox.push(mailroom(4, '已執行 /effort', { reply_to: U(501) }))
  inbox.push(mailroom(5, '已執行 /effort', { reply_to: U(599) }))
  inbox.push(mailroom(6, '這台的夥伴在等你回答'))
  await core.pull('test')
  assert.deepEqual(noticeLog(core).map(x => x.text), ['已執行 /effort', '已執行 /effort', '這台的夥伴在等你回答'])
  assert.ok(!core.logOf(POLICY).some(x => x.k === 'sys'))
})

test('_3452_夥伴本人回信帶 reply_to_照舊是一般訊息', async () => {
  const { core, inbox } = setup()
  await core.refreshRoster()
  await core.send(POLICY, '/effort high')
  inbox.push({ id: U(807), from_node: 'W', from_agent: 'W-政策', from_partner_id: PID('W', 'W-政策'), to_agent: NAME, body: '好的', trust: 'member', reply_to: U(501), created_at: new Date().toISOString() })
  await core.pull('test')
  const row = core.logOf(POLICY).at(-1)
  assert.deepEqual({ k: row.k, text: row.text }, { k: 'them', text: '好的' })
})

test('_3452_指令結果回來_不清掉那位夥伴的等你回覆標記', async () => {
  const { core, inbox } = setup()
  await core.refreshRoster()
  await core.send(POLICY, '幫我看一下這個')
  await core.send(POLICY, '/effort high')
  const waitingOf = () => core.snapshot().friends.find(f => f.id === POLICY).waiting
  const before = waitingOf()
  assert.equal(before, true, '前提：一般的話送出後在等回覆')
  inbox.push(mailroom(8, '已執行 /effort', { reply_to: U(502) }))
  await core.pull('test')
  assert.equal(core.logOf(POLICY).at(-1).k, 'sys', '前提：結果進了對話框')
  assert.equal(waitingOf(), before, '指令結果不是那位的回覆，不該動等待標記')
})

test('_3452_回信編號對到對方送來的那一列_就算以斜線開頭_照舊進通知頁', async () => {
  const { core, inbox } = setup()
  await core.refreshRoster()
  inbox.push({ id: U(709), from_node: 'W', from_agent: 'W-政策', from_partner_id: PID('W', 'W-政策'), to_agent: NAME, body: '/compact', trust: 'member', created_at: new Date().toISOString() })
  await core.pull('test')
  assert.equal(core.logOf(POLICY).at(-1).k, 'them', '前提：對方那一列以斜線開頭')
  inbox.push(mailroom(9, '已執行 /compact', { reply_to: U(709) }))
  await core.pull('test')
  assert.deepEqual(noticeLog(core).map(x => x.text), ['已執行 /compact'], '只認本人送出的那一列')
  assert.ok(!core.logOf(POLICY).some(x => x.k === 'sys'))
})
