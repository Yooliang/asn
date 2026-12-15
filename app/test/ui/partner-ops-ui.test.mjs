// 電腦版管理夥伴視窗介面：送出並輪詢、各動作的對話框文字、名單右鍵與對話上方「喚醒」按鈕的接線。判斷本身在 lib/partner/partner-ops.mjs（partner-ops.test.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PartnerOpDialog, loadOpsContext, opDialogText, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PENDING_INTERVAL_MS } from '../../ui/lib/launch/local-models.mjs'
import { PENDING_TEXT } from '../../ui/lib/launch/remote-models.mjs'
import { sameFriend, wakeButtonView } from '../../ui/lib/chat/actionbar.mjs'
import { REASON, initialOpsCtx, loginBlock, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const LAUNCHER = { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\x'] }
const MACH = machinesByNode({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }, { node: 'C', launcher: null, online: true }, { node: 'W', launcher: LAUNCHER, online: false }] })
const ctx = { machines: MACH, loaded: true, signedIn: true }
const F = (node, agent, extra = {}) => ({ id: `${node}/${agent}`, node, agent, nick: agent, status: 'online', engine: 'claude', device: `設備${node}`, ...extra })

function fakeApi(rows, { fail = null } = {}) {
  const calls = { op: [], ops: [] }
  let i = 0
  return {
    calls,
    partnerOp: async body => { calls.op.push(body); if (fail) throw new Error(fail); return { id: 'op-1' } },
    partnerOps: async ids => { calls.ops.push(ids); const r = rows[Math.min(i++, rows.length - 1)]; return { ops: r ? [{ id: 'op-1', ...r }] : [] } },
  }
}
const run = (api, friend, op, input, extra = {}) => {
  let t = 1_000_000
  const seen = []
  return runPartnerOp(api, friend, op, input, { now: () => t, sleep: async ms => { t += ms }, pollMs: 3000, onUpdate: v => seen.push(v), ...extra }).then(v => ({ v, seen }))
}

test('送出並輪詢：只送 node／name／op 與該動作的欄位，進度逐段回報到完成', async () => {
  const api = fakeApi([{ status: 'pending' }, { status: 'taken', detail: 'stage:handoff' }, { status: 'taken', detail: 'stage:closing' }, { status: 'ok', result: { handoff_path: 'D:/h/a.md', handoff_done: true } }])
  const { v, seen } = await run(api, F('H', '小文'), 'handover', { note: ' 先看 PR ', newName: 'x', model: 'y' })
  assert.deepEqual(api.calls.op, [{ node: 'H', name: '小文', op: 'handover', note: '先看 PR' }])
  assert.deepEqual(api.calls.ops, [['op-1'], ['op-1'], ['op-1'], ['op-1']])
  assert.deepEqual(seen.map(x => x.text), ['正在發送指令…', '正在發送指令…', '請前任寫交接中…（第 1／3 步）', '關閉前任視窗中…（第 2／3 步）', '已換班，新視窗接手了'])
  assert.equal(v.phase, 'done'); assert.deepEqual(v.log, ['交接檔：D:/h/a.md']); assert.equal(v.extra, undefined)
  assert.doesNotMatch(v.text, /D:|a.md|交接檔/, '畫面那行字不放交接檔路徑')
})

test('送出失敗：沒登入、後台代碼都翻成中文，不洩漏英文；喚醒走同一個動作', async () => {
  let r = await run(fakeApi([], { fail: '尚未登入，無法管理夥伴視窗' }), F('H', '小離', { status: 'offline' }), 'resume', {})
  assert.deepEqual([r.v.phase, r.v.text], ['failed', `沒有成功：${REASON.needLogin}`])
  r = await run(fakeApi([], { fail: 'partner_op HTTP 409 already_online' }), F('H', '小離', { status: 'offline' }), 'resume', {})
  assert.match(r.v.text, /已經在線上/)
  const api = fakeApi([{ status: 'taken' }, { status: 'ok' }])
  r = await run(api, F('H', '小離', { status: 'offline' }), 'resume', { newName: 'x' })
  assert.deepEqual(api.calls.op, [{ node: 'H', name: '小離', op: 'resume' }])
  assert.equal(r.v.text, '已喚醒，視窗開好了。')
})

