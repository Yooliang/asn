// 手機版「管理夥伴視窗」的純邏輯：選單（誰有、誰反灰、為什麼）、請求內容、錯誤與進度的中文、詳情列。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ACP_OPS, HANDOVER_GIVE_UP_MS, MENU_KEYS, ONLINE_OPS, OPS, OP_GIVE_UP_MS, QUEUE_GIVE_UP_MS, REASON, STALE_TEXT, buildOpRequest, infoRows, isAiPartner, isManageable, menuItems, opErrorText, opFormError, opProgressView, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'
import { PI_EFFORTS } from '../../ui/lib/launch/model-choices.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { PID, fid } from '../fake-relay.mjs'

const LAUNCHER = { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\Github\\asn'] }
const MACH = machinesByNode({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }, { node: 'C', launcher: null, online: true }, { node: 'W', launcher: LAUNCHER, online: false }] })
const ctx = { machines: MACH, loaded: true, signedIn: true, asn: { H: [{ window_name: 'H-ASN' }] } }
// 好友帶夥伴代號（#2479）：對話鍵是「節點/代號」，操作請求認人只送代號
const W = (node, agent, extra = {}) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', kind: 'claude', device: `設備${node}`, ...extra })

// ---- 接手使用者自己在終端機開的 grok（前景程序條目）----
// 程式掃描出來的條目本來就沒有夥伴代號，鍵是「節點/proc:程序編號」
const GROK = (extra = {}) => ({ id: 'H/proc:65324', node: 'H', agent: 'grok #65324（前景）', nick: 'grok #65324（前景）', status: 'busy', engine: 'grok', entryKind: 'process', receivable: false, device: '設備H', ...extra })

test('接手：前景 grok 程序條目的「換班接手」位置變成可用的「接手」，其餘項目仍反灰（只能顯示）', async () => {
  const { isGrokAdoptable, ADOPT_LABEL } = await import('../../ui/lib/partner/partner-ops.mjs')
  assert.equal(ADOPT_LABEL, '接手')
  assert.equal(isGrokAdoptable(GROK()), true)
  const items = menuItems(GROK(), ctx)
  assert.deepEqual(items.map(i => i.key), MENU_KEYS, '項目固定不變')
  const h = items.find(i => i.key === 'handover')
  assert.deepEqual([h.label, h.ok, h.reason], ['接手', true, ''])
  assert.ok(items.filter(i => i.key !== 'handover').every(i => !i.ok && i.reason === '只能顯示，不能管理'), '其餘仍是僅顯示的說明')
})

test('#6526 Linux 的 grok 程序條目名字不帶前景背景，照樣有「接手」；帶（背景）的仍然沒有', async () => {
  const { isGrokAdoptable, dialogEngine, ADOPT_LABEL } = await import('../../ui/lib/partner/partner-ops.mjs')
  const linux = GROK({ agent: 'grok #65324', nick: 'grok #65324' })
  assert.equal(isGrokAdoptable(linux), true)
  assert.equal(dialogEngine(linux), 'adopt')
  assert.deepEqual(menuItems(linux, ctx).filter(i => i.key === 'handover').map(i => [i.label, i.ok]), [[ADOPT_LABEL, true]])
  assert.equal(isGrokAdoptable(GROK({ agent: 'grok · xAI #65324', nick: 'grok · xAI #65324' })), true, '帶供應商標籤的 Linux 條目也一樣')
  assert.equal(isGrokAdoptable(GROK({ agent: 'grok #65324（背景）', nick: 'grok #65324（背景）' })), false)
  assert.equal(isGrokAdoptable(GROK({ agent: 'grok', nick: 'grok' })), false, '沒有程序編號的不是掃描條目')
  assert.equal(isGrokAdoptable(GROK({ agent: 'grok #0', nick: 'grok #0' })), false, '編號 0 不是真的程序')
})

test('接手：背景 grok、其他引擎的程序條目、沒登入、電腦沒開放遠端管理時都不能用，並說明原因', async () => {
  const { isGrokAdoptable } = await import('../../ui/lib/partner/partner-ops.mjs')
  const h = (f, c = ctx) => menuItems(f, c).find(i => i.key === 'handover')
  assert.equal(isGrokAdoptable(GROK({ agent: 'grok #9（背景）', nick: 'grok #9（背景）' })), false)
  assert.deepEqual([h(GROK({ agent: 'grok #9（背景）', nick: 'grok #9（背景）' })).label, h(GROK({ agent: 'grok #9（背景）', nick: 'grok #9（背景）' })).ok, h(GROK({ agent: 'grok #9（背景）', nick: 'grok #9（背景）' })).reason], ['接手', false, '背景執行的 grok 不能接手；接手只用在終端機裡開著的 grok'], '#6526 背景 grok 的接手變灰並寫明原因')
  assert.deepEqual([h(GROK({ engine: 'pi', agent: 'pi #5（背景）', nick: 'pi #5（背景）' })).label, h(GROK({ engine: 'pi', agent: 'pi #5（背景）', nick: 'pi #5（背景）' })).reason], ['接手', '背景執行的 pi 不能接手；接手只用在終端機裡開著的 pi'])
  assert.deepEqual([h(GROK({ engine: 'gemini', agent: 'gemini #5（背景）', nick: 'gemini #5（背景）' })).label, h(GROK({ engine: 'gemini', agent: 'gemini #5（背景）', nick: 'gemini #5（背景）' })).reason], ['接進收發室', '背景執行的 gemini 不能接進收發室；接進收發室只用在終端機裡開著的 gemini'])
  assert.equal(isGrokAdoptable(GROK({ engine: 'pi', agent: 'pi #5（前景）' })), false)
  assert.equal(h(GROK({ engine: 'pi', agent: 'pi #5（前景）' })).label, '接手', 'pi 的前景程序條目也能接手（0.2 A5，見 pi-adopt-ui.test.mjs）')
  assert.equal(h(GROK({ engine: 'codex', agent: 'codex #5（前景）' })).label, '換班接手', '其他引擎維持原本的名稱')
  assert.equal(isGrokAdoptable(GROK({ entryKind: '', agent: 'grok' })), false, '不是程序條目（例如 ASN 的 Grok 工作者）不算接手')
  assert.equal(h(GROK({ entryKind: '', agent: 'grok' })).label, '換班接手', 'ASN 的 Grok 工作者是內建通道的工作者：會先寫交接再換（#1917）')
  assert.equal(h(GROK(), { ...ctx, signedIn: false }).reason, REASON.needLogin)
  assert.equal(h(GROK({ node: 'C', id: 'C/proc:65324' })).reason, REASON.closed)
  assert.equal(h(GROK({ node: 'W', id: 'W/proc:65324' })).reason, REASON.offline)
})

