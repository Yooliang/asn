import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { agentSetupErrorText, KNOWN_PEER_FAILED_TEXT, knownPeerErrorText, plainMessage, renameErrorText } from '../../ui/lib/notice/plain-errors.mjs'
import { TEXT, errorText } from '../../ui/lib/mobile/mobile-known-peers.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(UI + f, 'utf8').replace(/\r\n/g, '\n')
const UI_CODE = fs.readdirSync(UI, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => /\.(?:m?js|html)$/.test(f) && !f.startsWith('vendor/')).sort()
const isTail = (file, tail) => `/${file}`.endsWith(`/${tail}`)
const atTail = tail => UI_CODE.filter(f => isTail(f, tail))

const CATCH_ALLOW = [
  { why: '畫面出來之前就跑的純腳本，那時沒有紀錄出口，讀不到就維持預設外觀', files: { 'skin-boot.js': 2 } },
  { why: '放掉麥克風或播放中的聲音，早就停了也算完成', files: { 'call-session.mjs': 2, 'mic.mjs': 2, 'voice-input.mjs': 1, 'tts-player.mjs': 1 } },
  { why: '本機記住的外觀或清單存取不到就當沒記', files: { 'skin.mjs': 2, 'cloud-memory.mjs': 1 } },
  { why: '叫出視窗、托盤數字、頭像同步這類附帶動作，失敗不擋主流程；要不要補紀錄還沒逐處看（#6848）', files: { 'chat-open.mjs': 5, 'list.js': 2, 'use-devices-voice.mjs': 3, 'startup-prefs.mjs': 2, 'use-tabs-prefs.mjs': 1, 'core-roster.mjs': 1, 'buddy-menu.mjs': 2 } },
  { why: '存檔排隊，前一支失敗由那一支自己丟錯，不擋後一支', files: { 'tauri.mjs': 1 } },
  { why: '輪詢或查詢失敗就等下一次；要不要補紀錄還沒逐處看（#6848）', files: { 'call-poll.mjs': 1, 'ask-session.mjs': 1, 'partner-notice.mjs': 1, 'pane-talk.mjs': 1, 'term-remote.mjs': 3, 'onboard.mjs': 1 } },
]
const catchLimits = Object.assign({}, ...CATCH_ALLOW.map(a => a.files))
const limitOf = (limits, f) => Object.entries(limits).find(([tail]) => isTail(f, tail))?.[1] ?? 0
const overLimit = (counts, limits) => Object.entries(counts).filter(([f, n]) => n > limitOf(limits, f)).map(([f, n]) => `${f} 有 ${n} 處沒註解的空 catch`)

const FIXED_WARN = ['voice-ui.mjs', 'room-hub.mjs', 'mobile-known-peers.mjs', 'agent-install.mjs', 'mobile-remote-view.mjs', 'shot.js', 'onboard.js', 'login.js', 'relogin-flow.mjs', 'askpass.js', 'setup-progress.js', 'toast.js', 'device-rename.mjs', 'term-chat.mjs', 'view-log.mjs', 'groups.mjs', 'login-panel.mjs', 'usage.mjs', 'ui-log.mjs', 'claude-accounts.mjs', 'quota-readers.mjs', 'account-roster.mjs']