test('輪詢：暫時連不上不算失敗、等太久顯示逾時；被取消就停手', async () => {
  const api = { partnerOp: async () => ({ id: 'op-1' }), partnerOps: async () => { throw new Error('連線失敗') } }
  const r = await run(api, F('H', 'a'), 'close', {})
  assert.equal(r.v.phase, 'failed'); assert.match(r.v.text, /版本可能太舊/)
  let n = 0
  const c = await run(fakeApi([{ status: 'taken' }]), F('H', 'a'), 'close', {}, { cancelled: () => ++n > 2 })
  assert.equal(c.v, null)
})

test('詳情：完成時附中文詳情列', async () => {
  const r = await run(fakeApi([{ status: 'ok', result: { pid: 7, model: 'opus', status: 'idle' } }]), F('H', 'a'), 'info', {})
  assert.deepEqual(r.v.rows.map(x => x.label), ['PID', '模型', '狀態'])
})

test('設定載入：沒登入、查不到的都當沒查到（反灰說明），不丟錯', async () => {
  assert.deepEqual(await loadOpsContext({ authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }] }) }), { machines: { H: { node: 'H', launcher: LAUNCHER, online: true } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' })
  assert.deepEqual(await loadOpsContext({ authStatus: async () => { throw new Error('x') }, launchers: async () => { throw new Error('y') } }), { machines: {}, loaded: false, signedIn: null, checking: false, authError: 'x', loadError: '暫時連不上，請稍後再試' }, '查不到的原文只進 console，畫面說使用者能做什麼（#380）')
})

test('對話框文字：換班接手說明流程、全部純中文、不出現節點代號與夥伴 ID', () => {
  const h = opDialogText('handover', '小文', '家用機')
  assert.equal(h.title, '換班接手')
  assert.match(h.lead, /「小文」/); assert.match(h.lead, /家用機/)
  assert.match(h.points.join(''), /交接.*關掉.*同一個名字/s)
  assert.equal(opDialogText('close', '小文', '家用機').lead, '關掉「小文」在「家用機」上的視窗？對話記錄會留著。')
  assert.equal(opDialogText('resume', '小離').auto, true, '喚醒不用再確認')
  assert.equal(opDialogText('info', '小文').auto, true)
  assert.equal(opDialogText('rename', '小文').auto, false)
  for (const op of ['info', 'rename', 'close', 'handover', 'resume']) {
    const t = opDialogText(op, '小文', '家用機')
    for (const x of [t.title, t.lead, t.ok, ...t.points]) assert.ok(!/[A-Za-z]{4,}|p_[0-9a-f]{20}/.test(x), `${op}: ${x}`)
  }
})