test('接手：送出前一定要勾「我已了解」（二次確認），沒勾回中文原因；請求內容仍是 handover', async () => {
  const { ADOPT_ACK } = await import('../../ui/lib/partner/partner-ops.mjs')
  const f = GROK()
  const item = menuItems(f, ctx).find(i => i.key === 'handover')
  assert.match(ADOPT_ACK, /會先關掉終端機那個 grok/)
  assert.match(ADOPT_ACK, /看不出它忙不忙的時候，正在做的事會被中斷/)
  assert.match(opFormError(f, 'handover', { note: '' }, item), /勾選/)
  assert.equal(opFormError(f, 'handover', { ack: true }, item), '')
  assert.equal(opFormError(W('H', '小文'), 'handover', {}, menuItems(W('H', '小文'), ctx).find(i => i.key === 'handover')), '', '一般夥伴不受影響')
  assert.deepEqual(buildOpRequest(f, 'handover', { ack: true }), { node: 'H', name: 'grok #65324（前景）', op: 'handover' }, '程式掃描出來的條目沒有夥伴代號，才改送條目名（電腦端照名字裡的程序編號做）')
  assert.ok(!('partner_id' in buildOpRequest(f, 'handover', { ack: true })))
})

test('#6519 接手 Grok 完成：說在哪個 ASN 終端接回、原本的已關閉；沒開起來時手動接回的指令一字不差', () => {
  const done = opProgressView({ status: 'ok', result: { kind: 'grok_term', name: 'grok-接手-專案', old_pid: 65324, kept_terminal: true } }, { op: 'handover' })
  assert.equal(done.text, '已接手：原本的 grok 已關閉，同一段對話接在 ASN 終端「grok-接手-專案」裡')
  assert.equal(done.done, true)
  const said = more => opProgressView({ status: 'ok', result: { kind: 'grok_term', name: 'g', ...more } }, { op: 'handover' }).text
  assert.equal(said({ dropped_args: ['--rules', '--add-dir'], args_read: true }), '已接手：原本的 grok 已關閉，同一段對話接在 ASN 終端「g」裡；有 2 個啟動參數沒帶過來')
  assert.match(said({ dropped_args: [], args_read: false }), /；讀不到原本的啟動參數，用預設開$/)
  assert.doesNotMatch(said({ dropped_args: [], args_read: true }), /參數/)
  const cmd = "cd '/home/a/專案' && 'grok' '--resume' '01a16c6d-6842-71c0-a78d-911586798d88'"
  const failed = opProgressView({ status: 'failed', detail: `原本的 grok 已關閉，新的沒開起來（終端服務沒有回應）。對話還在，可以手動接回：${cmd}` }, { op: 'handover' })
  assert.ok(failed.text.includes(cmd), failed.text)
})

test('對方是舊版：接手完成一行字說專屬工作者載入了同一段對話；成功後不再重複關掉原本那個 grok（接手前確認視窗已有）；不出現交接檔與「新視窗」', () => {
  const v = opProgressView({ status: 'ok', result: { kind: 'adopt', name: 'grok-接手-專案', already: false } }, { op: 'handover' })
  assert.equal(v.phase, 'done')
  assert.equal(v.text, '已接手，專屬背景夥伴「grok-接手-專案」載入了同一段對話')
  assert.doesNotMatch(v.text, /關掉終端機|新視窗|交接檔/)
  assert.equal(v.extra, undefined)
  assert.equal(v.steps, undefined)
  assert.equal(v.log, undefined, '接手 grok 沒有要寫進 log 的補充')
  assert.equal(opProgressView({ status: 'ok', result: { kind: 'adopt', name: 'x', already: true } }, { op: 'handover' }).text, '已經接手過了（專屬背景夥伴「x」）')
  assert.match(opProgressView({ status: 'failed', detail: '找不到這個 grok 正在用的對話，所以不接手' }, { op: 'handover' }).text, /沒有成功：找不到這個 grok/)
})

test('選單固定九項（停下這一輪、喚醒、重開、切換模型、詳情、改名、換班接手、開新對話、關閉視窗）；在線的 Claude 視窗五項能用，停下這一輪、喚醒、重開、開新對話反灰並說明；「移除」不在選單（#5890）', () => {
  const items = menuItems(W('H', '小文'), ctx)
  assert.deepEqual(items.map(i => i.key), MENU_KEYS)
  assert.deepEqual([...MENU_KEYS].sort(), OPS.filter(op => op !== 'remove').sort(), '送給電腦的動作還認得移除，選單不列')
  assert.deepEqual(items.map(i => i.label), ['停下這一輪', '喚醒', '重開', '切換模型', '詳情', '改名', '換班接手', '開新對話', '關閉視窗'])
  assert.deepEqual(items.map(i => i.ok), [false, false, false, true, true, true, true, false, true])
  assert.equal(items[0].reason, REASON.notWorking)
  assert.equal(items[1].reason, REASON.alreadyOnline)
  assert.equal(items[2].reason, REASON.restartOnlyAcp)
  assert.equal(items[7].reason, REASON.newChatWho)
  assert.ok(items.filter(i => i.ok).every(i => i.reason === ''))
  assert.deepEqual(items.filter(i => i.ok).map(i => i.key).sort(), [...ONLINE_OPS].sort(), '可用的項目和原本完全相同')
})

test('人、手機、群組、ASN／收發室視窗：空陣列（不是 AI 夥伴，沒有夥伴選單）', () => {
  for (const f of [W('H', '擁有者', { kind: 'owner' }), W('P', '手機', { kind: 'phone' }), W('H', '群', { room: true }), W('H', '某人', { person: true }),
    W('H', 'H-ASN', { engine: 'asn' }), W('H', '另一個', { engine: 'asn' }), W('H', '家用收發室'), W('Q', '雲端', {}), { node: '', agent: '' }, null]) {
    const nonWin = f?.node === 'Q' ? { ...ctx, nonWindowNodes: ['Q'] } : ctx
    assert.deepEqual(menuItems(f, nonWin), [], JSON.stringify(f))
    assert.equal(isManageable(f, nonWin), false)
  }
  // 認 ASN 自己的視窗只看名單回報的 engine＝asn；不再拿名字去對在線 ASN 視窗清單（#2479：名字不當身分）
  const byName = W('H', 'H-ASN')
  assert.equal(isAiPartner(byName, ctx), true, '只有名字跟 ASN 視窗清單的名字一樣、名單沒回報 asn 引擎：照一般夥伴算')
  assert.equal(isAiPartner(W('H', 'H-ASN', { engine: 'asn' }), { machines: MACH }), false, '名單回報 asn 引擎就不是夥伴，不需要靠 ASN 視窗清單')
})

