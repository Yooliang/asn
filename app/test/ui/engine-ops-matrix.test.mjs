// 各引擎目前能不能「關閉」「切換模型」（管理夥伴視窗的選單，ui/lib/partner/partner-ops.mjs 的 menuItems）。
// 這份是「現況盤點」：用測試把表釘住，哪天有人改了行為（不管好壞）就會看到。表與證據見對應的 issue。
// 電腦端對應：bridge/partner_ops.rs 的 execute——照指令帶的夥伴代號問夥伴目錄是哪個引擎再分流。ACP 工作者做 acp_admin 管的那幾件事，其餘回「這類夥伴不支援」；
// Claude 走 find_target（只找 ~/.claude/sessions 裡的互動視窗）；pi 走擴充的控制檔管道；Codex 等其他引擎回「這類夥伴不支援」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MENU_KEYS, MODEL_RE, REASON, buildOpRequest, infoRows, menuItems, opFormError, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const MACH = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines: MACH, loaded: true, signedIn: true, asn: {} }
const P = (agent, engine, extra = {}) => ({ id: `H/${agent}`, partnerId: 'p_00000000000000000002', node: 'H', agent, nick: agent, status: 'online', engine, kind: engine, device: '家用機', ...extra })
const ok = (f, key) => menuItems(f, ctx).find(i => i.key === key)

// 引擎 → { close, model, restart, handover }（現況）
const MATRIX = [
  ['claude 視窗', P('小甲', 'claude'), { close: true, model: true, restart: false, handover: true }],
  ['codex 視窗', P('小乙', 'codex'), { close: false, model: false, restart: false, handover: false }],
  ['gemini 背景工作者（ACP）', P('Gemini', 'gemini', { kind: undefined }), { close: true, model: true, restart: true, handover: true }],
  ['agy 背景工作者（ACP）', P('Agy', 'agy', { kind: undefined }), { close: true, model: true, restart: true, handover: true }],
  ['pi 視窗（開放切換模型與關閉）', P('小丙', 'pi'), { close: true, model: true, restart: false, handover: false }],
  ['grok 雲端代理（engine=grok, kind=grok）', P('ASN-開發', 'grok'), { close: false, model: false, restart: false, handover: false }],
]
for (const [label, friend, want] of MATRIX) {
  test(`現況：${label} 的 關閉／切換模型／重開／換班接手 ＝ ${JSON.stringify(want)}`, () => {
    const got = Object.fromEntries(['close', 'model', 'restart', 'handover'].map(k => [k, ok(friend, k).ok]))
    assert.deepEqual(got, want)
    assert.deepEqual(menuItems(friend, ctx).map(i => i.key), MENU_KEYS, '項目固定不變')
  })
}

test('#1918 pi 視窗的詳情：型號、資料夾、開了多久、用量都列出來，不列 Claude 外掛；電腦不在線時按不了', () => {
  const pi = { ...P('小丙', 'pi'), deviceMod: { installed: true, version: '1.0.0' }, modLoaded: true }
  const rows = Object.fromEntries(infoRows({ pid: 4001, engine: 'pi', opened_by: 'asn', shell_chain: ['asn.exe', 'pi.exe'], model: 'anthropic/claude-sonnet-5', cwd: 'D:/g/x', status: 'idle', started_at: 1798675200000, context: { used: 50000, limit: 200000, percent: 25 } }, pi).map(r => [r.label, r.value]))
  assert.deepEqual([rows.PID, rows['模型'], rows['引擎'], rows['工作資料夾'], rows['開啟方式'], rows['外殼']], ['4001', 'anthropic/claude-sonnet-5', 'Pi', 'D:/g/x', 'ASN 開的', 'asn → pi'])
  assert.ok(rows['開啟時間'] && /25%/.test(rows['上下文用量']), JSON.stringify(rows))
  assert.ok(!('ASN 外掛' in rows) && !('Claude 外掛' in rows))
  assert.equal(ok(P('小丙', 'pi', { status: 'offline' }), 'info').ok, false)
})

