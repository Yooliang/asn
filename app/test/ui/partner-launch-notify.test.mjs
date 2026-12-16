import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  BACKGROUND_LAUNCH_TIMEOUT_MS,
  backgroundRestoreNoticeText,
  collectLaunchFailures,
  existingPartnerNoticeText,
  findInvisibleLaunchTimeouts,
  firstMessageNotSentNoticeText,
  hasTrustNotice,
  initialMessageDropped,
  launchFailedNoticeText,
  sendFirstMessageOrNotice,
  shouldActOnLaunchTimeout,
  termServiceTrustNoticeText,
} from '../../ui/lib/partner/partner-launch-notify.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { localLaunchRequest } from '../../ui/lib/launch/auto-run.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { createPartnerNoticePoller } from '../../ui/lib/partner/partner-notice.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { memStore } from '../helpers.mjs'

test('背景逾時通知文案', () => {
  const n = backgroundRestoreNoticeText('夥伴-3')
  assert.equal(n.title, '已改為前台顯示')
  assert.match(n.body, /夥伴-3/)
  assert.match(n.body, /信任此資料夾/)
  assert.match(n.body, /記錄檔/)
})

test('遠端啟動失敗通知文案', () => {
  const n = launchFailedNoticeText('小幫手', '工作資料夾不在允許清單')
  assert.equal(n.title, '開新夥伴失敗')
  assert.match(n.body, /小幫手/)
  assert.match(n.body, /不在允許清單/)
})

test('findInvisibleLaunchTimeouts：只挑本機背景且逾時', () => {
  const now = 100_000
  const pOk = { launchDisplay: 'background', node: 'H', launchSince: now - 10_000, trustRestored: false }
  const pLate = { launchDisplay: 'background', node: 'H', launchSince: now - BACKGROUND_LAUNCH_TIMEOUT_MS - 1, trustRestored: false }
  const pFg = { launchDisplay: 'foreground', node: 'H', launchSince: now - 60_000, trustRestored: false }
  const pRemote = { launchDisplay: 'background', node: 'W', launchSince: now - 60_000, trustRestored: false }
  const pending = [pOk, pLate, pFg, pRemote]
  const still = [pOk, pLate, pFg, pRemote]
  const hit = findInvisibleLaunchTimeouts(pending, still, now, 'H')
  assert.deepEqual(hit, [pLate])
})

test('collectLaunchFailures：對照追蹤列的名字', () => {
  const track = [{ id: 'a', name: '夥伴-1', node: 'W' }]
  const fails = collectLaunchFailures([
    { id: 'a', status: 'failed', detail: '逾時' },
    { id: 'b', status: 'ok' },
  ], track)
  assert.deepEqual(fails, [{ id: 'a', name: '夥伴-1', detail: '逾時' }])
})

test('同名夥伴已在跑的通知文案', () => {
  const ok = existingPartnerNoticeText('B4正式')
  assert.equal(ok.title, '夥伴已在跑')
  assert.equal(ok.body, '「B4正式」已經在跑，已切到前景。')
  const bad = existingPartnerNoticeText('B4正式', '找不到這個夥伴的主控台視窗')
  assert.match(bad.body, /沒有另外開新的/)
  assert.match(bad.body, /找不到這個夥伴的主控台視窗/)
})

test('同名夥伴已在跑：填了開場訊息要說沒送出', () => {
  const n = existingPartnerNoticeText('B4正式', '', true)
  assert.match(n.body, /已切到前景/)
  assert.match(n.body, /開場訊息沒有送出/)
  assert.doesNotMatch(existingPartnerNoticeText('B4正式').body, /開場訊息/)
})

test('#884 hasTrustNotice：後端說這位在信任框才算；別的代號、別的名字、空的都不算', () => {
  assert.equal(hasTrustNotice([{ name: '墊底夥伴', code: 'trust' }], '墊底夥伴'), true)
  assert.equal(hasTrustNotice([{ name: '墊底夥伴', code: 'permission' }], '墊底夥伴'), false)
  assert.equal(hasTrustNotice([{ name: '別人', code: 'trust' }], '墊底夥伴'), false)
  assert.equal(hasTrustNotice([], '墊底夥伴'), false)
  assert.equal(hasTrustNotice(null, '墊底夥伴'), false)
  assert.equal(hasTrustNotice([{ name: '', code: 'trust' }], ''), false)
})