test('不能用就反灰並給中文原因：沒登入、離線、沒開放（詳情除外）、還沒查到設定、舊後台', () => {
  const rs = items => Object.fromEntries(items.map(i => [i.key, i.reason]))
  const five = items => items.filter(i => ONLINE_OPS.includes(i.key))   // 喚醒與重開對在線的 Claude 視窗另有固定說明
  assert.ok(five(menuItems(W('H', 'a'), { ...ctx, signedIn: false })).every(i => !i.ok && i.reason === REASON.needLogin), '沒登入全反灰（含詳情）')
  assert.ok(five(menuItems(W('W', 'a'), ctx)).every(i => !i.ok && i.reason === REASON.offline), '電腦離線')
  const closed = menuItems(W('C', 'a'), ctx)
  assert.deepEqual(five(closed).filter(i => i.ok).map(i => i.key), ['info'], '沒開放：只有詳情能用')
  assert.equal(rs(closed).rename, REASON.closed)
  const notLoaded = menuItems(W('H', 'a'), { ...ctx, loaded: false })
  assert.deepEqual(five(notLoaded).filter(i => i.ok).map(i => i.key), ['info'])
  assert.equal(rs(notLoaded).close, REASON.unknown)
  assert.ok(five(menuItems(W('H', 'a'), { ...ctx, supported: false })).every(i => !i.ok && i.reason === REASON.unsupported))
  for (const r of Object.values(REASON)) assert.ok(!/[A-Za-z]{4,}/.test(r), `純中文：${r}`)
  for (const i of menuItems(W('H', 'a'), ctx)) assert.ok(!/[A-Za-z]{4,}/.test(i.label) && !/[A-Za-z]{4,}/.test(i.reason), `純中文：${i.label} ${i.reason}`)
})

test('離線的 Claude 視窗只有「喚醒」能用（要登入、電腦在線且開放）；其餘固定顯示但反灰，說明這個視窗已離線', () => {
  const off = (node, extra = {}) => W(node, '小離', { status: 'offline', ...extra })
  const all = menuItems(off('H'), ctx)
  assert.deepEqual(all.map(i => i.key), MENU_KEYS, '離線也是同一套項目')
  assert.deepEqual(all.filter(i => i.ok).map(i => [i.key, i.label, i.reason]), [['resume', '喚醒', '']])
  for (const i of all.filter(x => !['resume', 'restart', 'new_chat'].includes(x.key))) assert.match(i.reason, /已離線.*喚醒/, i.key)
  assert.equal(all.find(i => i.key === 'restart').reason, REASON.restartOnlyAcp, '重開對 Claude 視窗永遠不適用，說明這個比「已離線」準確')
  const one = (f, c = ctx) => menuItems(f, c).filter(i => i.key === 'resume').map(i => [i.key, i.ok, i.reason])
  assert.deepEqual(one(off('H'), { ...ctx, signedIn: false }), [['resume', false, REASON.needLogin]])
  assert.deepEqual(one(off('W')), [['resume', false, REASON.deviceOffline]], '電腦離線')
  assert.deepEqual(one(off('Z')), [['resume', false, REASON.deviceOffline]], '查不到電腦')
  assert.deepEqual(one(off('C')), [['resume', false, REASON.closed]], '沒開放')
  assert.deepEqual(one(off('H'), { ...ctx, loaded: false }), [['resume', false, REASON.unknown]])
  assert.deepEqual(one(off('H'), { ...ctx, supported: false }), [['resume', false, REASON.unsupported]])
  assert.ok(menuItems(off('H', { engine: 'codex' }), ctx).every(i => !i.ok && i.reason === REASON.otherEngine), '只有 Claude 的夥伴能喚醒，其他引擎整組反灰並說明')
  assert.equal(menuItems(off('H', { engine: null }), ctx).find(i => i.key === 'resume').ok, true, '名單沒寫引擎（離線記得的）就當 Claude')
  for (const f of [off('H', { kind: 'phone' }), off('H', { person: true }), off('H', { room: true }), off('H', { agent: '家用收發室' }), off('H', { engine: 'asn' })]) assert.deepEqual(menuItems(f, ctx), [], JSON.stringify(f))
  assert.deepEqual(buildOpRequest(off('H'), 'resume', { newName: 'x', note: 'y' }), { node: 'H', partner_id: PID('H', '小離'), op: 'resume' }, '喚醒只送節點、夥伴代號、動作（session 由後台查）')
  assert.equal(opFormError(off('H'), 'resume', {}), '')
  assert.equal(opFormError(off('H'), 'resume', {}, menuItems(off('C'), ctx).find(i => i.key === 'resume')), REASON.closed)
})

test('送出前檢查與請求內容：只放該動作的欄位；節點與夥伴代號取自名單，認人不送名字', () => {
  const f = W('H', '小文'), pid = PID('H', '小文')
  assert.deepEqual(buildOpRequest(f, 'close', { newName: 'x', model: 'y', note: 'z' }), { node: 'H', partner_id: pid, op: 'close' })
  assert.deepEqual(buildOpRequest(f, 'info'), { node: 'H', partner_id: pid, op: 'info' })
  assert.deepEqual(buildOpRequest(f, 'rename', { newName: ' 小文二號 ' }), { node: 'H', partner_id: pid, op: 'rename', new_name: '小文二號' })
  assert.deepEqual(buildOpRequest(f, 'model', { model: ' opus[1m] ' }), { node: 'H', partner_id: pid, op: 'model', model: 'opus[1m]' })
  assert.deepEqual(buildOpRequest(f, 'handover', { note: ' 接著做 ' }), { node: 'H', partner_id: pid, op: 'handover', note: '接著做' })
  assert.deepEqual(buildOpRequest(f, 'handover', { note: '  ' }), { node: 'H', partner_id: pid, op: 'handover' })
  assert.ok(!('name' in buildOpRequest(f, 'info')), '有代號的夥伴不送名字')
  assert.equal(opFormError(f, 'rename', { newName: '小文二號' }), '')
  assert.equal(opFormError(f, 'rename', { newName: '長'.repeat(60) }), '', '剛好 60 字通過')
  for (const bad of ['', '-rf', 'a b', 'a;b', 'x'.repeat(61), '長'.repeat(61)]) assert.match(opFormError(f, 'rename', { newName: bad }), /名字/, bad)
  assert.match(opFormError(f, 'rename', { newName: '小文' }), /一樣/)
  assert.match(opFormError(f, 'handover', { note: 'x'.repeat(1001) }), /1000/)
  assert.equal(opFormError(f, 'handover', { note: 'x'.repeat(1000) }), '')
  assert.match(opFormError(f, 'kill'), /不認得/)
  const blocked = menuItems(W('C', 'a'), ctx).find(i => i.key === 'close')
  assert.equal(opFormError(W('C', 'a'), 'close', {}, blocked), REASON.closed, '反灰的項目不送出')
})