test('接手的對話框：講明先關掉終端機那個 grok、兩邊同時用可能互相覆蓋，並要求勾選確認；一般換班接手沒有這些', () => {
  const t = opDialogText('handover', 'grok #65324（前景）', '家用機', 'adopt')
  assert.equal(t.title, '接手')
  assert.equal(t.ok, '接手')
  const all = [t.lead, ...t.points, t.ack].join('\n')
  assert.match(all, /接手後請先關掉終端機那個 grok/)
  assert.match(all, /兩邊同時用同一段對話可能互相覆蓋/)
  assert.ok(t.ack && t.ack.length > 5)
  assert.ok(!/[A-Za-z]{4,}/.test(all.replace(/grok|ASN|#\d+/gi, '')), `文字純中文：${all}`)
  assert.equal(opDialogText('handover', '小文', '家用機', 'claude').ack, undefined)
  assert.equal(opDialogText('handover', '小文', '家用機', 'acp').ack, undefined)
})

test('接手：桌面與手機對話框都用 dialogEngine 選文字、都有勾選確認的欄位', () => {
  for (const f of ['ui/lib/partner/partner-ops-ui.mjs', 'ui/pages/m/m.js']) assert.match(jsSource(f), /dialogEngine\(/, f)
  assert.match(read('ui/lib/partner/partner-ops-ui.mjs'), /v-model="form\.ack"/)
  assert.match(read('ui/pages/m/m.html'), /v-model="ops\.ack"/)
  assert.match(jsSource('ui/pages/m/m.js'), /ack: ops\.ack/)
})

test('喚醒按鈕：只有離線的 AI 夥伴才顯示；條件與右鍵選單同一套，不能按就反灰並寫原因', () => {
  assert.deepEqual(wakeButtonView(F('H', 'a'), ctx), { show: false, ok: false, reason: '' }, '在線的不顯示')
  assert.deepEqual(wakeButtonView(F('H', 'a', { status: 'busy' }), ctx).show, false)
  assert.deepEqual(wakeButtonView(F('H', 'a', { status: 'offline' }), ctx), { show: true, ok: true, reason: '' })
  assert.deepEqual(wakeButtonView(F('W', 'a', { status: 'offline' }), ctx), { show: true, ok: false, reason: REASON.deviceOffline })
  assert.deepEqual(wakeButtonView(F('C', 'a', { status: 'offline' }), ctx), { show: true, ok: false, reason: REASON.closed })
  assert.deepEqual(wakeButtonView(F('H', 'a', { status: 'offline' }), { ...ctx, signedIn: false }), { show: true, ok: false, reason: REASON.needLogin })
  for (const f of [F('H', 'p', { status: 'offline', kind: 'owner' }), F('H', 'p', { status: 'offline', person: true }), F('H', '家用收發室', { status: 'offline' }), F('H', 'x', { status: 'offline', engine: 'codex' }), null, F('H', 'a', { status: 'offline', pending: true })]) {
    assert.equal(wakeButtonView(f, ctx).show, false, JSON.stringify(f))
  }
  const off = F('H', 'a', { status: 'offline' })
  assert.deepEqual(wakeButtonView(off, ctx).ok, menuItems(off, ctx).find(i => i.key === 'resume').ok, '同一套判斷')
})

test('接線：名單右鍵用 menuItems（不另寫判斷、不重複切換模型）；喚醒按鈕與圖示；接班舊介面已清掉', () => {
  const js = jsSource('ui/pages/list/list.js'), html = read('ui/pages/list/list.html'), bar = read('ui/lib/chat/actionbar.mjs')
  // #539：右鍵和對話上方「管理」用同一份 partnerMenuItems（內部是 manageItems；切換模型改由 barSlots 的那一格負責）
  assert.match(js, /const buddyOpsCtx = computed\(\(\) => \(\{ \.\.\.opsCtx, friends: friends\.value, asn: asnMap\.value \}\)\)/)
  assert.match(js, /buddyOpItems = computed\(\(\) => partnerMenuItems\(buddyMenuFriend\.value, buddyOpsCtx\.value\)/)
  assert.match(js, /app\.component\('partner-op-dialog', PartnerOpDialog\)/)
  for (const f of ['ui/pages/list/list.js', 'ui/pages/list/list.html', 'ui/pages/m/m.js', 'ui/pages/m/m.html', 'ui/lib/core/tauri.mjs']) assert.doesNotMatch((f === 'ui/pages/list/list.js' ? jsSource(f) : read(f)), /這是誰的接班|succeed|Succession|successor|partnerList|relay_partner_list/i, f)
  assert.ok(!fs.existsSync(new URL('../ui/lib/succession.mjs', import.meta.url)))
})

test('電腦端指令：relay_partner_op／relay_partner_ops 只在電腦版清單，走本人簽章；手機清單沒有它們', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /#\[cfg\(desktop\)\]\n#\[tauri::command\]\nasync fn relay_partner_op\([^)]*\) -> Result<Value, String> \{\n    let r = relay_of\(&app\)\?;\n    let token = account::signing_token\(&auth\)\.await;\n    r\.partner_op_signed\(&body, token\.as_deref\(\)\)\.await/)
  assert.match(lib, /#\[cfg\(desktop\)\]\n#\[tauri::command\]\nasync fn relay_partner_ops\([^)]*\) -> Result<Value, String> \{\n    let r = relay_of\(&app\)\?;\n    let token = account::signing_token\(&auth\)\.await;\n    r\.partner_ops_signed\(&ids, token\.as_deref\(\)\)\.await/)
  const d = /#\[cfg\(desktop\)\]\n\s*let builder = builder\s*\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)[1]
  assert.match(d, /relay_partner_op, relay_partner_ops,/)
  const m = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)[1]
  assert.doesNotMatch(m, /\brelay_partner_ops?\b/, '電腦端指令不能進手機清單')
})

// ---------- 喚醒按鈕「要先登入」誤報（0.1.45） ----------

const OFFLINE = F('H', '小文', { status: 'offline' })

test('還沒查到登入狀態：喚醒顯示查詢中，不是要先登入', () => {
  const v = wakeButtonView(OFFLINE, initialOpsCtx())
  assert.equal(v.show, true); assert.equal(v.ok, false)
  assert.equal(v.reason, REASON.checking)
  assert.notEqual(v.reason, REASON.needLogin)
  assert.deepEqual(menuItems(F('H', '小文'), initialOpsCtx()).slice(0, 5).map(i => i.reason), Array(5).fill(REASON.checking))
})

test('登入狀態查詢失敗：顯示真正原因，不當成沒登入；查到真的沒登入才說要先登入', async () => {
  const bad = await loadOpsContext({ authStatus: async () => { throw new Error('讀不到登入存檔') }, launchers: async () => ({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }] }) })
  assert.equal(bad.signedIn, null)
  const r = wakeButtonView(OFFLINE, bad).reason
  assert.match(r, /查不到登入狀態：讀不到登入存檔/)
  const no = await loadOpsContext({ authStatus: async () => ({ signed_in: false }), launchers: async () => ({ machines: [] }) })
  assert.equal(wakeButtonView(OFFLINE, no).reason, REASON.needLogin)
  const empty = await loadOpsContext({ authStatus: async () => undefined, launchers: async () => ({ machines: [] }) })
  assert.equal(empty.signedIn, null)
  assert.equal(loginBlock({ signedIn: true }), '')
  assert.equal(loginBlock({}), '', '舊呼叫端沒給就不擋')
})

test('已登入、電腦設定查到、那台在線且開放：喚醒可按；設定查詢失敗顯示原因', async () => {
  const ok = await loadOpsContext({ authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }] }) })
  assert.equal(wakeButtonView(OFFLINE, ok).ok, true)
  const bad = await loadOpsContext({ authStatus: async () => ({ signed_in: true }), launchers: async () => { throw new Error('連不上收發室') } })
  assert.equal(wakeButtonView(OFFLINE, bad).reason, '查不到這台電腦的設定：暫時連不上，請稍後再試')
  const denied = await loadOpsContext({ authStatus: async () => ({ signed_in: true }), launchers: async () => { throw new Error('launchers HTTP 403 forbidden') } })
  assert.equal(wakeButtonView(OFFLINE, denied).reason, '查不到這台電腦的設定：這台電腦還沒有權限查看，請到「設定」確認已登入本人帳號', '不秀 HTTP 403（#380）')
})