test('#884 shouldActOnLaunchTimeout：讀畫面關著照舊切；開著只有信任框代號才切', () => {
  const trust = [{ name: '墊底夥伴', code: 'trust' }]
  assert.equal(shouldActOnLaunchTimeout({ watching: false, alerts: [], name: '墊底夥伴' }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: undefined, alerts: [], name: '墊底夥伴' }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: trust, name: '墊底夥伴' }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [], name: '墊底夥伴' }), false)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: '墊底夥伴', code: 'permission' }], name: '墊底夥伴' }), false)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: trust, name: '別人' }), false)
})

test('#884 shouldActOnLaunchTimeout 逐條：剛開沒輸出（讀畫面在跑、沒有任何提示）不切前台', () => {
  const me = '新夥伴'
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [], name: me }), false)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: undefined, name: me }), false)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: '別人', code: 'trust' }], name: me }), false)
  for (const code of ['permission', 'attention', 'question', 'login', 'usage_limit', 'usage_menu', 'bypass_warning']) {
    assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: me, code }], name: me }), false, code)
  }
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: '別人', code: 'trust' }, { name: me, code: 'attention' }], name: me }), false)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: me, code: 'trust' }], name: me }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: '別人', code: 'permission' }, { name: me, code: 'trust' }], name: me }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: false, alerts: [], name: me }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: false, alerts: [{ name: me, code: 'attention' }], name: me }), true)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts: [{ name: '', code: 'trust' }], name: '' }), false)
})

test('#884 表格：非 Windows 設定頁開著但讀畫面沒在跑（partnerNoticesActive 為 false 或查不到）→ 照舊切前台', () => {
  // list.js 把 partnerNoticesActive 的結果當 watching；不是 true 一律 false，也不會去查 notices
  const asWatching = r => r === true
  const cases = [
    { name: '非 Windows 沒設環境變數（設定頁顯示開）', active: false, alerts: [], want: true },
    { name: '查詢丟錯', active: undefined, alerts: [], want: true },
    { name: 'Windows 預設跑著、沒看到信任框', active: true, alerts: [], want: false },
    { name: 'Windows 預設跑著、看到信任框', active: true, alerts: [{ name: '墊底夥伴', code: 'trust' }], want: true },
    { name: '使用者在設定頁關掉', active: false, alerts: [], want: true },
  ]
  for (const c of cases) {
    assert.equal(shouldActOnLaunchTimeout({ watching: asWatching(c.active), alerts: c.alerts, name: '墊底夥伴' }), c.want, c.name)
  }
})