test('換班接手的進度：請前任寫交接 → 關閉前任視窗 → 開新視窗 → 完成；一行字（第幾步／共三步），交接檔位置與提醒只進 log', () => {
  const t0 = 1_000_000
  const at = (detail, now = t0 + 1000) => opProgressView({ status: 'taken', detail }, { op: 'handover', sentAt: t0, now })
  assert.equal(at('stage:handoff').text, '請前任寫交接中…（第 1／3 步）')
  assert.equal(at('stage:closing').text, '關閉前任視窗中…（第 2／3 步）')
  assert.equal(at('stage:opening').text, '開新視窗中…（第 3／3 步）')
  for (const s of ['handoff', 'closing', 'opening']) assert.deepEqual(Object.keys(at('stage:' + s)).sort(), ['done', 'phase', 'text'], '只有一行字，沒有 steps／extra／action／retry')
  assert.equal(at('').text, '正在處理…', '還沒回報階段')
  assert.equal(at('stage:evil <b>').text, '正在處理…', '看不懂的階段不外露')
  const p = 'C:/Users/x/.asn/handoff/交接/p_1/20261022-101500.md'
  const done = opProgressView({ status: 'ok', result: { handoff_path: p, handoff_done: true } }, { op: 'handover' })
  assert.deepEqual([done.phase, done.text, done.log, done.extra, done.steps], ['done', '已換班，新視窗接手了', ['交接檔：' + p], undefined, undefined])
  const partial = opProgressView({ status: 'ok', result: { handoff_path: 'D:/h/a.md', handoff_done: false } }, { op: 'handover' })
  assert.match(partial.log.join(' '), /前任沒有寫完交接/)
  assert.doesNotMatch(partial.text, /前任沒有寫完|D:/, '畫面那行字不放提醒與路徑')
  assert.equal(opProgressView({ status: 'ok' }, { op: 'handover' }).log, undefined, '沒有結果也不壞')
  assert.deepEqual(opProgressView({ status: 'ok' }, { op: 'resume' }), { phase: 'done', done: true, text: '已喚醒，視窗開好了。' })
  // 處理中的上限：換班接手要等前任寫交接，放寬到 15 分鐘；其他動作仍是 3 分鐘
  assert.equal(at('stage:handoff', t0 + OP_GIVE_UP_MS + 1).done, false)
  assert.equal(at('stage:handoff', t0 + HANDOVER_GIVE_UP_MS + 1).done, true)
  assert.equal(opProgressView({ status: 'taken' }, { op: 'close', sentAt: t0, now: t0 + OP_GIVE_UP_MS + 1 }).done, true)
  // 改名、切換模型遇到忙碌視窗會排隊等（電腦端最多 10 分鐘）：回報 stage:queued 顯示排隊中，上限放寬到 15 分鐘
  for (const op of ['rename', 'model']) {
    const q = opProgressView({ status: 'taken', detail: 'stage:queued' }, { op, sentAt: t0, now: t0 + OP_GIVE_UP_MS + 1 })
    assert.deepEqual([q.phase, q.done, q.text], ['working', false, '排隊中，等它忙完…'], op)
    assert.equal(opProgressView({ status: 'taken', detail: 'stage:queued' }, { op, sentAt: t0, now: t0 + QUEUE_GIVE_UP_MS + 1 }).done, true, op)
  }
  assert.equal(QUEUE_GIVE_UP_MS > 10 * 60 * 1000, true)
  assert.equal(opProgressView({ status: 'pending' }, { op: 'handover', sentAt: t0, now: t0 + OP_GIVE_UP_MS + 1 }).done, true, '還沒被取走照舊 3 分鐘')
  assert.equal(HANDOVER_GIVE_UP_MS > 10 * 60 * 1000, true)
})

test('換班接手等子代理（#1908）：寫「等 N 個子代理做完」；拿不到件數寫「等它把手上的工作做完」；等待期間不被當成逾時', () => {
  const t0 = 1_000_000
  const at = (detail, now = t0 + 1000) => opProgressView({ status: 'taken', detail }, { op: 'handover', sentAt: t0, now })
  assert.equal(at('stage:agents:3').text, '等 3 個子代理做完…（第 1／3 步）')
  assert.equal(at('stage:agents:1').text, '等 1 個子代理做完…（第 1／3 步）')
  assert.equal(at('stage:agents').text, '等它把手上的工作做完…（第 1／3 步）', '沒帶件數不猜數字')
  assert.equal(at('stage:agents:0').text, '等它把手上的工作做完…（第 1／3 步）', '件數 0 不是「等 0 個」')
  assert.deepEqual(Object.keys(at('stage:agents:3')).sort(), ['done', 'phase', 'text'], '只有一行字、沒有按鈕')
  // 電腦端最多等 3 小時；畫面的放棄上限要比它長，不能先自己宣告失敗
  assert.equal(at('stage:agents:3', t0 + 2 * 60 * 60 * 1000).done, false, '等 2 小時還在等')
  assert.equal(HANDOVER_GIVE_UP_MS > 3 * 60 * 60 * 1000, true)
})

test('換班接手等子代理（#1908）：寫出已經等了多久；超過 15 分鐘同一行加「按關閉視窗放行」的提示，只放文字', () => {
  const t0 = 1_000_000
  const min = m => m * 60 * 1000
  const at = (detail, m) => opProgressView({ status: 'taken', detail }, { op: 'handover', sentAt: t0, now: t0 + min(m) })
  assert.equal(at('stage:agents:2', 0.5).text, '等 2 個子代理做完…（第 1／3 步）', '不到 1 分鐘不寫已等多久')
  assert.equal(at('stage:agents:2', 2).text, '等 2 個子代理做完…（第 1／3 步，已等 2 分鐘）')
  assert.equal(at('stage:agents:2', 14.9).text, '等 2 個子代理做完…（第 1／3 步，已等 14 分鐘）', '14 分多還沒到提示門檻')
  assert.equal(at('stage:agents:2', 25).text, '等 2 個子代理做完…（第 1／3 步，已等 25 分鐘）；可以到工作管理員按『關閉視窗』放行')
  assert.equal(at('stage:agents', 25).text, '等它把手上的工作做完…（第 1／3 步，已等 25 分鐘）；可以到工作管理員按『關閉視窗』放行')
  assert.equal(at('stage:agents:1', 65).text, '等 1 個子代理做完…（第 1／3 步，已等 1 小時 5 分鐘）；可以到工作管理員按『關閉視窗』放行')
  assert.equal(at('stage:agents:1', 120).text.includes('已等 2 小時）'), true)
  assert.deepEqual(Object.keys(at('stage:agents:2', 25)).sort(), ['done', 'phase', 'text'], '只有一行字、沒有按鈕')
  // 寫交接中（還沒進等子代理）不加已等多久
  assert.equal(at('stage:handoff', 25).text, '請前任寫交接中…（第 1／3 步）')
})