export const EMPTY_CATCH = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}|\.catch\(\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/g

test('app/ui 每一支：沒有沒註解的空 catch（要嘛 console.warn，要嘛留一行理由），舊的只准減少', () => {
  assert.ok(UI_CODE.length >= 430, `只掃到 ${UI_CODE.length} 支，app/ui 可能沒掃全`)
  const counts = Object.fromEntries(UI_CODE.map(f => [f, (read(f).match(EMPTY_CATCH) ?? []).length]))
  assert.deepEqual(overLimit(counts, catchLimits), [])
  assert.deepEqual(Object.keys(catchLimits).filter(n => atTail(n).length > 1), [], '放行的檔名不只一支，請在名字前加上資料夾')
  assert.deepEqual(FIXED_WARN.filter(n => n in catchLimits), [], '清理過的檔不能再放行')
  assert.deepEqual(overLimit({ 'a/new.mjs': 1, 'b/old.mjs': 2, 'c/less.mjs': 1 }, { 'old.mjs': 1, 'less.mjs': 2, 'gone.mjs': 1 }), ['a/new.mjs 有 1 處沒註解的空 catch', 'b/old.mjs 有 2 處沒註解的空 catch'])
})

const LIST_PART1 = [
  ['const autostart = reactive', 'export const autoCheck = ref('],
  ['const checkUpdate =', 'setInterval(() => { void refreshReleases(); if (autoCheck.value) void checkUpdate() }, CHECK_MS)'], ['let onSignedIn', 'export const mineViewApi = {'],
  ['const setFrame = async', 'const panelGuide = computed'],
  ['const ttsVoices = ref', 'const accounts = createAccountsUi('],
]
test('list.js 第一批搬過的區段：沒有沒註解的空 catch、畫面不直接放 e.message', () => {
  const s = jsSource('ui/pages/list/list.js')
  for (const [a, b] of LIST_PART1) {
    const i = s.indexOf(a), j = s.indexOf(b, i)
    assert.ok(i >= 0 && j > i, `找不到區段 ${a}`)
    const seg = s.slice(i, j)
    assert.deepEqual(seg.match(EMPTY_CATCH) ?? [], [], `${a} 區段有沒註解的空 catch`)
    assert.doesNotMatch(seg, /(?:=\s*|say\()(?:String\()?e\??\.message/, `${a} 區段直接放 e.message（改走 plainMessage）`)
  }
})

test('空 catch 偵測本身有效：會抓到四種寫法、放行有註解的', () => {
  for (const bad of ['try { a() } catch {}', 'try { a() } catch (e) { }', 'p.catch(() => {})', 'p.catch(e => { })']) assert.equal((bad.match(EMPTY_CATCH) ?? []).length, 1, bad)
  for (const ok of ['try { a() } catch { /* 理由 */ }', 'p.catch(() => { /* 理由 */ })', "try { a() } catch (e) { console.warn('[ASN]', 'x') }"]) assert.equal((ok.match(EMPTY_CATCH) ?? []).length, 0, ok)
})

test('已清理的檔案：console.warn 只記固定文字，不放變數（避免把內容、token 寫進 log）', () => {
  for (const tail of FIXED_WARN) {
    const found = atTail(tail)
    assert.equal(found.length, 1, `${tail} 在 app/ui 要剛好一支，找到：${found.join('、') || '沒有'}`)
    for (const m of read(found[0]).matchAll(/console\.warn\(([^)]*)\)/g)) assert.match(m[1], /^'\[ASN\]', '[^'$]*'$/, `${found[0]}：${m[0]}`)
  }
})

test('畫面文字與搬之前一字不差', () => {
  assert.equal(KNOWN_PEER_FAILED_TEXT, '操作沒有成功，請稍後再試。')
  assert.equal(TEXT.failed, '操作沒有成功，請稍後再試。')
  // 改名失敗：中文說明（≤120 字）原樣、其他說白話
  assert.equal(renameErrorText(new Error('名字太長了')), '名字太長了')
  assert.equal(renameErrorText('登入過期了，請重新登入'), '登入過期了，請重新登入')
  assert.equal(renameErrorText(new Error('HTTP 500 boom')), '操作沒有成功，請稍後再試。')
  assert.equal(renameErrorText(new Error('字'.repeat(121))), '操作沒有成功，請稍後再試。')
  assert.equal(renameErrorText(null), '操作沒有成功，請稍後再試。')
  // 確認／忘記失敗：只有「螢幕鎖」的說明原樣
  assert.equal(knownPeerErrorText(new Error('這支手機沒有設定螢幕鎖，請先設定再操作')), '這支手機沒有設定螢幕鎖，請先設定再操作')
  assert.equal(knownPeerErrorText(new Error('boom')), '操作沒有成功，請稍後再試。')
  assert.equal(knownPeerErrorText(undefined), '操作沒有成功，請稍後再試。')
  // 預設：沒有對照就是原文
  assert.equal(plainMessage(new Error('語音功能沒有回應，請再試一次。')), '語音功能沒有回應，請再試一次。')
})

test('安裝 Claude Code 失敗的畫面文字與搬之前一字不差（字串、Error、空 message 都照舊）', () => {
  assert.equal(agentSetupErrorText('已經在跑了'), '已經在跑了')
  assert.equal(agentSetupErrorText(new Error('沒有網路')), '沒有網路')
  assert.equal(agentSetupErrorText({ message: '' }), '[object Object]')
  assert.equal(agentSetupErrorText(null), 'null')
})

test('mobile-known-peers 照舊匯出同一份轉白話函式', () => {
  assert.equal(errorText, knownPeerErrorText)
})

test('voice-ui 畫面上的錯誤文字走 plain-errors，不直接放 e.message', () => {
  const s = read('lib/voice/voice-ui.mjs')
  assert.equal((s.match(/setNote\(state, plainMessage\(e\), true\)/g) ?? []).length, 2)
})

// ---- ④：onboard／login／relogin-flow ----
test('引導頁與本機重新登入失敗的畫面文字與搬之前一字不差', async () => {
  const { onboardErrorText, reloginErrorText } = await import('../../ui/lib/notice/plain-errors.mjs')
  assert.equal(onboardErrorText(new Error('寫入失敗')), '寫入失敗')
  assert.equal(onboardErrorText('字串'), '字串')
  assert.equal(onboardErrorText(null), 'null')
  assert.equal(onboardErrorText({ message: '' }), '')
  assert.equal(reloginErrorText('已經在跑了'), '已經在跑了')
  assert.equal(reloginErrorText(new Error('沒有網路')), '沒有網路')
  assert.equal(reloginErrorText({ message: '' }), '[object Object]')
  assert.equal(reloginErrorText(null), 'null')
})

test('onboard／login／relogin-flow：不直接 invoke(、錯誤文字走 plain-errors、指令名在出口', () => {
  const ob = read('pages/onboard/onboard.js'), lg = read('pages/login/login.js'), rf = read('lib/account/relogin-flow.mjs')
  for (const [n, s] of [['pages/onboard/onboard.js', ob], ['pages/login/login.js', lg], ['account/relogin-flow.mjs', rf]]) assert.doesNotMatch(s, /(?<![\w.$])invoke\(/, `${n} 還有直接 invoke(`)
  const ex = read('lib/core/tauri.mjs')
  for (const c of ['startup_info', 'quit_app', 'show_main', 'capture_ui_ready', 'take_shot', 'claude_mod_check', 'setup_remote_status', 'setup_remote_request']) assert.ok(ex.includes(`'${c}'`), c)
})

test('重新登入出口：指令名與參數形狀不變', async () => {
  const { makeReloginApi } = await import('../../ui/lib/core/tauri.mjs')
  const calls = []
  const api = makeReloginApi(async (c, a) => { calls.push([c, a]); return null })
  await api.remoteStatus(); await api.remoteRequest('N1'); await api.cliLogin('claude')
  assert.deepEqual(calls, [['setup_remote_status', undefined], ['setup_remote_request', { node: 'N1', mode: 'relogin' }], ['ai_cli_login', { toolId: 'claude' }]])
})

// ---- ⑤：剩下的小檔 ----
test('onboardErrorText 收到 Error 物件要回 e.message，不能變成 "Error: 壞了"', async () => {
  const { onboardErrorText } = await import('../../ui/lib/notice/plain-errors.mjs')
  assert.equal(onboardErrorText(new Error('壞了')), '壞了')
  assert.notEqual(onboardErrorText(new Error('壞了')), 'Error: 壞了')
})

test('用量讀取失敗：畫面只給白話，不含 Rust 原文', async () => {
  const { usageErrorText } = await import('../../ui/lib/notice/plain-errors.mjs')
  for (const e of [new Error('壞了'), '字串', null, { message: '' }]) assert.equal(usageErrorText(e), '暫時讀不到用量，稍後再試一次。')
})

test('小檔的出口：指令名與參數形狀不變', async () => {
  const m = await import('../../ui/lib/core/tauri.mjs')
  const calls = []
  const call = async (c, a) => { calls.push([c, a]); return null }
  await m.makeDeviceNameApi(call).rename(true, 'N', '名'); await m.makeDeviceNameApi(call).rename(false, 'N', '名'); await m.makeDeviceNameApi(call).align()
  await m.makeLogViewApi(call).openUiLog(); await m.makeLogViewApi(call).openMachineLogDir()
  await m.makeGroupActApi(call).act('group_leave', { room: 'R' })
  await m.makeUsageApi(call).summary(-480)
  await m.makeUiLogApi(call).send(['a'])
  assert.deepEqual(calls, [
    ['android_known_rename', { node: 'N', name: '名' }], ['device_rename', { node: 'N', name: '名' }], ['device_name_align', undefined],
    ['open_ui_log', undefined], ['open_machine_log_dir', undefined],
    ['relay_group', { action: 'group_leave', body: { room: 'R' } }],
    ['usage_summary', { tzOffsetMin: -480 }], ['ui_log', { lines: ['a'] }],
  ])
  // 沒有 Tauri 時（node）固定出口物件還在、不會一載入就丟錯
  for (const k of ['askpassApi', 'setupProgressApi', 'toastApi', 'autostartApi']) assert.equal(typeof m[k], 'object', k)
})

test('askpass／setup-progress／toast／login-panel：不直接 invoke(、走具名出口', () => {
  for (const [f, re] of [['pages/askpass/askpass.js', /askpassApi\.answer\(id, payload\)/], ['pages/askpass/askpass.js', /askpassApi\.info\(id\)/], ['pages/setup-progress/setup-progress.js', /setupProgressApi\.snapshot\(\)/], ['pages/setup-progress/setup-progress.js', /setupProgressApi\.cancel\(\)/], ['pages/toast/toast.js', /toastApi\.click\(t\.cid\)/], ['pages/toast/toast.js', /toastApi\.painted\(\)/], ['lib/account/login-panel.mjs', /autostartApi\.get\(\)/]]) {
    const s = read(f)
    assert.doesNotMatch(s, /(?<![\w.$])invoke\(/, `${f} 還有直接 invoke(`)
    assert.match(s, re, f)
  }
})