test('現況：不能用的項目都有寫明原因（Codex＝尚未實機驗證；pi 開放詳情、改名、切換模型與關閉，其餘各有說明；雲端＝沒有視窗）', () => {
  assert.equal(ok(P('小乙', 'codex'), 'close').reason, REASON.otherEngine)
  assert.match(REASON.otherEngine, /尚未實機驗證，暫不開放/)
  const piItems = menuItems(P('小丙', 'pi'), ctx)
  assert.deepEqual(piItems.filter(i => i.ok).map(i => i.key).sort(), ['close', 'info', 'model', 'rename'], 'pi 可以看詳情、改名（0.2 A4）、切換模型與關閉')
  assert.equal(buildOpRequest(P('小丙', 'pi'), 'rename', { newName: ' 小丁 ' }).new_name, '小丁')
  const why = piItems.filter(i => !i.ok).map(i => i.reason)
  assert.ok(why.every(r => /[一-鿿]/.test(r) && r !== REASON.otherEngine), 'pi 其餘項目各有自己的中文原因')
  assert.equal(partnerEngine(P('小丙', 'pi')), 'pi')
  assert.equal(ok(P('ASN-開發', 'grok'), 'close').reason, REASON.cloud)
  assert.equal(ok(P('Gemini', 'gemini', { kind: undefined }), 'close').reason, '')
  assert.equal(ok(P('Gemini', 'gemini', { kind: undefined }), 'model').reason, '', '內建通道的工作者可以切換模型（0.2 B4）')
})

test('現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名）', () => {
  const rs = srcModule('bridge/partner_ops.rs')
  assert.match(rs, /"close" => self\.close\(&target\)/)
  assert.match(rs, /"model" => self\.model\(op, target\)/)
  assert.match(rs, /找不到這位夥伴的視窗/, 'find_target 認不到活著的視窗時的說明（它只認 Claude 的 sessions 檔）')
  assert.match(rs, /_ => failed\(UNSUPPORTED\)/, 'ACP 工作者其餘動作回「這類夥伴不支援」')
  assert.match(rs, /return self\.rename_acp\(op, key, acp\)/, 'ACP 工作者的改名交給工作者管理入口')
  assert.match(rs, /acp\.set_model\(key, op\.model\.trim\(\)\)/, 'ACP 工作者的切換模型交給工作者比對可選清單')
})

test('pi 喚醒（#468）：離線的 pi 可以喚醒（條件同 Claude：登入、電腦在線、開放遠端管理）；在線的說不需要喚醒', () => {
  const off = P('小丙', 'pi', { status: 'offline' })
  assert.equal(ok(off, 'resume').ok, true, ok(off, 'resume').reason)
  assert.equal(ok(P('小丙', 'pi'), 'resume').reason, REASON.alreadyOnline)
  const closed = menuItems(off, { ...ctx, machines: machinesByNode({ machines: [{ node: 'H', launcher: null, online: true }] }) }).find(i => i.key === 'resume')
  assert.equal(closed.ok, false, '那台電腦沒開放遠端管理')
  assert.equal(buildOpRequest(off, 'resume', {}).op, 'resume')
})

// ---- 缺口（尚未做；node:test 的 todo：跑得過會顯示、跑不過不算失敗，補完行為後把 todo 拿掉）----
test('ASN 自己跑的 Grok 背景工作者（名單 engine=grok、沒有 kind）跟 Gemini 一樣有「重開」「換班接手」（#234）', () => {
  const worker = P('Grok', 'grok', { kind: undefined })
  assert.equal(partnerEngine(worker), 'acp')
  assert.equal(ok(worker, 'restart').ok, true)
  assert.equal(ok(worker, 'handover').ok, true)
})

test('缺口：Codex 視窗應該能「關閉」', { todo: '電腦端只會找 Claude 的視窗，Codex 沒有對應的關閉路徑' }, () => {
  assert.equal(ok(P('小乙', 'codex'), 'close').ok, true)
})

test('pi 視窗能「關閉」（0.2 A2）；離線的反灰', () => {
  assert.equal(ok(P('小丙', 'pi'), 'close').ok, true)
  assert.equal(ok(P('小丙', 'pi', { status: 'offline' }), 'close').ok, false)
})