test('錯誤翻成中文：後台代碼、沒登入、斷線、舊後台；看不懂的給通用句，不洩漏英文', () => {
  assert.match(opErrorText('partner_op HTTP 409 busy'), /進行中/)
  assert.match(opErrorText('partner_op HTTP 403 protected'), /ASN 通知/)
  assert.match(opErrorText('partner_op HTTP 409 name_taken'), /同名/)
  assert.match(opErrorText('partner_op HTTP 401 unauthorized'), /登入/)
  assert.match(opErrorText('partner_op HTTP 409 no_launcher'), /沒有開放/)
  assert.match(opErrorText('partner_op HTTP 429 rate_limited'), /太多次/)
  assert.match(opErrorText('partner_op HTTP 409 already_online'), /已經在線上/)
  assert.match(opErrorText('partner_op HTTP 409 no_session'), /對話紀錄/)
  assert.match(opErrorText('partner_op HTTP 409 device_offline'), /不在線/)
  assert.equal(opErrorText('partner_op HTTP 404 '), REASON.unsupported, '舊後台沒有這個動作')
  assert.equal(opErrorText('尚未登入，無法管理夥伴視窗'), REASON.needLogin)
  assert.match(opErrorText('partner_op 連線失敗：timeout'), /網路/)
  assert.equal(opErrorText('模型名稱不對'), '模型名稱不對', 'Rust 端自己擋下的中文原樣')
  assert.equal(opErrorText('partner_op HTTP 500 weird_thing'), '送出失敗，請稍後再試')
  assert.equal(opErrorText('some English failure'), '送出失敗，請稍後再試')
  assert.equal(opErrorText(undefined), '送出失敗，請稍後再試')
})

test('進度：已送出 → 電腦正在處理 → 完成／失敗原因；等太久顯示版本可能太舊', () => {
  const t0 = 1_000_000
  assert.deepEqual(opProgressView({ status: 'pending' }, { sentAt: t0, now: t0 + 1000 }), { phase: 'sent', done: false, text: '正在發送指令…' })
  assert.deepEqual(opProgressView({ status: 'taken' }, { sentAt: t0, now: t0 + 1000 }), { phase: 'working', done: false, text: '正在處理…' })
  assert.equal(opProgressView({ status: 'ok' }, { op: 'rename' }).text, '已改名。')
  assert.match(opProgressView({ status: 'ok' }, { op: 'close' }).text, /已關閉/)
  assert.equal(opProgressView({ status: 'ok' }, { op: 'handover' }).text, '已換班，新視窗接手了')
  assert.equal(opProgressView({ status: 'ok', op: 'model' }).text, '已切換模型。', 'op 取自那一筆')
  assert.ok(opProgressView({ status: 'ok' }).done)
  assert.equal(opProgressView({ status: 'failed', detail: '找不到這個視窗' }).text, '沒有成功：找不到這個視窗')
  assert.equal(opProgressView({ status: 'failed', detail: 'expired' }).text, `沒有成功：${STALE_TEXT}`)
  assert.equal(opProgressView({ status: 'failed', detail: 'Error: ENOENT' }).text, '沒有成功：電腦端回報失敗', '英文錯誤不外露')
  assert.equal(opProgressView({ status: 'failed', detail: '' }).text, '沒有成功：沒有說明原因')
  assert.match(opProgressView({ status: 'unconfirmed' }).text, /還沒確認/)
  for (const s of ['pending', 'taken']) {
    const v = opProgressView({ status: s }, { sentAt: t0, now: t0 + OP_GIVE_UP_MS + 1 })
    assert.deepEqual([v.phase, v.done, v.text], ['failed', true, `沒有成功：${STALE_TEXT}`])
  }
  assert.equal(STALE_TEXT, 'ASN 版本可能太舊，或沒有在跑')
})

test('詳情列：中文標籤；沒有的欄位不列；外殼只列程式名稱不列參數', () => {
  const started = new Date(2026, 9, 22, 9, 5).toISOString()
  const rows = infoRows({
    pid: 4321, model: 'opus[1m]', engine: 'claude', cwd: 'D:\\Github\\asn', started_at: started, status: 'idle', opened_by: 'asn',
    shell_chain: ['Windows Terminal', 'C:\\Program Files\\PowerShell\\pwsh.exe -NoProfile -Command secret', 'claude.exe --resume abc'], mod: true, context: { used: 123000, limit: 1000000, percent: 12.3 },
  })
  assert.deepEqual(rows, [
    { label: 'PID', value: '4321' }, { label: '模型', value: 'opus[1m]' }, { label: '引擎', value: 'Claude' }, { label: '工作資料夾', value: 'D:\\Github\\asn' },
    { label: '開啟時間', value: '2026-10-22 09:05' }, { label: '狀態', value: '閒置' }, { label: '開啟方式', value: 'ASN 開的' },
    { label: '外殼', value: 'Windows Terminal → pwsh → claude' }, { label: 'ASN 外掛', value: '已安裝' }, { label: '上下文用量', value: '已用 12%（12.3 萬 / 100 萬）' },
  ])
  assert.ok(!JSON.stringify(rows).match(/secret|resume|NoProfile/), '參數不外露')
  assert.deepEqual(infoRows({ pid: 7, opened_by: 'user', mod: false, status: 'busy' }), [
    { label: 'PID', value: '7' }, { label: '狀態', value: '忙碌' }, { label: '開啟方式', value: '自己開的' }, { label: 'ASN 外掛', value: '沒有安裝' }])
  assert.deepEqual(infoRows({}), []); assert.deepEqual(infoRows(null), []); assert.deepEqual(infoRows([1]), [])
  assert.deepEqual(infoRows({ pid: 'abc', status: 'weird', started_at: 'nope', context: {} }), [], '壞資料與看不懂的英文不列')
})

test('#2772 詳情「上下文用量」的 token 數與用量列同一套寫法：不足一萬加千分位、100 以上不留小數', () => {
  const of = context => infoRows({ context })[0].value
  assert.equal(of({ used: 9876, limit: 1000000, percent: 1 }), '已用 1%（9,876 / 100 萬）')
  assert.equal(of({ used: 1234567, limit: 1000000, percent: 123 }), '已用 123%（123 萬 / 100 萬）')
})

