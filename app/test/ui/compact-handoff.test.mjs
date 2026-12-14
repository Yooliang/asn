// 視窗壓縮 N 次自動交接（#1852）：工作管理員「壓縮次數」欄、「交接」鈕、交接中不能停止、設定頁的開關與次數、各處接線。
// 壓縮次數的數法、額度門檻、不重複觸發的守門測試在 Rust（bridge/compact/tests.rs、partner_ops/tests/compact.rs）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { COMPACT_N_DEFAULT, COMPACT_N_MAX, COMPACT_N_MIN, COMPACT_QUOTA_DEFAULT, COMPACT_QUOTA_MAX, COMPACT_QUOTA_MIN, clampCompactN, clampCompactQuota } from '../../ui/lib/settings/compact-handoff.mjs'
import { COLUMNS, DASH, TEXT, compactCell, createTaskManager, stopPlan, stopRequest, viewRow } from '../../ui/lib/tasks/task-manager.mjs'
import { noticeCategory } from '../../ui/lib/notice/notice.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { styleCss } from '../helpers/ui-css.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const readRepo = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = 1_800_000_000_000
const SELF = 'P'
const row = (o = {}) => ({ kind: 'claude', name: '小悠', engine: 'claude', pid: 100, memory_bytes: 1 << 29, started_ms: NOW - 3600_000, status: 'busy', by_asn: true, cwd: 'G:/work', live: true, session_id: 'sid-1', partner_id: 'p_00000000000000000001', ...o })
// 名單上的好友帶夥伴代號，工作管理員的列用它的 partner_id 對上好友（不用名字）
const friend = (o = {}) => ({ node: SELF, agent: '小悠', partnerId: 'p_00000000000000000001', engine: 'claude', status: 'idle', ...o })
const OPS_OK = { signedIn: true, loaded: true, checking: false, machines: { [SELF]: { online: true, launcher: { profiles: [] } } } }
const ctx = (friends = [friend()]) => ({ friends, selfNode: SELF, ops: OPS_OK, asn: {} })

test('次數夾在 2～10，缺值或不是數字用 3（和 Rust 同一個範圍）', () => {
  assert.deepEqual([COMPACT_N_MIN, COMPACT_N_MAX, COMPACT_N_DEFAULT], [2, 10, 3])
  assert.equal(clampCompactN(1), 2)
  assert.equal(clampCompactN(99), 10)
  assert.equal(clampCompactN('5'), 5)
  assert.equal(clampCompactN(4.6), 5)
  assert.equal(clampCompactN(undefined), 3)
  assert.equal(clampCompactN(NaN, 7), 7, '不是數字就維持原本的值')
  assert.equal(clampCompactN('', 7), 7)
  assert.equal(clampCompactN(null, 'x'), 3)
})

test('#3915 總額度門檻夾在 50～99，缺值或不是數字用 98（和 Rust 同一個範圍）', () => {
  assert.deepEqual([COMPACT_QUOTA_MIN, COMPACT_QUOTA_MAX, COMPACT_QUOTA_DEFAULT], [50, 99, 98])
  assert.equal(clampCompactQuota(10), 50)
  assert.equal(clampCompactQuota(100), 99)
  assert.equal(clampCompactQuota('90'), 90)
  assert.equal(clampCompactQuota(90.6), 91)
  assert.equal(clampCompactQuota(undefined), 98)
  assert.equal(clampCompactQuota(NaN, 90), 90, '不是數字就維持原本的值')
  assert.equal(clampCompactQuota('', 90), 90)
  assert.equal(clampCompactQuota(null, 'x'), 98)
})

test('#3915 讀橋狀態時門檻照狀態的值，不是固定 98', () => {
  assert.match(read('ui/pages/list/startup-prefs.mjs'), /compactQuotaPct: clampCompactQuota\(s\.compact_handoff_quota_pct, 98\)/, 'applyBridgeStatus 要讀狀態的 compact_handoff_quota_pct，缺欄位才用 98')
})

test('壓縮次數欄：位置在「狀態」之後、「運行位置」之前', () => {
  assert.deepEqual(COLUMNS, ['名字', '引擎', '程序編號', '記憶體', '開了多久', '狀態', '壓縮次數', '運行位置', '操作'])
})

test('壓縮次數欄：0 次、N 次、交接中、請交接；沒資料與非 Claude 是「—」', () => {
  assert.deepEqual(compactCell(row({ compact: { count: 0, state: 'count' } })), { text: '0 次', tag: '', state: '' })
  assert.deepEqual(compactCell(row({ compact: { count: 2, state: 'count' } })), { text: '2 次', tag: '', state: '' })
  assert.deepEqual(compactCell(row({ compact: { count: 3, state: 'handing' } })), { text: '3 次', tag: '交接中', state: 'handing' })
  assert.deepEqual(compactCell(row({ compact: { count: 4, state: 'remind' } })), { text: '4 次', tag: '請交接', state: 'remind' })
  assert.equal(compactCell(row({ compact: null })).text, DASH, '還沒數過')
  assert.equal(compactCell(row({ compact: { count: -1, state: 'count' } })).text, DASH)
  assert.equal(compactCell(row({ kind: 'pi', engine: 'pi', compact: { count: 3, state: 'count' } })).text, DASH, '只做 Claude 視窗')
  assert.equal(compactCell(row({ kind: 'asn', compact: { count: 3, state: 'count' } })).text, DASH)
})