test('查詢回來時名單物件已換新：以夥伴 ID 判斷是同一位，結果不丟掉', () => {
  assert.equal(sameFriend({ id: 'H/小文', a: 1 }, { id: 'H/小文', a: 2 }), true)
  assert.equal(sameFriend({ id: 'H/小文' }, { id: 'H/別人' }), false)
  assert.equal(sameFriend(null, { id: 'x' }), false)
})

test('三個畫面都用「未知」當初始值，不再寫死 signedIn:false', () => {
  for (const f of ['ui/lib/chat/actionbar.mjs', 'ui/pages/list/list.js']) {
    const t = (f === 'ui/pages/list/list.js' ? jsSource(f) : read(f))
    assert.ok(t.includes('initialOpsCtx()'), f)
    assert.ok(!/signedIn:\s*false/.test(t), `${f} 不可把初始登入狀態寫成 false`)
  }
  const m = jsSource('ui/pages/m/m.js')
  assert.ok(m.includes('acctSigned()') && !/signedIn:\s*acct\.value\.signed_in/.test(m), '手機版要區分「還沒查到」')
  assert.ok(!/props\.friend [!=]== f/.test(read('ui/lib/chat/actionbar.mjs')), '查詢回來要比夥伴 ID，不能比物件')
})

test('對話框文字：重開要確認、換班接手依引擎說不同的事（ACP 不請前任寫交接）', () => {
  const r = opDialogText('restart', 'Gemini', '家用機', 'acp')
  assert.equal(r.auto, false); assert.equal(r.title, '重開'); assert.match(r.lead, /內建通道/); assert.match(r.lead, /對話會保留/)
  const acp = opDialogText('handover', 'Gemini', '', 'acp')
  assert.ok(acp.points.some(p => /不會請前任寫交接/.test(p)))
  assert.equal(acp.title, '開新對話'); assert.equal(acp.ok, '開新對話'); assert.ok(acp.points.some(p => /往來記錄/.test(p)), '開新對話要說明會帶入往來記錄')
  const claude = opDialogText('handover', '小文', '')
  assert.ok(claude.points.some(p => /手上有子代理就讓它做完收尾/.test(p) && /把交接寫到一個檔案/.test(p) && /不用回頭問/.test(p)), '#2705：說明手上有子代理就讓它做完收尾，再把交接寫到一個檔案、要寫到接手的人不用回頭問')
  assert.ok(!claude.points.some(p => /先請它把手上的子代理做完|自己判斷怎麼交接|不會強制中斷/.test(p)), '舊說法（強制先等子代理做完、自己判斷怎麼交接）不能留著')
  assert.ok(claude.points.some(p => /寫完才關掉它的視窗/.test(p) && /關閉視窗/.test(p)), '#1908：說明寫完才關，以及卡住時的出口')
  assert.ok(!claude.points.some(p => /最久等十分鐘|沒寫完也會繼續/.test(p)), '舊的「逾時照樣繼續」說法不能留著')
  for (const t of [r, acp, claude]) for (const s of [t.title, t.lead, t.ok, ...t.points]) assert.ok(!/[A-Za-z]{4,}/.test(s.replace('Gemini', '')), `純中文：${s}`)
})