test('守門：手機指令清單有兩個簽章指令；沒有電腦端指令；Rust 沒簽章在打後台之前就回錯；後台只對 partner_op／partner_ops 讀簽章', () => {
  const root = new URL('../..', import.meta.url)
  const read = (...p) => fs.readFileSync(new URL(p.join('/'), root), 'utf8').replace(/\r\n/g, '\n')
  const lib = srcModule('lib.rs')
  const m = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)
  const names = m[1].split(',').map(s => s.trim().replace(/^\w+::/, '')).filter(Boolean)
  assert.ok(names.includes('android_partner_op') && names.includes('android_partner_ops'), '手機要有管理視窗的兩個指令')
  const desktop = /#\[cfg\(desktop\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)
  if (desktop) assert.ok(!desktop[1].includes('android_partner_op'), '電腦版不帶手機指令')
  const relay = srcModule('relay.rs')
  assert.match(relay, /pub async fn partner_op_signed[\s\S]*?signed_required\("partner_op", Some\(b\), token, crate::err_code::signed_out\("無法管理夥伴視窗"\)\)/, '沒憑證在打後台之前就回錯')
  assert.match(relay, /pub async fn partner_ops_signed[\s\S]*?signed_required\("partner_ops", Some\(b\), token, crate::err_code::signed_out\("無法查詢管理操作的進度"\)\)/)
  assert.match(read('..', 'supabase', 'functions', 'relay', 'index.ts'), /action === "partner_op" \|\| action === "partner_ops" \|\| action === "partner_archive"\) \? await signedUserId/)
})

test('依引擎決定哪幾項能用（項目一律固定九項）：Claude 五項；ACP 工作者詳情、改名、切換模型、關閉視窗、重開、換班接手、開新對話；雲端代理與其他引擎全部反灰並說明', () => {
  const keys = f => menuItems(f, ctx).map(i => i.key)
  const okKeys = f => menuItems(f, ctx).filter(i => i.ok).map(i => i.key)
  assert.deepEqual(keys(W('H', '小文')), MENU_KEYS)
  assert.deepEqual(okKeys(W('H', '小文')), ['model', 'info', 'rename', 'handover', 'close'])
  assert.deepEqual(okKeys(W('H', '小文', { engine: null })), ['model', 'info', 'rename', 'handover', 'close'], '沒寫引擎當 Claude')
  for (const engine of ['gemini', 'agy', 'acp', 'Gemini']) {
    const items = menuItems(W('H', 'Gemini', { engine, kind: 'claude' }), ctx)
    assert.deepEqual(items.map(i => i.key), MENU_KEYS, engine)
    assert.deepEqual(items.filter(i => i.ok).map(i => i.key), ['restart', 'model', 'info', 'rename', 'handover', 'new_chat', 'close'], engine)
    assert.deepEqual(items.filter(i => i.ok).map(i => i.label), ['重開', '切換模型', '詳情', '改名', '換班接手', '開新對話', '關閉視窗'])
    const why = Object.fromEntries(items.filter(i => !i.ok).map(i => [i.key, i.reason]))
    assert.deepEqual(Object.keys(why), ['interrupt', 'resume'], '閒著時只剩停下這一輪和喚醒不能用')
    assert.equal(why.interrupt, REASON.notWorking)
    assert.match(why.resume, /不需要喚醒/)
    assert.ok(Object.values(why).every(r => !/[A-Za-z]{4,}/.test(r.replace(/ASN/g, ''))), '原因不夾英文')
    assert.equal(partnerEngine(W('H', 'g', { engine })), 'acp')
  }
  for (const [f, reason] of [[W('G', 'Grok', { engine: 'grok', kind: 'grok' }), REASON.cloud], [W('G', 'Grok', { engine: 'cloud' }), REASON.cloud], [W('G', 'Grok', { engine: 'claude', kind: 'cloud-agent' }), REASON.cloud], [W('H', '小碼', { engine: 'codex' }), REASON.otherEngine]]) {
    const items = menuItems(f, ctx)
    assert.deepEqual(items.map(i => i.key), MENU_KEYS, JSON.stringify(f))
    assert.ok(items.every(i => !i.ok && i.reason === reason), JSON.stringify(f))
    assert.equal(isManageable(f, ctx), false)
    assert.equal(isAiPartner(f, ctx), true, '還是 AI 夥伴（封存用）')
  }
  assert.equal(partnerEngine(W('G', 'Grok', { engine: 'grok', kind: 'grok' })), 'cloud')
  assert.equal(partnerEngine(W('H', 'Grok', { engine: 'grok' })), 'acp', '本機 Grok 背景工作者（沒有 kind）走 ACP，重開與換班接手可用（#234）')
  assert.equal(partnerEngine(W('H', '小碼', { engine: 'codex' })), 'other')
})

test('ACP 工作者的項目也受登入、開放、離線的條件管；離線的 ACP 工作者全部反灰（不能喚醒）', () => {
  const g = (node, extra = {}) => W(node, 'Gemini', { engine: 'gemini', ...extra })
  const sel = items => items.filter(i => ACP_OPS.includes(i.key))
  const closed = sel(menuItems(g('C'), ctx))
  assert.deepEqual(closed.map(i => [i.key, i.ok]), [['interrupt', false], ['restart', false], ['model', false], ['info', true], ['rename', false], ['handover', false], ['new_chat', false], ['close', false]], '沒開放：只有詳情能用')
  assert.ok(closed.filter(i => i.key !== 'info').every(i => i.reason === REASON.closed))
  assert.ok(sel(menuItems(g('H'), { ...ctx, signedIn: false })).every(i => !i.ok && i.reason === REASON.needLogin))
  assert.ok(sel(menuItems(g('W'), ctx)).every(i => !i.ok && i.reason === REASON.offline))
  const off = menuItems(g('H', { status: 'offline' }), ctx)
  assert.deepEqual(off.map(i => i.key), MENU_KEYS)
  assert.ok(off.every(i => !i.ok && i.reason), '離線的背景工作者沒有可用項目，每項都有說明')
  assert.match(off.find(i => i.key === 'restart').reason, /已離線.*重開/)
})