test('pi 視窗的切換模型：離線反灰、送出內容把「提供者/模型」寫成後台收得下的格式、輸入檢查', () => {
  const pi = P('小丙', 'pi')
  assert.equal(ok(P('小丙', 'pi', { status: 'offline' }), 'model').ok, false)
  assert.equal(opFormError(pi, 'model', { model: 'anthropic/claude-sonnet-5' }, ok(pi, 'model')), '')
  assert.equal(opFormError(pi, 'model', { model: 'claude-sonnet-5' }, ok(pi, 'model')), '')
  for (const bad of ['', 'a b', 'a//c', '/m', 'p/', 'x;calc', '../x']) assert.notEqual(opFormError(pi, 'model', { model: bad }, ok(pi, 'model')), '', bad)
  assert.deepEqual(buildOpRequest(pi, 'model', { model: ' anthropic/claude-sonnet-5 ' }), { node: 'H', partner_id: pi.partnerId, op: 'model', model: 'anthropic[claude-sonnet-5]' })
  assert.equal(buildOpRequest(pi, 'model', { model: 'gpt-6' }).model, 'gpt-6')
  assert.ok(MODEL_RE.test(buildOpRequest(pi, 'model', { model: 'openai-codex/gpt-6.1' }).model), '後台的格式檢查收得下')
  assert.equal(buildOpRequest(P('小甲', 'claude'), 'model', { model: 'opus' }).model, 'opus', 'Claude 不變')
})

test('電腦端接線：model 動作遇到 pi 視窗走 pi_control（只在 desktop 編譯的 bridge 底下）', () => {
  const rs = srcModule('bridge/partner_ops.rs')
  assert.match(rs, /PI_ENGINE => self\.execute_pi_partner\(&recorded, &partner\),/, 'pi 照夥伴目錄記的引擎分流')
  assert.match(rs, /Some\(window\) => self\.execute_pi\(&Op \{ name: window\.name\.clone\(\), \.\.op\.clone\(\) \}, &window\),/, '交給 pi 那條路的是目錄那一位登記的視窗（連同它的對話編號，切換模型與改名照編號找）')
  assert.match(rs, /pi_control::set_model\(/)
})

// 還原驗證：partner-ops.mjs 的 buildOpRequest 拿掉「沒有代號就送條目名」那一支（一律只送 partner_id）→ 紅
test('沒有夥伴代號時走名字那一支：本機程序條目（真名單資料）與沒代號的離線視窗只送條目名；有代號的只送代號', () => {
  const proc = buildFriends([{ id: 'H', name: '家用機', agents: [{ name: 'codex #301（前景）', online: true, kind: 'process', engine: 'codex' }] }], { selfNode: 'P', selfName: '' })[0]
  assert.ok(proc && !proc.partnerId, '前提：程序條目沒有代號')
  assert.deepEqual(buildOpRequest(proc, 'info'), { node: 'H', op: 'info', name: 'codex #301（前景）' })
  const off = P('小甲', 'claude', { partnerId: undefined, status: 'offline' })
  assert.deepEqual(buildOpRequest(off, 'resume'), { node: 'H', op: 'resume', name: '小甲' })
  const withId = buildOpRequest(P('小甲', 'claude'), 'close')
  assert.deepEqual(withId, { node: 'H', op: 'close', partner_id: 'p_00000000000000000002' })
  assert.ok(!('name' in withId), '有代號就不送名字')
})

test('ACP 背景工作者能「關閉」（停止本次執行）與「切換模型」（0.2 B4），Gemini／agy／本機 Grok 都是；模型代號先在畫面上檢查格式', () => {
  for (const [a, e] of [['Gemini', 'gemini'], ['Agy', 'agy'], ['Grok', 'grok']]) {
    const w = P(a, e, { kind: undefined })
    assert.equal(ok(w, 'close').ok, true, e)
    assert.equal(ok(w, 'close').label, '關閉視窗', '跟一般視窗同一個名字（#5890）')
    assert.equal(ok(w, 'model').ok, true, e)
    assert.equal(opFormError(w, 'model', { model: 'grok-4.6' }, ok(w, 'model')), '')
    for (const bad of ['', '-x', 'a/b', 'a[b]', 'a b']) assert.notEqual(opFormError(w, 'model', { model: bad }, ok(w, 'model')), '', bad)
    assert.equal(buildOpRequest(w, 'model', { model: ' grok-4.6 ' }).model, 'grok-4.6')
  }
})
