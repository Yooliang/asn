// #2441：夥伴的「要重新登入」「額度用完」狀態要傳到畫面；不認得的狀態不再當成線上。
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildFriends, statusOf, isDeviceLiveStatus } from '../../ui/lib/roster/roster.mjs'
import { SCREEN_STATUS, RAW_STATUS, announcesLogin, friendStatusText, MY_STATUS_OPTIONS, myStatusOf } from '../../ui/lib/partner/partner-status.mjs'
import { loginNote, warnKind } from '../../ui/lib/call/head-tone.mjs'
import { nameplateView } from '../../ui/lib/chat/actionbar.mjs'
import { statusNote } from '../../ui/lib/roster/tabs.mjs'
import { aiChoices } from '../../ui/lib/rooms/groups.mjs'
import { infoRows } from '../../ui/lib/partner/partner-ops.mjs'
import { memStore, sleep } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { withCodes } from '../fake-relay.mjs'

const rd = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const logged = fn => {
  const spy = mock.method(console, 'info', () => {})
  try { fn(); return spy.mock.calls.map(c => c.arguments.join(' ')) } finally { spy.mock.restore() }
}

test('statusOf：login-required＝要重新登入；quota、limit＝額度用完；原有的忙碌、暫離、已停止、線上不變', () => {
  assert.equal(statusOf('login-required'), 'login-required')
  assert.equal(statusOf(' Login-Required '), 'login-required')
  assert.equal(statusOf('quota'), 'quota')
  assert.equal(statusOf('limit'), 'quota')
  for (const s of ['busy', 'working', 'running', 'thinking']) assert.equal(statusOf(s), 'busy', s)
  for (const s of ['waiting', 'away', 'blocked', 'paused']) assert.equal(statusOf(s), 'away', s)
  assert.equal(statusOf('stopped'), 'stopped')
  for (const s of ['idle', 'online']) assert.equal(statusOf(s), 'online', s)
  assert.equal(statusOf('idle', true), 'running', '程序條目照舊一律 running')
})

test('statusOf：空值、沒有 status 欄位維持原本的意思（線上）', () => {
  for (const s of ['', '  ', null, undefined]) assert.equal(statusOf(s), 'online', String(s))
})

test('statusOf：不認得的狀態＝狀態不明（不是線上），原始值記一行 log，同一個值只記一次', () => {
  const lines = logged(() => {
    assert.equal(statusOf('zz-new-state-1'), 'unknown')
    assert.equal(statusOf('ZZ-New-State-1'), 'unknown')
    assert.equal(statusOf('zz-new-state-1'), 'unknown')
    assert.equal(statusOf('zz-new-state-2'), 'unknown')
    assert.equal(statusOf('constructor'), 'unknown', '原型上的名字不算已登記')
  })
  assert.equal(lines.filter(l => l.includes('zz-new-state-1')).length, 1, '同一個值只記一次')
  assert.equal(lines.filter(l => l.includes('zz-new-state-2')).length, 1)
  assert.ok(lines.every(l => l.includes('狀態不明')))
  const again = logged(() => { statusOf('zz-new-state-1'); statusOf('idle'); statusOf('login-required') })
  assert.deepEqual(again, [], '已記過的、認得的、空值都不再記')
})

test('buildFriends：名單帶 login-required／quota／limit／不認得的值，friend.status 照實反映', () => {
  const f = buildFriends([withCodes({ id: 'T', agents: [
    { name: 'T-甲', status: 'login-required' }, { name: 'T-乙', status: 'quota' }, { name: 'T-丙', status: 'limit' },
    { name: 'T-丁', status: 'zz-new-state-3' }, { name: 'T-戊', status: 'idle' }, { name: 'T-己' },
  ] })], { selfNode: 'X', selfName: 'X-ASN' })
  assert.deepEqual(Object.fromEntries(f.map(x => [x.agent, x.status])), { 'T-甲': 'login-required', 'T-乙': 'quota', 'T-丙': 'quota', 'T-丁': 'unknown', 'T-戊': 'online', 'T-己': 'online' })
  for (const x of f) assert.equal(isDeviceLiveStatus(x.status), true, `${x.agent} 所在的設備是活的`)
})

test('畫面：名單灰字、名牌、對話標題都看得到新狀態（用的是同一份對照表）', () => {
  assert.equal(statusNote('login-required'), '(要重新登入)')
  assert.equal(statusNote('quota'), '(額度用完)')
  assert.equal(statusNote('unknown'), '(狀態不明)')
  assert.equal(statusNote('online'), '', '線上不加字')
  assert.equal(nameplateView({ nick: '甲', device: 'PC', status: 'login-required' }).sub, 'PC・要重新登入')
  assert.equal(nameplateView({ nick: '甲', device: 'PC', status: 'quota' }).state, '額度用完')
  assert.equal(nameplateView({ nick: '甲', device: 'PC', status: 'unknown' }).state, '狀態不明')
  assert.equal(nameplateView({ nick: '甲', device: 'PC', status: 'busy' }).state, '忙碌', '原有的不變')
  const rows = aiChoices([{ id: 'T/a', node: 'T', agent: 'a', nick: 'a', status: 'login-required' }, { id: 'T/b', node: 'T', agent: 'b', nick: 'b', status: 'online' }])
  assert.deepEqual(rows.map(r => r.key), ['T~b', 'T~a'], '能收信的排在要重新登入的前面')
  assert.equal(infoRows({ status: 'login-required' }).find(r => r.label === '狀態').value, '要重新登入')
  assert.equal(infoRows({ status: 'limit' }).find(r => r.label === '狀態').value, '額度用完')
})