test('ACP 工作者的「關閉」：送出的請求只有節點、夥伴代號、動作；完成文字一行說名單上顯示已停止、可重開；設定檔沒改改放 log', () => {
  const f = W('H', 'Gemini', { engine: 'gemini' })
  assert.deepEqual(buildOpRequest(f, 'close', {}), { node: 'H', partner_id: PID('H', 'Gemini'), op: 'close' })
  const v = opProgressView({ status: 'ok', result: { kind: 'acp', stopped: true } }, { op: 'close' })
  assert.equal(v.text, '已關閉，名單上顯示「已停止」，按「重開」可恢復')
  assert.doesNotMatch(v.text, /設定檔/)
  assert.match(v.log.join(''), /設定檔沒改/)
  assert.match(opProgressView({ status: 'ok' }, { op: 'close' }).text, /視窗已關閉/, 'Claude 視窗的說法不變')
})

test('重開：只送節點、夥伴代號、動作；送出前不用填任何東西；進度完成文字', () => {
  const f = W('H', 'Gemini', { engine: 'gemini' })
  assert.deepEqual(buildOpRequest(f, 'restart', { newName: 'x', note: 'y', model: 'z' }), { node: 'H', partner_id: PID('H', 'Gemini'), op: 'restart' })
  assert.equal(opFormError(f, 'restart', {}), '')
  assert.equal(opProgressView({ status: 'ok' }, { op: 'restart' }).text, '已重開，對話保留。')
})

test('ACP 工作者的詳情：引擎、模型、權限、工作資料夾、程序、對話接續都是中文標籤；沒有的欄位不列', () => {
  const rows = Object.fromEntries(infoRows({
    pid: 4321, model: 'gemini-2.5-pro', engine: 'gemini', cwd: 'D:\\w\\Gemini', status: 'idle', kind: 'acp',
    permissions: { read: 'allow', write: 'deny', execute: 'ask', network: 'allow', other: 'allow' }, process_running: true, has_session: true, load_session: true, compactions: 2,
  }).map(r => [r.label, r.value]))
  assert.deepEqual(rows, { PID: '4321', 模型: 'gemini-2.5-pro', 引擎: 'Gemini', 工作資料夾: 'D:\\w\\Gemini', 狀態: '閒置', 壓縮: '已壓縮 2 次', 權限: '讀取允許、寫入拒絕、執行詢問、上網允許', 程序: '執行中', 對話接續: '重開後接續上次的對話' })
  const none = Object.fromEntries(infoRows({ engine: 'gemini', process_running: false, has_session: false, permissions: { read: 'evil' } }).map(r => [r.label, r.value]))
  assert.deepEqual(none, { 引擎: 'Gemini', 程序: '沒有在跑', 對話接續: '還沒有對話紀錄' }, '看不懂的權限值不列')
  const why = 'Gemini 目前沒有在跑：工作資料夾不見了'
  const reason = r => infoRows({ engine: 'gemini', ...r }).find(x => x.label === '原因')?.value
  assert.equal(reason({ status: 'stopped', process_running: false, not_running_why: why }), why, '#3026 起不來的寫得出原因')
  assert.equal(reason({ process_running: true, not_running_why: why }), undefined)
  assert.equal(reason({ process_running: false, not_running_why: null }), undefined, '本人關掉的、舊版電腦沒帶原因的，不列空的一行')
  assert.equal(Object.fromEntries(infoRows({ has_session: true, load_session: false }).map(r => [r.label, r.value])).對話接續, '重開後會開新的對話')
  assert.ok(!infoRows({ has_session: true, load_session: null }).some(r => r.label === '對話接續'), '還不知道就不列')
  assert.equal(Object.fromEntries(infoRows({ compactions: 0 }).map(r => [r.label, r.value])).壓縮, '已壓縮 0 次', '0 次也要列，跟沒有數字分得出來')
  for (const bad of [null, undefined, -1, 1.5, '2', NaN]) assert.ok(!infoRows({ compactions: bad }).some(r => r.label === '壓縮'), `不是非負整數不列：${bad}`)
})

test('換班接手完成：舊版電腦端的 ACP 工作者沒有寫交接，照實說是開新對話', () => {
  const v = opProgressView({ status: 'ok', result: { kind: 'acp', handoff_done: false } }, { op: 'handover' })
  assert.match(v.text, /^已開新對話。.*還不會請它寫交接/)
  assert.equal(v.log, undefined)
  assert.equal(v.extra, undefined)
  assert.doesNotMatch(v.text, /接班說明|往來記錄/)
  const c = opProgressView({ status: 'ok', result: { handoff_done: false } }, { op: 'handover' })
  assert.deepEqual(c.log, ['前任沒有寫完交接，新夥伴會以前任的對話紀錄為主。'])
})

test('換班接手完成：結果說出新視窗用的模型（和前任一樣）；沒回報模型就不寫', () => {
  const v = opProgressView({ status: 'ok', result: { handoff_path: 'C:/h/x.md', handoff_done: true, model: 'claude-opus-5-5' } }, { op: 'handover' })
  assert.deepEqual(v.log, ['交接檔：C:/h/x.md', '新視窗用的模型：claude-opus-5-5（和前任一樣）'])
  assert.equal(v.text, '已換班，新視窗接手了')
  assert.doesNotMatch(v.text, /[/\\]|opus|交接檔/, '畫面文字不含路徑與模型名稱')
  assert.deepEqual(opProgressView({ status: 'ok', result: { handoff_done: true, model: 'opus[1m]', model_basis: 'launch_same' } }, { op: 'handover' }).log, ['新視窗用的模型：opus[1m]（和前任一樣）'])
  assert.deepEqual(opProgressView({ status: 'ok', result: { handoff_done: true, model: 'opus', model_basis: 'launch' } }, { op: 'handover' }).log, ['新視窗用的模型：opus（讀不到前任現在用的，沿用它啟動時的設定）'], '退回啟動參數時不寫「和前任一樣」')
  assert.equal(opProgressView({ status: 'ok', result: { handoff_done: true, model: null } }, { op: 'handover' }).log, undefined, '沒回報模型就不寫')
})