test('原因小字拿掉了（11-20 擁有者改設計）：欄位只有次數與標籤，原因只寫在通知信', () => {
  const v = viewRow(row({ compact: { count: 3, state: 'remind' } }), NOW, ctx())
  assert.deepEqual(Object.keys(v).filter(k => k.startsWith('cmp')).sort(), ['cmpState', 'cmpTag', 'cmpText'])
  const banned = /cmp-note|額度不夠，只提醒|讀不到額度，只提醒|額度夠，正在/
  for (const f of [read('ui/lib/settings/settings-panel.mjs'), read('ui/lib/tasks/task-manager.mjs'), styleCss(), readRepo('docs/design/1852-compact-handoff/tasks.html'), readRepo('docs/design/1852-compact-handoff/draft.css')]) assert.ok(!banned.test(f))
})

test('「交接」鈕只在「請交接」的列；交接中的列不能停止（沒有停止鈕、停止請求為空）', () => {
  const remind = viewRow(row({ compact: { count: 3, state: 'remind' } }), NOW, ctx())
  assert.equal(remind.canHandover, true)
  assert.equal(remind.canStop, true, '請交接的列照樣可以停止')
  const plain = viewRow(row({ compact: { count: 2, state: 'count' } }), NOW, ctx())
  assert.equal(plain.canHandover, false)
  const going = row({ compact: { count: 3, state: 'handing' } })
  const v = viewRow(going, NOW, ctx())
  assert.equal(v.canHandover, false)
  assert.equal(v.handing, true)
  assert.equal(v.canStop, false)
  assert.equal(v.why, TEXT.handingWhy)
  assert.equal(v.why, '交接完成前不能停止')
  assert.equal(v.viewOnly, false, '不是「只能看」，是暫時不能停止')
  assert.equal(stopPlan(going, ctx()).ok, false)
  assert.equal(stopRequest(going, ctx()), null)
  assert.equal(stopPlan(row({ compact: { count: 0, state: 'count' } }), ctx()).ok, true, '交接結束後新視窗照舊可以停止')
})

test('交接中的列只顯示原因；整個工作管理員的範本裡沒有「只能看」（#2242）', () => {
  const going = viewRow(row({ compact: { count: 3, state: 'handing' } }), NOW, ctx())
  assert.equal(going.handing, true)
  assert.equal(going.why, '交接完成前不能停止')
  const own = viewRow(row({ by_asn: false }), NOW, ctx())
  assert.equal(own.viewOnly, true)
  assert.ok(!own.why.includes('只能看'), '原因用白話寫、不再寫「只能看」')
  const view = read('ui/lib/tasks/task-tree-view.mjs')   // #1860 F：節點畫面搬到共用的樹元件
  assert.ok(!view.includes('只能看') && !view.includes('tm-viewonly') && !view.includes('showViewOnly'), '範本裡不再有「只能看」')
})

test('控制器：交接中的列按停止不會開確認框；按「交接」只送夥伴代號', async () => {
  const sent = []
  const snap = { rows: [row({ compact: { count: 3, state: 'handing' } }), row({ pid: 101, name: '西川', session_id: 'sid-2', partner_id: 'p_00000000000000000002', compact: { count: 3, state: 'remind' } })], known: [] }
  const tm = createTaskManager({
    api: { taskManagerList: async () => snap, compactHandoffRequest: async n => { sent.push(n) } },
    getFriends: () => [friend(), friend({ agent: '西川', partnerId: 'p_00000000000000000002' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW,
    setTimer: () => 0, clearTimer: () => {}, log: () => {},
  })
  tm.open(); await tm.refresh()
  const rows = tm.view().rows
  tm.ask(rows[0].key)
  assert.equal(tm.state.confirm, null, '交接中不能停止')
  // 交接鈕送的是那一列的夥伴代號；同名的兩個視窗各有各的代號，不會送錯
  assert.equal(tm.view().rows[1].partnerId, 'p_00000000000000000002')
  await tm.handover('p_00000000000000000002')
  assert.deepEqual(sent, ['p_00000000000000000002'])
  assert.equal(tm.state.note, TEXT.handoverAsked)
  tm.close()
})

test('#2990 控制器：按「交接」先說已請這台電腦交接；電腦端回那位在忙，換成這次沒有交接', async () => {
  let answer
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows: [], known: [] }), compactHandoffRequest: () => new Promise(r => { answer = r }) },
    getFriends: () => [], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW,
    setTimer: () => 0, clearTimer: () => {}, log: () => {},
  })
  const going = tm.handover('p_00000000000000000002')
  assert.equal(tm.view().note, '已請這台電腦交接，幾秒後清單會更新。')
  answer(true)
  await going
  assert.equal(tm.view().note, '這位正在處理另一個操作，這次沒有交接')
})