test('對話視窗：login-required 帶到 friend.status，「要重新登入」資訊橫幅真的出現；額度用完、狀態不明不加「可能無法馬上回應」那一行', () => {
  assert.equal(warnKind('login-required'), 'login')
  assert.equal(warnKind('quota'), null, '額度用完：只留名牌與灰字')
  assert.equal(warnKind('unknown'), null, '狀態不明：只留名牌與灰字')
  assert.equal(warnKind('away'), 'status', '暫離照舊有說明')
  assert.equal(warnKind('online'), null)
  const friend = buildFriends([withCodes({ id: 'T', name: '甲機', agents: [{ name: 'Gemini', status: 'login-required', engine: 'gemini' }] })], { selfNode: 'X', selfName: 'X-ASN' })[0]
  assert.equal(warnKind(friend.status), 'login')
  assert.match(loginNote(friend), /Gemini 需要重新登入/)
  const cp = jsSource('ui/lib/chat/chatpane.mjs')
  const loginBanner = cp.match(/<asn-note v-if="warn === 'login'"([^>]*)>\{\{ loginText \}\}<\/asn-note>/)
  assert.ok(loginBanner, '要重新登入的橫幅接在 warn === login 上，字句沿用 loginNote')
  assert.match(loginBanner[1], /\bbanner\b/, '是橫幅')
  assert.doesNotMatch(loginBanner[1], /kind=|action-label|@action/, '資訊種類（預設 info）、沒有動作鈕')
  assert.match(cp, /warnKind\(props\.friend\?\.status/)
})

test('「已經登入」通知：只在從離線或要重新登入變成真的能用時發；轉成要重新登入、額度用完、狀態不明不發', async () => {
  let agents = [{ name: 'T-甲', status: 'idle' }]
  const transport = { list: async () => ({ members: [withCodes({ id: 'T', name: 'T機', agents })] }), inbox: async () => ({ messages: [] }), ack: async () => ({}), sentStatus: async () => [] }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'S', windowName: 'S-ASN', now: () => 1 })
  const notes = []
  core.on('notify', n => { if (n.kind === 'login') notes.push(`${n.friend.agent}:${n.friend.status}`) })
  const step = async next => { agents = next; await core.refreshRoster(); await sleep(5) }
  await step([{ name: 'T-甲', status: 'idle' }])                                          // 第一輪只記現況
  await step([{ name: 'T-甲', status: 'idle' }, { name: 'T-乙', status: 'login-required' }])
  assert.deepEqual(notes, [], '新出現就是登入失效：不能通知成已經登入')
  await step([{ name: 'T-甲', status: 'login-required' }, { name: 'T-乙', status: 'login-required' }])
  assert.deepEqual(notes, [], '線上轉成要重新登入：不通知')
  await step([{ name: 'T-甲', status: 'quota' }, { name: 'T-乙', status: 'zz-new-state-4' }])
  assert.deepEqual(notes, [], '轉成額度用完、狀態不明：不通知')
  await step([{ name: 'T-甲', status: 'idle' }, { name: 'T-乙', status: 'idle' }])
  assert.deepEqual(notes, [], '額度用完、狀態不明變回線上：不是重新登入，不通知')
  await step([{ name: 'T-甲', status: 'login-required' }, { name: 'T-乙', status: 'idle' }])
  await step([{ name: 'T-甲', status: 'busy' }, { name: 'T-乙', status: 'idle' }])
  assert.deepEqual(notes, ['T-甲:busy'], '要重新登入 → 能用：發一次')
  await step([{ name: 'T-乙', status: 'idle' }])                                          // 甲離線
  await step([{ name: 'T-甲', status: 'idle' }, { name: 'T-乙', status: 'idle' }])
  assert.deepEqual(notes, ['T-甲:busy', 'T-甲:online'], '離線 → 上線：照舊發')
})

