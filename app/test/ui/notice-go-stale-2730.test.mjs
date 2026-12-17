// #2730：手機通知分頁底部的去處列，原因消失的通知不再卡著。
// 資料從真的收信（core）一路進通知對話，再經 noticeGoRows；現況（登入是否仍失效）由呼叫端傳入，現在時間可注入。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { claudeLoginLostOf } from '../../ui/lib/account/account-roster.mjs'
import { NOTICE_GO_QUOTA_MAX_AGE_MS, NOTICE_ID, noticeGoRows } from '../../ui/lib/notice/notice.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const NAME = 'T-ASN'
const NOW = Date.parse('2026-12-06T12:00:00Z')
const HOUR = 3600 * 1000
const roster = () => [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [{ name: 'A-政策', status: 'idle' }] }, { id: 'B', agents: [{ name: 'B-政策', status: 'idle' }] }]
let seq = 0
// 一封後台寄來的通知：from＝寄件電腦的節點，ago＝多久以前（毫秒）
const note = (from, topic, ago = 0) => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, from_node: from, from_agent: `${from}-政策`, kind: `notice:${topic}`,
  body: `${from}：${topic}\n內容`, to_agent: NAME, trust: 'member', created_at: new Date(NOW - ago).toISOString(),
})
async function logOf(msgs) {
  const core = new AsnCore({ transport: { list: async () => ({ members: roster() }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}
const rowsOf = (log, opt = {}) => noticeGoRows(log, { now: NOW, ...opt })
const nodes = rows => rows.map(r => r.go.node)

test('甲：A 的 login 通知，但現況 A 已登入正常 → 不列；現況仍失效或不知道 → 照列', async () => {
  const log = await logOf([note('A', 'login', HOUR)])
  assert.deepEqual(nodes(rowsOf(log, { loginLost: () => false })), [], '已恢復不列')
  assert.deepEqual(nodes(rowsOf(log, { loginLost: () => true })), ['A'], '仍失效照列')
  assert.deepEqual(nodes(rowsOf(log, { loginLost: () => undefined })), ['A'], '不知道照列')
  assert.deepEqual(nodes(rowsOf(log)), ['A'], '沒傳現況＝不知道')
})

test('乙：同一台連續三則 quota → 只剩最新那一則', async () => {
  const log = await logOf([note('A', 'quota', 3 * HOUR), note('A', 'quota', 2 * HOUR), note('A', 'quota', HOUR)])
  const rows = rowsOf(log)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].t, NOW - HOUR, '留的是最新那則')
})

test('丙：quota 超過 24 小時不列；剛好 24 小時內仍列', async () => {
  assert.equal(NOTICE_GO_QUOTA_MAX_AGE_MS, 24 * HOUR)
  assert.deepEqual(nodes(rowsOf(await logOf([note('A', 'quota', 24 * HOUR)]))), ['A'], '剛好 24 小時：列')
  assert.deepEqual(nodes(rowsOf(await logOf([note('A', 'quota', 24 * HOUR + 1)]))), [], '超過 24 小時：不列')
  assert.deepEqual(nodes(rowsOf(await logOf([note('A', 'login', 48 * HOUR)]))), ['A'], '登入通知不看時效')
})

test('沒有時間戳（t 為 0）的 quota 通知無從判斷時效，照列', () => {
  const log = [{ k: 'them', t: 0, id: 'q0', kind: 'notice:quota', node: 'A', text: '額度用完\n…' }]
  assert.deepEqual(nodes(rowsOf(log)), ['A'])
})

test('丁：另一台電腦、另一個主題的通知不受影響', async () => {
  const log = await logOf([note('A', 'quota', 3 * HOUR), note('B', 'quota', 2 * HOUR), note('A', 'login', HOUR), note('A', 'quota', 30 * 60 * 1000)])
  const rows = rowsOf(log, { loginLost: node => node === 'A', max: 10 })
  assert.deepEqual(rows.map(r => [r.go.node, r.kind]), [['A', 'notice:quota'], ['A', 'notice:login'], ['B', 'notice:quota']])
  // B 已恢復不影響 A：只對 B 說已恢復，A 的 login 照列
  const rows2 = rowsOf(await logOf([note('A', 'login', HOUR), note('B', 'login', 2 * HOUR)]), { loginLost: node => node === 'A' })
  assert.deepEqual(nodes(rows2), ['A'])
})

test('戊：waiting_login 與 login 同規則（已恢復不列、同台同主題只留最新）', async () => {
  const log = await logOf([note('A', 'waiting_login', 2 * HOUR), note('A', 'waiting_login', HOUR)])
  assert.deepEqual(rowsOf(log, { loginLost: () => false }), [])
  const rows = rowsOf(log, { loginLost: () => true })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].t, NOW - HOUR)
})