test('內建通道工作者的改名（B5，#266）：在線可用、已停止反灰且說明 20 字內；送出內容與表單檢查同其他夥伴；電腦端的簡短說明照實顯示', () => {
  const g = (extra = {}) => W('H', 'Gemini', { engine: 'gemini', ...extra })
  const item = (f, key = 'rename') => menuItems(f, ctx).find(i => i.key === key)
  assert.deepEqual([item(g()).ok, item(g()).reason], [true, ''])
  assert.ok(ACP_OPS.includes('rename'))
  assert.equal(item(W('H', 'Grok', { engine: 'grok' })).ok, true, '本機 Grok 背景工作者也可以改名')
  const stopped = item(g({ status: 'stopped' }))
  assert.equal(stopped.ok, false)
  assert.equal(stopped.reason, '已停止，先按「重開」才能「改名」')
  for (const key of ['rename', 'model', 'close', 'handover']) {
    const r = item(g({ status: 'stopped' }), key).reason
    assert.ok(r && r.length <= 20, `已停止的「${key}」說明 20 字內：${r}`)
  }
  const f = g()
  assert.deepEqual(buildOpRequest(f, 'rename', { newName: ' 小葛 ' }), { node: 'H', partner_id: PID('H', 'Gemini'), op: 'rename', new_name: '小葛' })
  assert.equal(opFormError(f, 'rename', { newName: '小葛' }, item(f)), '')
  assert.match(opFormError(f, 'rename', { newName: '-壞' }, item(f)), /名字/)
  assert.match(opFormError(f, 'rename', { newName: 'Gemini' }, item(f)), /一樣/)
  for (const m of ['這位是另外設定的，請到那台電腦改名', '改名失敗，已恢復原名', '改名失敗，有檔案沒改回', '還沒有對話，請先寄一封信給它', '已停止，請先重開', '名字只能用英數、中文、連字號']) {
    assert.equal(opErrorText(m), m)
    assert.ok(m.length <= 20, m)
  }
})

test('需要登入：提醒條種類是 login、說明講清楚要到哪台電腦做什麼；沒有設備名也說得通', async () => {
  const { warnKind, loginNote } = await import('../../ui/lib/call/head-tone.mjs')
  assert.equal(warnKind('login-required'), 'login'); assert.equal(warnKind('stopped'), 'stopped'); assert.equal(warnKind('busy'), 'status')
  const n = loginNote({ nick: 'Gemini審查', device: '家用機', engine: 'gemini', agent: 'Gemini審查' })
  assert.match(n, /「家用機」/); assert.match(n, /agy/); assert.match(n, /Google/); assert.ok(!/[A-Za-z]{4,}/.test(n.replace(/agy|Google/g, '').replace('Gemini審查', '')), `純中文：${n}`)
  assert.match(loginNote({ nick: '小葛', engine: 'grok' }), /它所在的那台電腦/)
  assert.ok(!/agy/.test(loginNote({ nick: '小葛', engine: 'grok' })), 'agy 只對 Gemini 這類')
})

test('接進收發室：只有前景的 agy 程序條目，選單項目叫「接進收發室」，對話框走本機', async () => {
  const m = await import('../../ui/lib/partner/partner-ops.mjs')
  const agy = { node: 'W', agent: 'gemini #4321（前景）', nick: 'gemini #4321（前景）', engine: 'gemini', kind: 'process', status: 'running' }
  assert.equal(m.isSelfPullable(agy), true)
  assert.equal(m.selfPullPid(agy), 4321)
  assert.equal(m.dialogEngine(agy), 'self_pull')
  assert.equal(m.isSelfPullable({ ...agy, agent: 'gemini #4321（背景）', nick: 'gemini #4321（背景）' }), false, '背景的不算')
  assert.equal(m.isSelfPullable({ ...agy, engine: 'pi', agent: 'pi #4321（前景）', nick: 'pi #4321（前景）' }), false, 'pi 走原本的接手')
  assert.equal(m.isSelfPullable({ ...agy, kind: '' , entryKind: '' }), false, '不是程序條目')
  assert.equal(m.selfPullPid({ agent: 'gemini' }), 0)
  const item = m.menuItems(agy, { loaded: true, signedIn: true, machines: { W: {} } }).find(i => i.key === 'handover')
  assert.equal(item?.label, m.SELF_PULL_LABEL)
  const ui = await import('../../ui/lib/partner/partner-ops-ui.mjs')
  const t = ui.opDialogText('handover', agy.agent, '', 'self_pull')
  assert.equal(t.title, '接進收發室')
  assert.ok(t.points.some(x => x.includes('要它自己收')), '說明信不會自動送進去')
})

test('#2863 無頭機詳情：Claude 夥伴拿不到上下文用量時，那一列寫「這台沒有回報」，不空著也不消失；有用量照常、別的引擎不加', () => {
  const headless = { pid: 4321, model: 'opus', engine: 'claude', cwd: '/home/pi/work', started_at: 1760000000123, status: 'busy', opened_by: 'user', shell_chain: ['systemd', 'sshd', 'bash', 'claude'], mod_installed: false }
  const rows = infoRows(headless)
  assert.deepEqual(rows.at(-1), { label: '上下文用量', value: '這台沒有回報' })
  assert.deepEqual(rows.map(r => r.label), ['PID', '模型', '引擎', '工作資料夾', '開啟時間', '狀態', '開啟方式', '外殼', 'ASN 外掛', '上下文用量'])
  assert.equal(infoRows({ ...headless, engine: 'Claude', context: {} }).at(-1).value, '這台沒有回報', '外掛回了空物件也算沒有回報')
  assert.equal(infoRows({ ...headless, mod_installed: true }).at(-1).value, '這台沒有回報', '外掛有裝但沒帶用量也一樣')
  assert.equal(infoRows({ ...headless, mod_installed: true, context: { used: 123000, limit: 1000000, percent: 12 } }).at(-1).value, '已用 12%（12.3 萬 / 100 萬）')
  assert.ok(!infoRows({ pid: 7, engine: 'gemini', process_running: true }).some(r => r.label === '上下文用量'), '內建通道的工作者沒有這個概念，不列')
  assert.ok(!infoRows({ pid: 7 }).some(r => r.label === '上下文用量'), '不知道引擎的不加')
})

test('#6467 詳情「思考強度」：電腦回報帶檔位就在「模型」之後多一列，用抽屜同一套中文；沒帶（舊版電腦、讀不到）就沒有這一列', () => {
  const report = { pid: 4321, model: 'claude-opus-5-5', engine: 'claude', cwd: '/home/pi/work', started_at: 1760000000123, status: 'busy', opened_by: 'user', shell_chain: ['bash', 'claude'], mod_installed: true }
  const before = infoRows(report)
  assert.ok(!before.some(r => r.label === '思考強度'))
  const after = infoRows({ ...report, effort: 'high' })
  assert.deepEqual(after.slice(0, 4), [{ label: 'PID', value: '4321' }, { label: '模型', value: 'claude-opus-5-5' }, { label: '思考強度', value: '高' }, { label: '引擎', value: 'Claude' }])
  assert.deepEqual(after.filter(r => r.label !== '思考強度'), before)
  for (const e of PI_EFFORTS) assert.deepEqual(infoRows({ effort: e.id }), [{ label: '思考強度', value: e.label }], e.id)
  for (const none of [null, undefined, '', ' ', 3, {}, []]) assert.deepEqual(infoRows({ ...report, effort: none }), before, String(none))
})