test('announcesLogin：判斷表（用獨立的 announces 旗標；awaiting 發、running 與 stopped 不發）', () => {
  assert.equal(announcesLogin(undefined, 'online'), true)
  assert.equal(announcesLogin('offline', 'busy'), true)
  assert.equal(announcesLogin('login-required', 'away'), true)
  assert.equal(announcesLogin('offline', 'awaiting'), true, '等你按確認：發')
  assert.equal(announcesLogin('login-required', 'awaiting'), true)
  assert.equal(announcesLogin('offline', 'running'), false, '程序掃描條目：每次本機啟動一個 CLI 都會出現，不發')
  assert.equal(announcesLogin('login-required', 'running'), false)
  assert.equal(announcesLogin('offline', 'stopped'), false)
  assert.equal(announcesLogin('offline', 'login-required'), false)
  assert.equal(announcesLogin('offline', 'quota'), false)
  assert.equal(announcesLogin('offline', 'unknown'), false)
  assert.equal(announcesLogin('offline', 'unavailable'), false)
  assert.equal(announcesLogin('online', 'online'), false)
  assert.equal(announcesLogin('online', 'busy'), false)
  assert.deepEqual(Object.keys(SCREEN_STATUS).filter(k => SCREEN_STATUS[k].announces).sort(), ['awaiting', 'away', 'busy', 'online'], '旗標與裁決一致')
  for (const [k, v] of Object.entries(SCREEN_STATUS)) assert.equal(typeof v.announces, 'boolean', `${k} 要明寫 announces`)
})

test('手機對話標題副標（friendStatusText）：每一種狀態都有正確白話字，不再是空白', () => {
  assert.equal(friendStatusText({ status: 'login-required' }), '要重新登入')
  assert.equal(friendStatusText({ status: 'quota' }), '額度用完')
  assert.equal(friendStatusText({ status: 'unknown' }), '狀態不明')
  assert.equal(friendStatusText({ status: 'stopped' }), '已停止')
  assert.equal(friendStatusText({ status: 'unavailable' }), '暫時不可用')
  assert.equal(friendStatusText({ status: 'online' }), '線上')
  assert.equal(friendStatusText({ status: 'busy' }), '忙碌')
  assert.equal(friendStatusText({ status: 'away' }), '暫離')
  assert.equal(friendStatusText({ status: 'offline' }), '顯示為離線')
  assert.equal(friendStatusText({ status: 'running' }), '執行中・僅顯示')
  assert.equal(friendStatusText({ status: 'online', awaiting: true }), '等你在那台電腦按確認')
  assert.equal(friendStatusText({ status: 'constructor' }), '', '原型上的名字不算')
  assert.equal(friendStatusText(null), '')
  assert.doesNotMatch(rd('pages/list/list.js'), /const STATUS = \{/)
})

test('「我的狀態」下拉的選項字取自同一份對照表', () => {
  assert.deepEqual(MY_STATUS_OPTIONS, { online: '線上', busy: '忙碌', away: '暫離', offline: '顯示為離線' })
  assert.deepEqual(['running', 'offline', 'away', undefined, 'constructor'].map(myStatusOf), ['online', 'offline', 'away', 'online', 'online'], '以前存下的「執行中」回到線上')
})

test('開啟 ASN 時，以前存下、選單上已經沒有的狀態收回線上；選單上有的照舊', () => {
  const src = readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')
  const lines = /^export const me = reactive\([\s\S]*?(?=^export const notifyPrefs)/m.exec(src)[0].replace('export const', 'const')
  const opened = saved => new Function('reactive', 'savedMe', 'info', 'myStatusOf', `${lines}; return me.status`)(x => x, { me: saved }, { window_name: 'w' }, myStatusOf)
  assert.deepEqual([{ status: 'running' }, { status: 'away' }, { status: 'offline' }, {}, undefined].map(opened), ['online', 'away', 'offline', 'online', 'online'])
})

test('對照表自身一致：每個狀態都有字、都有圓點樣式；各檔不再各寫一份清單', () => {
  for (const [k, v] of Object.entries(SCREEN_STATUS)) assert.ok(v.label && v.plate, k)
  for (const [raw, v] of Object.entries(RAW_STATUS)) assert.ok(SCREEN_STATUS[v.to] && v.text, raw)
  const css = rd('themes/base/style.css')
  for (const [k, v] of Object.entries(SCREEN_STATUS)) assert.ok(css.includes(`.dp.st-${v.look ?? k}`), `style.css 少了 .dp.st-${v.look ?? k}（${k}）`)
  assert.ok(Object.keys(SCREEN_STATUS).includes('login-required') && Object.keys(SCREEN_STATUS).includes('quota') && Object.keys(SCREEN_STATUS).includes('unknown'))
  assert.doesNotMatch(jsSource('ui/lib/chat/chatpane.mjs'), /const STATUS = \{/)
  assert.doesNotMatch(rd('lib/chat/actionbar.mjs'), /const PLATE_STATUS = \{/)
  assert.doesNotMatch(rd('lib/partner/partner-ops.mjs'), /const STATUS_TEXT = \{/)
  assert.doesNotMatch(rd('lib/rooms/groups.mjs'), /const STATUS_RANK = \{/)
  assert.doesNotMatch(rd('lib/roster/tabs.mjs'), /const NOTE = \{/)
  assert.doesNotMatch(rd('lib/roster/roster.mjs'), /const (BUSY|AWAY) = new Set/)
})