test('接線：手機把設備樹與帳號列表合併後的現況（claudeLoginLostEither，#2730 補）與現在時間交給 noticeGoRows', () => {
  assert.match(jsSource('ui/parts/notice-page.mjs'), /noticeGoRows\(log\.value, \{\n\s*now: Date\.now\(\),\n\s*loginLost: node => claudeLoginLostEither\(devices\.value, roster\.value, node\),\n\s*quotaOut: \(node, since\) => claudeQuotaOutFromRoster\(roster\.value, node, \{ since \}\),\n\s*chatState: chatStateIn\(friends\.value\),\n\s*newDevicePending: \(node, since\) => newDevicePendingOf\(devices\.value, replaceState, node, since\),\n\s*\}\)/)
})

test('現況取自真的 buildDeviceTree 產出：登入失效＝true、已回報且正常＝false、沒回報＝不知道', () => {
  const S = 'aaaaaaaa-0000-4000-8000-000000000001', BAD = 'bbbbbbbb-0000-4000-8000-000000000002', OK = 'cccccccc-0000-4000-8000-000000000003', NONE = 'dddddddd-0000-4000-8000-000000000004'
  const fr = (node, device, agent) => ({ node, device, agent, engine: 'claude', status: 'online', kind: null, partnerId: 'eeeeeeee-0000-4000-8000-0000000000aa' })
  const rep = accounts => ({ error: '', asnOnline: true, reportedAt: new Date(NOW - 60 * 1000).toISOString(), accounts })
  const acct = (email, extra = {}) => ({ vendor: 'claude', email, plan: 'pro', current: true, ...extra })
  const tree = buildDeviceTree({
    friends: [fr(S, '家用機', 'a1'), fr(BAD, '工作機', 'w1'), fr(OK, '辦公室', 'o1'), fr(NONE, '新電腦', 'n1')], nodeOrder: [S, BAD, OK, NONE], selfNode: S, now: NOW,
    asn: { [BAD]: [{ status: 'online' }], [OK]: [{ status: 'online' }], [NONE]: [{ status: 'online' }] },
    launchers: { [S]: { profiles: [{ id: 'claude' }] }, [BAD]: { profiles: [{ id: 'claude' }] }, [OK]: { profiles: [{ id: 'claude' }] } },
    reports: { [BAD]: rep([acct('bad@x.test', { login_failed: true })]), [OK]: rep([acct('ok@x.test')]), [NONE]: rep([]) },
    self: { claude: [], codex: { loggedIn: false, text: '' } },
  })
  assert.deepEqual([BAD, OK, NONE, 'not-in-tree'].map(n => claudeLoginLostOf(tree, n)), [true, false, undefined, undefined])
})

test('現況取自設備樹：有登入失效的帳號＝true、都正常＝false、沒回報或沒帳號＝不知道', () => {
  const dev = (key, accounts, reported = true) => ({ key, vendors: [{ key: 'claude', reported, accounts }] })
  const tree = [dev('A', [{ email: 'a@x.test', loginFailed: true }]), dev('B', [{ email: 'b@x.test' }]), dev('C', [], true), dev('D', [{ email: 'd@x.test' }], false), { key: 'E', vendors: [] }]
  assert.deepEqual(['A', 'B', 'C', 'D', 'E', 'Z'].map(n => claudeLoginLostOf(tree, n)), [true, false, undefined, undefined, undefined, undefined])
  assert.equal(claudeLoginLostOf(null, 'A'), undefined)
})