test('設定頁：開關與次數放在「進階設定 → Claude」（#2923），視窗與系統匣不留一份，文字照設計稿', () => {
  const panel = read('ui/lib/settings/settings-panel.mjs')
  const from = panel.indexOf('<template #claude>'), claude = panel.slice(from, panel.indexOf('</asn-advanced-settings>'))
  const at = ['aria-label="壓縮自動交接"', 'aria-label="壓縮幾次"', 'aria-label="夥伴卡住時跳提示"'].map(s => claude.indexOf(s))
  assert.ok(from > 0 && at[0] > 0 && at[1] > at[0] && at[2] > at[1], '開關、次數、卡住提示照順序在 Claude 頁')
  assert.equal(panel.split('aria-label="壓縮自動交接"').length, 2, '整頁只有一個')
  for (const op of ['bridge-compact', 'bridge-compact-n', 'bridge-compact-quota', 'tm-handover']) assert.ok(SETTING_OPS.includes(op), op)
})

test('接線：list.js、tauri 指令、Rust 設定與預設（缺欄位＝開、次數 3）', () => {
  const list = jsSource('ui/pages/list/list.js'), lib = srcModule('lib.rs'), mod = srcModule('bridge/mod.rs')
  assert.match(list, /case 'bridge-compact': await setBridgeCompact\(value === true, bridge\.compactN, bridge\.compactQuotaPct\)/)
  assert.match(list, /case 'bridge-compact-n': await setBridgeCompact\(bridge\.compactHandoff, value, bridge\.compactQuotaPct\)/)
  assert.match(list, /case 'bridge-compact-quota': await setBridgeCompact\(bridge\.compactHandoff, bridge\.compactN, value\)/, '#3915 總額度門檻跟開關、次數同一個存檔出口')
  assert.match(list, /case 'tm-handover': await taskMgr\.handover\(/)
  assert.match(list, /compactHandoff: s\.compact_handoff !== false/, '預設開：舊後端沒有這個欄位也顯示開著')
  assert.match(list, /bridgeApi\.setCompactHandoff\(on, clampCompactN\(n, bridge\.compactN\), clampCompactQuota\(quotaPct, bridge\.compactQuotaPct\)\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /setCompactHandoff: \(on, n, quotaPct\) => invoke\('bridge_set_compact_handoff', \{ on, n, quotaPct \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /compactHandoffRequest: partnerId => invoke\('compact_handoff_request', \{ partnerId \}\)/)
  const desktop = lib.slice(lib.indexOf('.invoke_handler('), lib.lastIndexOf('.invoke_handler('))
  assert.match(desktop, /[\s,]bridge_set_compact_handoff[\s,]/)
  assert.match(desktop, /[\s,]compact_handoff_request[\s,]/)
  assert.match(mod, /compact_handoff_off: d\.compact_handoff_off/, '記「關」：缺欄位＝開（逐欄容錯在 settings/docs.rs 的 BridgeDoc）')
  assert.match(read('src-tauri/src/settings/docs.rs'), /deserialize_with = "lenient"\)\]\s*pub compact_handoff_off: bool/, '逐欄容錯（型別不對＝預設，缺欄位＝開）：lenient 要在這個欄位上')
  assert.match(mod, /compact_handoff_n: compact::clamp_n\(/)
  assert.match(mod, /compact_handoff_quota_pct: compact::clamp_quota_used\(/, '#3915 門檻讀進來夾在 50～99')
  assert.match(read('src-tauri/src/launch/taskmgr.rs'), /r\["compact"\] = crate::bridge::compact::row_json/)
})

test('通知：compact 主題歸在「交接」一類（#3044）', () => {
  assert.equal(noticeCategory('notice:compact'), 'handoff')
})

test('三種外觀都有樣式：標籤、窄版欄位、次數輸入', () => {
  const css = styleCss()
  assert.match(css, /\.tm-tag\.cmp-warn\{/)
  assert.match(css, /\.tm-tag\.cmp-go\{/)
  assert.match(css, /\.chk-num\{/)
  assert.match(css, /\.tm-meta\{display:flex;flex-wrap:wrap;/, '#1860 F 樹狀：引擎、編號、記憶體等小字排成會換行的一列，窄版不用再收欄位')
  assert.doesNotMatch(css, /\.tm-table/, '工作管理員不再是表格')
})