test('#884 守門：逾時切前台之前一定經過 partnerNoticesActive 與 shouldActOnLaunchTimeout，不看設定頁的值，不另寫文字比對', () => {
  const src = jsSource('ui/pages/list/list.js')
  const at = src.indexOf('findInvisibleLaunchTimeouts(launchPending.value')
  assert.ok(at > 0, '找不到逾時處理')
  const seg = src.slice(at, at + 2200)
  const iW = seg.indexOf('partnerNoticeApi?.partnerNoticesActive()'), iN = seg.indexOf('partnerNoticeApi?.partnerNotices()'), iCheck = seg.indexOf('shouldActOnLaunchTimeout({'), iSet = seg.indexOf('partnerConsoleApi?.partnerConsoleSet')
  assert.ok(iW > 0 && iN > iW && iCheck > iN && iSet > iCheck, '順序：partnerNoticesActive → partnerNotices → shouldActOnLaunchTimeout → 切前台')
  assert.match(seg, /partnerConsoleSet\(\{[^}]*launching: true/, '剛開、還沒有夥伴代號的請求要講明（#2479），沒講的請求不照名字找')
  assert.ok(!seg.includes('bridge.screenWatch'), '不能再用設定頁的值當依據')
  assert.ok(!/do you trust|trust this folder/i.test(seg), '不要在前端寫信任框文字比對')
})

test('#3945 第一句話沒送出要講清楚請自己送，不只寫紀錄', () => {
  const n = firstMessageNotSentNoticeText('墊底夥伴')
  assert.equal(n.title, '第一句話沒有送出')
  assert.match(n.body, /「墊底夥伴」已經開好了，但第一句話沒有送出/)
  assert.match(n.body, /還沒出現在名單上，或同名不只一位/)
  assert.match(n.body, /請打開它的對話，自己再送一次/)
  const failed = firstMessageNotSentNoticeText('墊底夥伴', '連不上後台')
  assert.match(failed.body, /（連不上後台）/)
  assert.match(failed.body, /自己再送一次/)
})

test('#3945 守門：本機第一句話送不出時跳提示，送出失敗也跳，不只寫紀錄', async () => {
  const src = jsSource('ui/pages/list/ads-terms.mjs')
  assert.match(src, /import \{[^}]*sendFirstMessageOrNotice[^}]*\} from '\.\.\/\.\.\/lib\/partner\/partner-launch-notify\.mjs'/, 'ads-terms 要匯入送第一句話的出口')
  const at = src.indexOf('partnerDlg.firstMessage.trim()')
  assert.ok(at > 0, '找不到本機第一句話送出段')
  assert.match(src.slice(at, at + 600), /sendFirstMessageOrNotice\(\{ target, name: first\.name, text: first\.text, send: \(id, text\) => core\.send\(id, text\), show: showLaunchNotice \}\)/)

  const shown = []
  await sendFirstMessageOrNotice({ target: null, name: '墊底夥伴', text: '你好', send: async () => ({ ok: true }), show: n => shown.push(n) })
  assert.equal(shown.length, 1)
  assert.match(shown[0].body, /還沒出現在名單上/)

  const core = new AsnCore({ transport: { send: async () => { throw new Error('network down') } }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  const id = 'T/p_0123456789abcdef0123'
  core.friends.set(id, { id, node: 'T', agent: '墊底夥伴', nick: '墊底夥伴', partnerId: 'p_0123456789abcdef0123' })
  const failed = []
  const r = await sendFirstMessageOrNotice({ target: core.friends.get(id), name: '墊底夥伴', text: '你好', send: (fid, text) => core.send(fid, text), show: n => failed.push(n) })
  assert.equal(r.ok, false, '前提：core.send 失敗回 ok:false、不丟例外')
  assert.equal(failed.length, 1, '回 ok:false 也要跳提示')
  assert.equal(failed[0].title, '第一句話沒有送出')
  assert.match(failed[0].body, /自己再送一次/)

  const okShown = []
  await sendFirstMessageOrNotice({ target: { id }, name: '墊底夥伴', text: '你好', send: async () => ({ ok: true }), show: n => okShown.push(n) })
  assert.deepEqual(okShown, [])
})

test('#4084 沒能改成前台顯示時不宣稱已改，改講卡住了請自己打開終端選', () => {
  const n = backgroundRestoreNoticeText('小乙', false)
  assert.equal(n.title, '背景啟動卡住了')
  assert.doesNotMatch(n.body, /已改為前台顯示/)
  assert.match(n.body, /請到 ASN 打開這個夥伴的終端/)
  assert.match(backgroundRestoreNoticeText('小乙', true).body, /已改為前台顯示/)
  assert.match(backgroundRestoreNoticeText('小乙', true, 'codex').body, /Codex 第一次問是否信任此資料夾/)
  assert.doesNotMatch(backgroundRestoreNoticeText('小乙', true, 'codex').body, /Claude|Yes, I trust/)
})

test('#4084 守門：逾時處理照切換結果挑通知', () => {
  const src = jsSource('ui/pages/list/list.js')
  const at = src.indexOf('findInvisibleLaunchTimeouts(launchPending.value')
  assert.ok(at > 0, '找不到逾時處理')
  assert.match(src.slice(at, at + 2200), /showLaunchNotice\(backgroundRestoreNoticeText\(p\.agent, r\?\.ok === true, p\.launchProfile\)\)/)
})

test('#4084 同名服務夥伴已在跑：照後端的提示講去哪裡看，不說已切到前景', () => {
  const n = existingPartnerNoticeText('小乙', undefined, false, undefined, '在對話裡按「終端」看這位夥伴')
  assert.equal(n.body, '「小乙」已經在跑，沒有另外開新的。在對話裡按「終端」看這位夥伴。')
  assert.match(jsSource('ui/pages/list/ads-terms.mjs'), /existingPartnerNoticeText\(partnerDlg\.name, opened\.reason, initialMessageDropped\(opened, request, partnerDlg\.firstMessage\), opened\.model_note, opened\.hint\)/)
})

test('#4214 同名夥伴已在跑：本機前台限定以外的開法沒把第一句話交給後端，也要說沒送出', () => {
  const claude = { run: 'claude', profile: 'claude' }
  const typed = '幫我看一下進度'
  const bg = localLaunchRequest(claude, { name: '小乙', cwd: 'C:/w', display: 'background', firstMessage: typed, foregroundOnly: false })
  assert.equal(bg.first_message, '')
  assert.equal(initialMessageDropped({ existing: true }, bg, typed), true)
  const fg = localLaunchRequest(claude, { name: '小乙', cwd: 'C:/w', display: 'foreground', firstMessage: typed, foregroundOnly: true })
  assert.equal(fg.first_message, typed)
  assert.equal(initialMessageDropped({ existing: true }, fg, typed), false)
  assert.equal(initialMessageDropped({ existing: true, initial_dropped: true }, fg, typed), true)
  assert.equal(initialMessageDropped({ existing: true }, bg, '  '), false)
  assert.match(existingPartnerNoticeText('小乙', '', initialMessageDropped({ existing: true }, bg, typed)).body, /開場訊息沒有送出/)
  const src = jsSource('ui/pages/list/ads-terms.mjs')
  assert.match(src, /const beforeIds = \[\.\.\.core\.friends\.keys\(\)\]/, '送出前先記下名單上已有的代號')
  const iBefore = src.indexOf('const beforeIds = [...core.friends.keys()]'), iLaunch = src.indexOf('partnerLaunchLocal(request)')
  assert.ok(iBefore > 0 && iLaunch > iBefore, '順序：先記下已有代號，再開新夥伴；挪到開窗之後，新夥伴會被當成舊夥伴漏送第一句話')
  assert.match(src, /resolveNewTyped\(\[\.\.\.core\.friends\.values\(\)\], first\.node, first\.name, beforeIds\)/, '第一句話只送新出現的那位，不送同名舊夥伴')
})

test('#4088 終端服務裡的前台夥伴逾時沒上線也算看不見：挑出來通知，文案不講背景也不講改前台', () => {
  const now = 200_000
  const t0 = now - BACKGROUND_LAUNCH_TIMEOUT_MS - 1
  const term = pendingFriend({ node: 'H', device: '這台', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', inTermService: true, t0 })
  const plain = pendingFriend({ node: 'H', device: '這台', name: '小丙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0 })
  const bg = pendingFriend({ node: 'H', device: '這台', name: '小丁', profileId: 'claude', mode: 'window', launchDisplay: 'background', t0 })
  const termRemote = pendingFriend({ node: 'W', device: '別台', name: '小戊', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', inTermService: true, t0 })
  const termFresh = pendingFriend({ node: 'H', device: '這台', name: '小己', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', inTermService: true, t0: now - 1_000 })
  const termDone = { ...pendingFriend({ node: 'H', device: '這台', name: '小庚', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', inTermService: true, t0 }), trustRestored: true }
  const pending = [term, plain, bg, termRemote, termFresh, termDone]
  assert.deepEqual(findInvisibleLaunchTimeouts(pending, pending, now, 'H'), [term, bg])
  assert.deepEqual(findInvisibleLaunchTimeouts(pending, [plain, bg], now, 'H'), [bg], '已出現在名單上的不再通知')
  const n = termServiceTrustNoticeText('小乙', 'claude')
  assert.equal(n.title, '新夥伴還沒上線')
  assert.match(n.body, /「小乙」開在終端服務裡/)
  assert.match(n.body, /Claude 第一次問「是否信任此資料夾」/)
  assert.match(n.body, /打開這個夥伴的終端/)
  assert.doesNotMatch(n.body, /背景|前台|視窗/)
  const codex = termServiceTrustNoticeText('小乙', 'codex')
  assert.match(codex.body, /Codex 第一次問是否信任此資料夾/)
  assert.doesNotMatch(codex.body, /Claude|Yes, I trust|背景|前台|視窗/)
  for (const profileId of ['pi', '', 'custom']) {
    assert.doesNotMatch(termServiceTrustNoticeText('小乙', profileId).body, /Claude|Codex|Yes, I trust/, profileId)
  }
  const src = jsSource('ui/pages/list/list.js')
  const at = src.indexOf('findInvisibleLaunchTimeouts(launchPending.value')
  assert.ok(at > 0, '找不到逾時處理')
  const seg = src.slice(at, at + 2200)
  assert.match(seg, /launchInTermService === true && p\.launchDisplay !== 'background'\) \{ showLaunchNotice\(termServiceTrustNoticeText\(p\.agent, p\.launchProfile\)\); return \}/, '終端服務前台列只通知、不切主控台')
  const iCheck = seg.indexOf('shouldActOnLaunchTimeout({'), iTerm = seg.indexOf('termServiceTrustNoticeText(p.agent'), iSet = seg.indexOf('partnerConsoleApi?.partnerConsoleSet')
  assert.ok(iCheck > 0 && iTerm > iCheck && iSet > iTerm, '順序：shouldActOnLaunchTimeout → 終端服務只通知 → 切主控台')
  assert.match(seg, /shouldActOnLaunchTimeout\(\{ watching, alerts, name: p\.agent, inTermService: p\.launchInTermService, launchDisplay: p\.launchDisplay \}\)/, '判斷要帶實際去向，讀畫面在跑時不跟信任通知重複')
  const submit = jsSource('ui/pages/list/ads-terms.mjs')
  assert.match(submit, /inTermService: partnerInTermService\.value/, '送出時照實際開法與終端服務狀態記，不看顯示方式反灰')
  assert.doesNotMatch(submit, /inTermService: partnerDisplayDisabled/, '反灰是畫面狀態，不是實際去向')
  assert.match(submit, /if \(typeof opened\?\.in_term_service === 'boolean'\) pend\.launchInTermService = opened\.in_term_service/, '後端回報實際去向就照它改，改用一般終端時清掉')
  assert.match(jsSource('ui/pages/list/partner-dialog.mjs'), /partnerInTermService = computed\(\(\) => launchInTermService\(\{ local: partnerDlg\.node === info\.node, run: dlgAuto\.value\.run, termServerActive: bridge\.termServerActive \}\)\)/, '去向推導要含經 pi 的開法')
})

test('#4088 整合：讀畫面在跑且卡信任框時只有信任通知一則，沒在跑才由逾時補通知', async () => {
  const alerts = [{ name: '小乙', code: 'trust' }]
  const shown = []
  const poller = createPartnerNoticePoller({ fetch: async () => alerts, show: n => shown.push(n), setTimer: () => 0 })
  await poller.tick()
  assert.equal(shown.length, 1)
  assert.match(shown[0].body, /信任這個資料夾/)
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts, name: '小乙', inTermService: true, launchDisplay: 'foreground' }), false, '終端服務前台列不再跳第二則')
  assert.equal(shouldActOnLaunchTimeout({ watching: true, alerts, name: '小乙', inTermService: true, launchDisplay: 'background' }), true, '背景列仍要切前台')
  const quiet = []
  const offPoller = createPartnerNoticePoller({ fetch: async () => [], show: n => quiet.push(n), setTimer: () => 0 })
  await offPoller.tick()
  assert.deepEqual(quiet, [])
  assert.equal(shouldActOnLaunchTimeout({ watching: false, alerts: [], name: '小乙', inTermService: true, launchDisplay: 'foreground' }), true, '讀畫面沒在跑時逾時通知補上')
})