test('內建通道工作者的「切換模型」對話框：說清楚只能選列得出來的、Grok 不重開、Gemini 會短暫重開、忙時不能換、會記下來', () => {
  const t = opDialogText('model', 'Grok', '工作機', 'acp')
  assert.match(t.lead, /內建通道的工作者換成哪個模型/)
  assert.equal(t.placeholder, '例如 grok-4.6')
  const all = t.points.join('\n')
  for (const re of [/不在清單裡會被拒絕/, /Grok 直接換，不會重開/, /Gemini 會帶同一段對話短暫重開/, /正在處理信件時不能換/, /重開 ASN 也照新的模型/]) assert.match(all, re)
  assert.doesNotMatch(all, /pi/, '不混進 pi 的說明')
  assert.equal(opDialogText('model', '小甲', '', 'claude').placeholder, undefined, 'Claude 與 pi 的文字不變')
})

test('移除（0.2 B3）的對話框：寫明會結束程序、對話清掉、工作資料夾的檔案留著，不叫人去找管理者（#1763）；確認鍵是紅色', () => {
  const t = opDialogText('remove', 'Grok', '工作機', 'acp')
  assert.equal(t.title, '移除')
  assert.equal(t.ok, '移除')
  assert.equal(t.danger, true, '確認鍵用紅色')
  const all = t.points.join('\n')
  for (const re of [/結束它的程序/, /對話會清掉/, /工作資料夾裡的檔案留著/]) assert.match(all, re)
  assert.doesNotMatch(`${t.lead}\n${all}`, /管理者/, '客戶端軟體沒有管理者可找')
  assert.match(fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8'), /\.aero-btn\.danger\{/)
  assert.match(fs.readFileSync(new URL('../../ui/pages/m/m.html', import.meta.url), 'utf8'), /'m-danger': ops\.phase === 'close' \|\| opsText\.danger/)
})

test('已停止（0.2 B3）：名單狀態 stopped 不當成線上；內建通道的工作者只能詳情、重開、移除，其餘寫明先重開', async () => {
  const { statusOf } = await import('../../ui/lib/roster/roster.mjs')
  assert.equal(statusOf('stopped'), 'stopped')
  assert.equal(statusOf('idle'), 'online')
  const ctx = { machines: { H: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true }
  const items = menuItems({ node: 'H', agent: 'Grok', engine: 'grok', status: 'stopped' }, ctx)
  assert.deepEqual(items.filter(i => i.ok).map(i => i.key), ['info', 'restart', 'remove'])
  assert.match(items.find(i => i.key === 'model').reason, /已停止，先按「重開」/)
})

test('內建通道工作者改名（B5，#266）的對話框：寫明對話保留、短暫重開、舊名的信會轉、忙時不能改，不叫人去找管理者（#1763）', () => {
  const t = opDialogText('rename', 'Gemini', '工作機', 'acp')
  const all = t.points.join('\n')
  assert.equal(t.ok, '改名')
  assert.match(all, /對話保留/)
  assert.match(all, /短暫重開/)
  assert.match(all, /舊名字的信/)
  assert.match(all, /處理信件時不能改/)
  assert.doesNotMatch(`${t.lead}\n${all}`, /管理者/, '客戶端軟體沒有管理者可找')
})

test('pi 改名（0.2 A4）的對話框：寫明不關視窗、重開後名字還在、忙時排隊、要新版擴充；Claude 的改名文字不變', () => {
  const t = opDialogText('rename', '小丙', '工作機', 'pi')
  const all = t.points.join('\n')
  for (const re of [/視窗不會關/, /重開、接回同一段對話後名字還在/, /排隊/, /新版的 pi ASN 擴充/]) assert.match(all, re)
  assert.deepEqual(opDialogText('rename', '小甲', '', 'claude').points, [])
})

const GEM_READY = { vendor: 'gemini', status: 'ok', models: [{ id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }, { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' }] }
const GEM_OTHER = { vendor: 'gemini', status: 'ok', models: [{ id: 'gemini-5-neon-medium', name: 'Gemini 5 Neon (Medium)' }] }
const GEM_PENDING = { vendor: 'gemini', status: 'pending', models: [] }
const launchersOf = (node, entry) => ({ machines: [{ node, online: true, launcher: { launch_model: true, models: [entry] } }] })
const geminiOn = (node, agent) => F(node, agent, { engine: 'gemini' })
const openModelDialog = (friend, api) => mountComponent(PartnerOpDialog, { friend, op: 'model', selfNode: 'P', api })
const flushDialog = async m => { for (let i = 0; i < 4; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() } }
const modelOptions = m => [...m.document.querySelectorAll('select[aria-label="模型"] option')].map(o => o.textContent.trim())
const dialogText = m => m.document.body.textContent

test('切換模型的對話框（別台的 Gemini 內建通道）：關掉對話框就停止讀取，等待中的再問不會在關掉之後又去向後台問', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let asked = 0
  const m = openModelDialog(geminiOn('Q', '小格'), { launchers: async () => { asked++; return launchersOf('Q', GEM_PENDING) } })
  try {
    await flushDialog(m)
    assert.equal(asked, 1, '一打開就向後台問一次')
    assert.ok(dialogText(m).includes(PENDING_TEXT), '那台還在讀取：畫面寫「正在讀取」')
    t.mock.timers.tick(PENDING_INTERVAL_MS)
    await flushDialog(m)
    assert.equal(asked, 2, '對話框還開著：隔一段時間會再問一次')
    m.unmount()
    t.mock.timers.tick(PENDING_INTERVAL_MS * 3)
    await flushDialog(m)
    assert.equal(asked, 2, '關掉之後等待中的再問被取消，不再去問')
  } finally { m.unmount() }
})

test('切換模型的對話框（別台的 Gemini 內建通道）：換開另一位夥伴的對話框，不沿用上一位的清單，讀到之前先寫「正在讀取」', async () => {
  const first = openModelDialog(geminiOn('Q', '小格'), { launchers: async () => launchersOf('Q', GEM_READY) })
  try {
    await flushDialog(first)
    assert.deepEqual(modelOptions(first), ['Gemini 4 Argon (High)', 'Gemini 3.8 Flash (Low)'])
  } finally { first.unmount() }
  let release = () => {}
  const held = new Promise(done => { release = done })
  const second = openModelDialog(geminiOn('R', '小武'), { launchers: async () => { await held; return launchersOf('R', GEM_OTHER) } })
  try {
    await flushDialog(second)
    assert.deepEqual(modelOptions(second), [], '還沒讀到：不拿上一位的清單頂替')
    assert.ok(dialogText(second).includes(PENDING_TEXT), '讀到之前寫「正在讀取」')
    assert.doesNotMatch(dialogText(second), /Argon|Flash/)
    release()
    await flushDialog(second)
    assert.deepEqual(modelOptions(second), ['Gemini 5 Neon (Medium)'])
    assert.doesNotMatch(dialogText(second), /Argon|Flash/)
  } finally { second.unmount() }
})
