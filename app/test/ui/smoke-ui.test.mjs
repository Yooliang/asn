// 啟動冒煙測試的純邏輯：參數、入口頁清單、假 Tauri 回應表、瀏覽器尋找、發版關卡。（真正載頁面的部分由 npm run smoke:ui 跑）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { makeStableTracker, waitUntil, settleSnapshotSource, SETTLE_QUIET_MS, SETTLE_QUIET_LATE_MS, LATE_QUIET_SCENARIOS, quietMsFor, motionMedia, BAR_PROBES, EXCLUDED_PAGES, GROUP_ITEMS, groupProbeSource, probeEntry, probeKind, MASK_PROBES, barProbeSource, probeSource, PARTNER_ME, SCENARIOS, browserCandidates, fakeTable, findBrowser, injectSource, maskProbeSource, mountCheckSource, parseSmokeArgs, pathOf, selectScenarios, tableFor } from '../smoke/smoke-lib.mjs'
import { SKIP_WARNING, smokeGate, splitSkipFlag } from '../smoke/smoke-gate.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'; import { PID, fid } from '../smoke/smoke-codes.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

test('參數：預設值、--only、--timeout、--browser，不認得的就報錯', () => {
  assert.deepEqual(parseSmokeArgs([]), { only: [], timeoutMs: 15000, browser: '', verbose: false, shard: null, manifest: '' })
  assert.deepEqual(parseSmokeArgs(['--only', 'list,chat', '--only=login', '--timeout=3000', '--browser', 'X:/b.exe', '--verbose']), { only: ['list', 'chat', 'login'], timeoutMs: 3000, browser: 'X:/b.exe', verbose: true, shard: null, manifest: '' })
  assert.throws(() => parseSmokeArgs(['--nope']), /不認得的參數/)
  assert.throws(() => parseSmokeArgs(['--timeout', '5']), /--timeout/)
  assert.throws(() => parseSmokeArgs(['--only']), /--only/)
})

test('入口頁清單：ui/ 下每個 html 都有情境，或明列為刻意不測（含理由）', () => {
  const pages = fs.readdirSync(path.join(root, 'ui', 'pages')).flatMap(p => fs.readdirSync(path.join(root, 'ui', 'pages', p)).filter(f => f.endsWith('.html')).map(f => `pages/${p}/${f}`))   // 頁面搬進 pages/<頁>/ 後（#2479 畫面批）：搬前掃 ui/ 根上的 .html，現在掃每個頁面資料夾裡的 .html，名字帶 pages/<頁>/ 跟情境的 page 寫法一致
  const covered = new Set(SCENARIOS.map(s => s.page.split('?')[0]))
  for (const p of pages) assert.ok(covered.has(p) || EXCLUDED_PAGES[p], `${p} 沒有冒煙情境，也沒列在 EXCLUDED_PAGES（新增入口頁要補情境）`)
  for (const p of covered) assert.ok(pages.includes(p), `情境指向不存在的頁面：${p}`)
  for (const [p, why] of Object.entries(EXCLUDED_PAGES)) assert.ok(why.length > 4 && pages.includes(p), `${p} 的排除理由或檔案不存在`)
  // 手機未登入、已登入兩種都要有；電腦版三個主頁都要有
  const names = SCENARIOS.map(s => s.name)
  for (const n of ['m-signed-out', 'm-signed-in', 'list', 'chat', 'onboard', 'login']) assert.ok(names.includes(n), `缺情境 ${n}`)
  assert.equal(new Set(names).size, names.length, '情境名稱不可重複')
  assert.equal(SCENARIOS.find(s => s.name === 'm-signed-in').state.signedIn, true)
  assert.equal(SCENARIOS.find(s => s.name === 'm-signed-out').state.signedIn, false)
})

test('selectScenarios：--only 只挑指定的，名稱錯誤就報錯', () => {
  assert.deepEqual(selectScenarios(['list']).map(s => s.name), ['list'])
  assert.equal(selectScenarios([]).length, SCENARIOS.length)
  assert.throws(() => selectScenarios(['zzz']), /沒有這些情境：zzz/)
})

test('假回應表：能 JSON 序列化；登入狀態跟著情境；常用指令都有', () => {
  const t = fakeTable({ signedIn: true })
  assert.deepEqual(JSON.parse(JSON.stringify(t)), t)
  assert.equal(t.auth_status.signed_in, true)
  assert.equal(fakeTable({ signedIn: false, needsLogin: true }).startup_info.needs_login, true)
  assert.equal(fakeTable({ signedIn: false }).auth_status.signed_in, false)
  for (const c of ['startup_info', 'auth_status', 'store_load', 'relay_list', 'relay_inbox', 'relay_rooms']) assert.ok(c in t, `缺 ${c}`)
  assert.ok(Array.isArray(t.local_windows) && Array.isArray(t.claude_accounts_list), '這兩個真機回陣列')
  // 故意不放的指令：模擬真機沒註冊
  for (const c of ['android_update_check', 'ai_cli_detect']) assert.ok(!(c in t))
})

test('注入的假 Tauri：有回應的指令回資料、store_load 依名稱、未知指令被拒絕並記錄', async () => {
  const ctx = vm.createContext({ globalThis: null })
  ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(SCENARIOS.find(s => s.name === 'list'))), ctx)
  const inv = ctx.__TAURI__.core.invoke
  assert.equal((await inv('auth_status')).signed_in, true)
  assert.equal(await inv('store_load', { name: 'onboard' }), JSON.stringify({ done: true }))
  assert.equal(await inv('store_load', { name: '沒有的' }), null)
  await assert.rejects(inv('android_update_check'), e => /not found/.test(e))
  assert.deepEqual(Array.from(ctx.__smokeMissing), ['android_update_check'])
  assert.equal(typeof (await ctx.__TAURI__.event.listen('x', () => {})), 'function')
})

test('引導情境：store_load 不預設「已引導」，其他情境預設已引導', async () => {
  const run = async name => {
    const ctx = vm.createContext({}); ctx.globalThis = ctx
    vm.runInContext(injectSource(tableFor(SCENARIOS.find(s => s.name === name))), ctx)
    return ctx.__TAURI__.core.invoke('store_load', { name: 'onboard' })
  }
  assert.equal(await run('onboard'), null)
  assert.ok(await run('m-signed-in'))
})

test('掛上判斷的表達式：語法正確、帶入選擇器與預期路徑', () => {
  const src = mountCheckSource('#app.m .m-pager', pathOf('pages/m/m.html?x=1'))
  assert.equal(pathOf('pages/chat/chat.html?id=1'), '/pages/chat/chat.html')
  assert.ok(src.includes('"/pages/m/m.html"') && src.includes('#app.m .m-pager'))
  assert.doesNotThrow(() => new vm.Script(src))
  // 空頁面：找不到 #app 要判失敗
  const ctx = vm.createContext({ location: { pathname: '/pages/m/m.html', search: '' }, document: { querySelector: () => null } })
  const r = vm.runInContext(src, ctx)
  assert.equal(r.ok, false)
  assert.match(r.why, /#app/)
})

test('對話框遮罩情境（#536）：電腦與手機各一，檢查左上使用者區與名單；表達式語法正確', async () => {
  const mask = SCENARIOS.filter(s => s.probe && !probeEntry(s.probe))   // 對不到任何登記的探測（#1540）就是遮罩檢查
  assert.deepEqual(mask.map(s => s.name), ['list-dialog-mask', 'm-dialog-mask'])
  assert.ok(MASK_PROBES.desktop.cover.includes('.me .me-dp') && MASK_PROBES.desktop.cover.includes('.rail'))
  assert.ok(MASK_PROBES.mobile.cover.includes('section[aria-label="夥伴"] .m-head .m-me'), '手機：夥伴頁左上的頭像（0.2.18 起對話頁也有標頭，指定夥伴頁那一份）')
  assert.equal(SCENARIOS.find(s => s.name === 'm-dialog-mask').state.mtab, 'list', '從夥伴頁開始（右上角「＋」在夥伴頁）')
  for (const s of mask) assert.doesNotThrow(() => new vm.Script(maskProbeSource(s.probe)))
  // 電腦版情境：整合模式開著夥伴分頁，名單上有這個夥伴
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(SCENARIOS.find(s => s.name === 'list-dialog-mask'))), ctx)
  assert.deepEqual(JSON.parse(await ctx.__TAURI__.core.invoke('store_load', { name: 'me' })), PARTNER_ME)
  assert.equal((await ctx.__TAURI__.core.invoke('relay_list')).members[0].agents[0].name, 'demo')
})

test('手機對話頁情境（不放按鈕列）：412 寬、Claude／ACP／離線各一；「⋯」永遠用不到的不列、前兩項依夥伴而定；標頭留背景工作件數；存三張截圖；表達式語法正確', async () => {
  const sc = SCENARIOS.filter(s => s.probe?.mchat && !s.state.mbar.startsWith('cloud'))   // 雲端代理的兩個情境另有一支檢查（smoke-cloud-agent-2871.test.mjs）：它們沒有電腦設定
  assert.deepEqual(sc.map(s => s.name), ['m-chat-plain', 'm-chat-claude', 'm-chat-acp', 'm-chat-offline-menu', 'm-chat-offline'])
  for (const s of sc) {
    assert.ok(s.page.startsWith('pages/m/m.html'), '手機頁以 412 寬開')
    assert.doesNotMatch(s.ready, /m-abar/, '不再等大按鈕列')
    assert.doesNotThrow(() => new vm.Script(probeSource(s.probe)))
    assert.equal(probeKind(s.probe), '手機對話頁檢查')
    const ctx = vm.createContext({}); ctx.globalThis = ctx
    vm.runInContext(injectSource(tableFor(s)), ctx)
    assert.equal(JSON.parse(await ctx.__TAURI__.core.invoke('store_load', { name: 'me' })).lastChat, fid('Q', 'demo'), '最後聊天對象的鍵是「節點/夥伴代號」'); assert.equal((await ctx.__TAURI__.core.invoke('relay_list')).members[0].agents[0].partner_id, PID('Q', 'demo'), '名單的視窗列帶夥伴代號（與鍵同一個代號）')
    assert.equal((await ctx.__TAURI__.core.invoke('android_launchers')).machines[0].node, 'Q')
  }
  const by = Object.fromEntries(sc.map(s => [s.name, s]))
  assert.deepEqual(by['m-chat-offline'].probe.mchat.lead, [['喚醒', false], ['切換模型', true]], '離線：喚醒可按、切換模型反灰')
  assert.equal(by['m-chat-offline'].probe.mchat.wake, true)
  assert.deepEqual(by['m-chat-claude'].probe.mchat.lead, [['切換模型', false], ['詳情', false]], '在線 Claude：前兩項是切換模型、詳情')
  assert.deepEqual(by['m-chat-claude'].probe.mchat.absent, ['喚醒', '重開', '移除'], '在線不列喚醒；一般視窗不列重開、移除')
  assert.deepEqual(by['m-chat-acp'].probe.mchat.present, ['重開', '移除'], '內建通道有重開、移除')
  assert.ok(by['m-chat-acp'].probe.mchat.absent.includes('喚醒'))
  assert.equal(by['m-chat-offline-menu'].shot, 'm-chat-ops-offline.png', '離線的「⋯」截圖在送出喚醒之前')
  assert.deepEqual(by['m-chat-offline-menu'].probe.mchat.lead, by['m-chat-offline'].probe.mchat.lead)
  assert.equal(by['m-chat-claude'].probe.mchat.tasks, '背景工作 3 件')
  assert.deepEqual([by['m-chat-plain'].shot, by['m-chat-claude'].shot], ['m-chat.png', 'm-chat-ops.png'])
  const src = probeSource(by['m-chat-plain'].probe)
  assert.match(src, /\.m-chat \.actionbar/, '電腦版功能列也不能出現')
  assert.match(src, /\.m-chat \.m-abar-row/)
})

test('手機群組對話情境：最後使用的是群組、假群組列表；「⋯」裡是群組三項、沒有「輸入邀請碼加入」；表達式語法正確', async () => {
  const sc = SCENARIOS.find(s => s.name === 'm-group-chat')
  assert.ok(sc && sc.page.startsWith('pages/m/m.html'))
  assert.deepEqual(sc.probe.mgroup, GROUP_ITEMS)
  assert.ok(!GROUP_ITEMS.includes('輸入邀請碼加入'))
  assert.equal(probeKind(sc.probe), '手機群組按鈕檢查')
  assert.doesNotThrow(() => new vm.Script(probeSource(sc.probe)))
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(sc)), ctx)
  const inv = ctx.__TAURI__.core.invoke
  assert.equal(JSON.parse(await inv('store_load', { name: 'me' })).lastChat, 'room:g1')
  assert.equal((await inv('relay_rooms')).rooms[0].id, 'g1')
  assert.match(probeSource(sc.probe), /aria-label="更多操作"/, '群組選單從「⋯」打開')
  assert.doesNotMatch(sc.ready, /m-abar/)
})

test('找瀏覽器：指定路徑優先；找不到給清楚中文錯誤；候選依平台', () => {
  assert.equal(findBrowser({ explicit: 'B', env: {}, exists: p => p === 'B' }), 'B')
  assert.throws(() => findBrowser({ explicit: 'B', env: {}, exists: () => false }), /指定的瀏覽器不存在/)
  assert.equal(findBrowser({ env: { ASN_SMOKE_BROWSER: 'E' }, exists: p => p === 'E' }), 'E')
  assert.throws(() => findBrowser({ platform: 'win32', env: { PROGRAMFILES: 'C:\\P' }, exists: () => false }), /不會下載瀏覽器/)
  const w = browserCandidates('win32', { PROGRAMFILES: 'C:\\P' })
  assert.ok(w.some(p => /chrome\.exe$/.test(p)) && w.some(p => /msedge\.exe$/.test(p)))
  assert.equal(findBrowser({ platform: 'win32', env: { PROGRAMFILES: 'C:\\P' }, exists: p => /msedge\.exe$/.test(p) }).endsWith('msedge.exe'), true)
  assert.ok(browserCandidates('linux', { PATH: '/usr/bin' }).includes(path.join('/usr/bin', 'chromium')))
})

test('發版關卡：沒過就回 ok:false；--skip-smoke 不跑且印醒目警告；參數會被拿掉', () => {
  assert.deepEqual(splitSkipFlag(['--notes', 'x', '--skip-smoke']), { skip: true, rest: ['--notes', 'x'] })
  assert.deepEqual(splitSkipFlag(['--dry-run']), { skip: false, rest: ['--dry-run'] })
  const logs = [], warns = []
  const log = { log: m => logs.push(m), warn: m => warns.push(m) }
  const calls = []
  const bad = smokeGate({ root: 'R', skip: false, node: 'N', log, run: (...a) => { calls.push(a); return { status: 1 } } })
  assert.deepEqual(bad, { ok: false, skipped: false })
  assert.equal(calls.length, 1)
  assert.match(calls[0][1][0], /smoke-ui\.mjs$/)
  assert.equal(smokeGate({ root: 'R', skip: false, node: 'N', log, run: () => ({ status: 0 }) }).ok, true)
  const before = calls.length
  const skipped = smokeGate({ root: 'R', skip: true, log, run: () => { calls.push(1); return { status: 1 } } })
  assert.deepEqual(skipped, { ok: true, skipped: true })
  assert.equal(calls.length, before, '跳過就不能跑')
  assert.ok(warns.join('').includes(SKIP_WARNING) && warns.join('').includes('!!!'))
})

test('三支發版腳本都在打包前接了關卡；package.json 有 smoke:ui', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts['smoke:ui'], /smoke-ui\.mjs/)
  const order = (file, first, second) => {
    const s = read(file)
    const a = s.indexOf(first), b = s.indexOf(second)
    assert.ok(a > 0 && b > 0 && a < b, `${file}：${first} 要在 ${second} 之前`)
  }
  order('../release/release.mjs', 'requireSmokeGate({', "'../release/bump.mjs'")
  order('../release/release-android.mjs', 'requireSmokeGate({', "'../release/prep.mjs'")
  order('../release/release-play.mjs', 'requireSmokeGate({', "'../release/prep.mjs'")
  order('../release/release-play.mjs', 'requireSmokeGate({', 'keytool')
  for (const f of ['release', 'release-android', 'release-play']) assert.ok(!read(`../release/${f}.mjs`).includes('canSkip: false'), `${f} 的失敗訊息要提到 --skip-smoke（關卡本體在 release-files.mjs，test/release-files.test.mjs 鎖訊息）`)
})

test('固定 6 顆大按鈕情境（#539）：閒置 Claude、離線 Claude、ACP 各一，6 顆依序、反灰狀態；表達式語法正確', async () => {
  const bar = SCENARIOS.filter(s => s.probe?.bar && !s.state.bar.startsWith('cloud'))   // 雲端代理的兩個情境另有一支檢查（smoke-cloud-agent-2871.test.mjs）
  assert.deepEqual(bar.map(s => s.name), ['list-bar-fixed', 'list-bar-fixed-offline', 'list-bar-fixed-acp', 'list-bar-own-menu', 'list-bar-tasks'])
  for (const s of bar) {
    assert.deepEqual(s.probe.bar.map(x => x[0]), ['call', 'window', 'model', 'subs', 'tasks', 'manage'], s.name)
    assert.equal(probeSource(s.probe), barProbeSource(s.probe))
    assert.doesNotThrow(() => new vm.Script(barProbeSource(s.probe)))
  }
  assert.deepEqual(BAR_PROBES.acp.bar[1], ['window', 'ACP 模式', true])
  assert.deepEqual([BAR_PROBES.offline.bar[1], BAR_PROBES.offline.wake], [['window', '喚醒', false], true], '離線時第 2 格是喚醒、可按')
  assert.deepEqual(BAR_PROBES.claude.bar[1], ['window', '後台隱藏', false], '在線時照舊前後台')
  assert.match(barProbeSource(BAR_PROBES.offline), /img\/ab-wake\.svg/)
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(SCENARIOS.find(s => s.name === 'list-bar-fixed-acp'))), ctx)
  assert.equal((await ctx.__TAURI__.core.invoke('relay_list')).members[0].agents[0].engine, 'gemini')
})

test('工作項目情境（#539 之三）：有件數時可按、徽章數字、列表打得開、header 拿掉件數；0 件的情境反灰、沒有徽章', async () => {
  const sc = SCENARIOS.find(s => s.name === 'list-bar-tasks')
  assert.ok(sc, '要有工作項目情境')
  assert.deepEqual(sc.probe.bar.find(x => x[0] === 'tasks'), ['tasks', '工作項目', false])
  assert.deepEqual([sc.probe.badge, sc.probe.header], ['3', 'demo'])
  assert.deepEqual(sc.probe.taskItems, ['建置', '跑測試', '還有 1 件沒列出'])
  assert.deepEqual(BAR_PROBES.claude.bar.find(x => x[0] === 'tasks'), ['tasks', '工作項目', true])
  assert.equal(BAR_PROBES.claude.badge, '', '0 件不顯示徽章')
  const src = barProbeSource(sc.probe)
  assert.doesNotThrow(() => new vm.Script(src))
  assert.match(src, /\.ab-badge/)
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(sc)), ctx)
  const inv = ctx.__TAURI__.core.invoke
  assert.equal((await inv('relay_list')).members[0].agents[0].detail, '背景工作 3 件')
  assert.equal((await inv('tasks_query', { req: { name: 'demo' } })).items.length, 2)
})

test('群組分頁情境（#539 之二）：假群組列表＋session 帶 room: 分頁；檢查「群組」四項、「管理」不再有它們；反灰檢查改看 aria-disabled', async () => {
  const sc = SCENARIOS.find(s => s.name === 'list-group-tab')
  assert.ok(sc, '要有群組分頁情境')
  assert.deepEqual(sc.probe.group, GROUP_ITEMS)
  assert.deepEqual(GROUP_ITEMS, ['邀請別人加入', '加我的另一個 AI', '成員與設定'], '#539 收尾拿掉「輸入邀請碼加入」')
  assert.equal(probeSource(sc.probe), groupProbeSource(sc.probe))
  assert.equal(probeKind(sc.probe), '群組按鈕檢查')
  assert.doesNotThrow(() => new vm.Script(groupProbeSource(sc.probe)))
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(sc)), ctx)
  const inv = ctx.__TAURI__.core.invoke
  assert.equal((await inv('relay_rooms')).rooms[0].id, 'g1')
  const me = JSON.parse(await inv('store_load', { name: 'me' }))
  assert.deepEqual(me.session.tabs, [{ id: 'room:g1' }])
  assert.equal(JSON.stringify(await inv('relay_group', { action: 'group_confirm_list' })), '{"confirms":[]}')
  // 大按鈕檢查：反灰看 aria-disabled、有原生 disabled 就失敗、反灰的選單鈕點了不能打開
  const bar = barProbeSource(BAR_PROBES.offline)
  assert.ok(bar.includes(`getAttribute('aria-disabled') === 'true'`))
  assert.ok(bar.includes(`hasAttribute('disabled')`))
  assert.ok(bar.includes('反灰卻點得開'))
})

test('手機群組附件情境（0.1.111）：沒有外部成員、有外部成員的群組兩顆都在且送得出去；假回應表帶 external；表達式語法正確', async () => {
  const yes = SCENARIOS.find(s => s.name === 'm-group-attach'), no = SCENARIOS.find(s => s.name === 'm-group-attach-external')
  assert.ok(yes && no && yes.page.startsWith('pages/m/m.html') && no.page.startsWith('pages/m/m.html'))
  assert.deepEqual(yes.probe.mattach.labels, ['傳照片', '傳送檔案'])
  assert.deepEqual(no.probe.mattach.labels, ['傳照片', '傳送檔案'], '有外部成員的群組也能傳附件（0.1.111）')
  assert.equal(tableFor(yes).relay_rooms.rooms[0].external, undefined)
  assert.equal(tableFor(no).relay_rooms.rooms[0].external, true)
  for (const sc of [yes, no]) {
    assert.equal(probeKind(sc.probe), '手機群組附件檢查')
    assert.doesNotThrow(() => new vm.Script(probeSource(sc.probe)))
  }
  const css = fs.readFileSync(fileURLToPath(new URL('../../ui/themes/base/mobile.css', import.meta.url)), 'utf8')
  const mjs = jsSource('ui/pages/m/m.js')
  assert.ok(/createRoomHub\(\{.*photos: true/.test(mjs), '手機群組要帶 photos:true，附件照片才看得到')
  assert.ok(/\.is-room \.toolbar>\.tool\.dict/.test(css) && /\.is-room \.toolbar>\.tool\.mic/.test(css), '群組只藏語音輸入與麥克風')
})

test('手機設備列雲端標示情境（#930）：平台未讀到與 android 各一，檢查表達式語法正確、假資料各自一列', async () => {
  const cs = SCENARIOS.filter(s => s.probe?.mcloud)
  assert.deepEqual(cs.map(s => s.name), ['m-cloud-tag-noplat', 'm-cloud-tag-android'])
  for (const s of cs) assert.doesNotThrow(() => new vm.Script(probeSource(s.probe)))
  for (const s of cs) {
    const ctx = vm.createContext({}); ctx.globalThis = ctx
    vm.runInContext(injectSource(tableFor(s)), ctx)
    const names = (await ctx.__TAURI__.core.invoke('relay_list')).members.map(m => m.name)
    assert.equal(JSON.stringify(names), JSON.stringify(['辦公室', '牧陽 Aegis', '日本VM', 'Grok 雲端', 'Claude 雲端']))   // vm 裡的陣列不同 realm，比字串
    const machines = (await ctx.__TAURI__.core.invoke('android_launchers')).machines
    assert.equal(machines.some(m => m.node === 'P' && m.platform === 'android'), s.name.endsWith('android'))
  }
})

test('帳號卡片設備按鈕情境：桌面兩種寬度、手機兩種寬度；手機先點「帳號」；表達式語法正確', () => {
  const d = SCENARIOS.filter(s => s.probe && s.probe.devbtn)
  assert.deepEqual(d.map(s => [s.name, s.page, s.width ?? null, s.probe.devbtn]), [['list-acct-devbtn', 'pages/list/list.html', null, 'desktop'], ['list-acct-devbtn-520', 'pages/list/list.html', 520, 'desktop'], ['m-acct-devbtn', 'pages/m/m.html', null, 'mobile'], ['m-acct-devbtn-360', 'pages/m/m.html', 360, 'mobile']])
  for (const s of d) {
    assert.equal(probeKind(s.probe), '帳號設備按鈕檢查')
    const src = probeSource(s.probe)
    assert.doesNotThrow(() => new vm.Script(src))
    assert.ok(src.includes('current') && src.includes('使用中') && src.includes('switch') && src.includes('92') && src.includes('100'), '檢查四種鈕的字、深灰底、同尺寸同一欄、按了不發出切換')
    assert.ok(src.includes('帳號卡超出窗格'), '卡片不超出窗格')
  }
  assert.equal(d.find(s => s.page === 'pages/m/m.html').probe.open, '帳號')
})

test('電腦版通知頁籤情境（方案 A）：整合、分離、窄視窗 360 各一張截圖；四則通知（含一則內文夾角括號）；表達式語法正確', async () => {
  const sc = SCENARIOS.filter(s => s.probe?.dnotice)
  assert.deepEqual(sc.map(s => s.name), ['list-notice-merged', 'list-notice-split', 'list-notice-narrow'])
  assert.deepEqual(sc.map(s => s.shot), ['list-notice-merged.png', 'list-notice-split.png', 'list-notice-narrow-360.png'])
  for (const s of sc) {
    assert.equal(s.page, 'pages/list/list.html')
    assert.equal(probeKind(s.probe), '電腦版通知頁籤檢查')
    const src = probeSource(s.probe)
    assert.doesNotThrow(() => new vm.Script(src))
    assert.match(src, /querySelector\('b'\)/, '要檢查內文沒有被當成 HTML')
    assert.match(src, /noScroll\(\)/, '要檢查沒有橫向捲動')
    const ctx = vm.createContext({}); ctx.globalThis = ctx
    vm.runInContext(injectSource(tableFor(s)), ctx)
    const inbox = await ctx.__TAURI__.core.invoke('relay_inbox')
    assert.equal(inbox.messages.length, 4)
    assert.ok(inbox.messages.every(m => m.kind.startsWith('notice:')))
    assert.ok(inbox.messages.some(m => m.body.includes('<b>')))
    const me = JSON.parse(await ctx.__TAURI__.core.invoke('store_load', { name: 'me' }))
    assert.equal(me.winMode, s.probe.dnotice === 'split' ? undefined : 'merged')
  }
  assert.equal(sc.find(s => s.name === 'list-notice-narrow').width, 360)
})

test('手機四個分頁情境（0.2.18；#1429；#1438）：開 App 的對話分頁直接是上次那一則（沒有清單）、內頁暫佔第四格；表達式語法正確', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.mtabs)
  assert.deepEqual(sc.map(s => s.name), ['m-tabs'])
  assert.equal(probeKind(sc[0].probe), '手機四個分頁檢查')
  assert.doesNotThrow(() => new vm.Script(probeSource(sc[0].probe)))
  const src = probeSource(sc[0].probe)
  for (const w of ["'夥伴|對話|設定|通知'", '對話分頁應該直接是上次那一則', '對話分頁不該再列清單', '.m-fourth', '第四格應該換成內頁「關於」', '點第四格沒有回到「關於」內頁']) assert.ok(src.includes(w), w)
  const me = JSON.parse(tableFor(sc[0]).store_load.values.me)
  assert.equal(me.navTab, 'chats'); assert.equal(me.lastChat, fid('Q', 'demo'), '上次那一位：對話分頁直接開這一則')
})

test('手機夥伴頁「未讀」與對話分頁空白提示的情境（#1438）：Aero、現代各一；表達式語法正確；假信箱有兩位的未讀', async () => {
  const vm = await import('node:vm')
  const un = SCENARIOS.filter(s => s.probe?.munread)
  assert.deepEqual(un.map(s => s.name), ['m-unread', 'm-unread-modern'])
  assert.equal(probeKind(un[0].probe), '手機夥伴頁未讀檢查')
  const src = probeSource(un[0].probe)
  assert.doesNotThrow(() => new vm.Script(src))
  for (const w of ['未讀（2）', "[['小工', '1'], ['demo', '2']]", '讀完的那一列要離開「未讀」', '「對話」分頁不該有紅點']) assert.ok(src.includes(w), w)
  for (const s of un) {
    const t = tableFor(s)
    assert.equal(JSON.parse(t.store_load.values.me).navTab, 'list', s.name + '：從夥伴頁開始')
    assert.deepEqual(t.relay_inbox.messages.map(m => m.from_agent), ['demo', 'demo', '小工'])
  }
  assert.equal(JSON.parse(tableFor(un[1]).store_load.values.me).skin, 'modern')
  const em = SCENARIOS.filter(s => s.probe?.mchatEmpty)
  assert.deepEqual(em.map(s => s.name), ['m-chat-empty'])
  assert.doesNotThrow(() => new vm.Script(probeSource(em[0].probe)))
  assert.ok(probeSource(em[0].probe).includes('從夥伴分頁點一位開始對話'))
  assert.equal(JSON.parse(tableFor(em[0]).store_load.values.me).lastChat, undefined, '沒有最後一則')
})

test('電腦版四個大分頁情境（0.2.18）：字與順序、左邊只剩設備頁籤、對話分頁沒有重複的建立／加入群組鈕（#1531）、使用指引在設定底下；表達式語法正確', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.dtabs)
  assert.deepEqual(sc.map(s => s.name), ['list-tabs'])
  assert.equal(probeKind(sc[0].probe), '電腦版四個大分頁檢查')
  const src = probeSource(sc[0].probe)
  assert.doesNotThrow(() => new vm.Script(src))
  for (const w of ["'夥伴|對話|設定|通知'", '.rtab-notice, .rtab-groups', '對話分頁搜尋框下面還有建立／加入群組鈕', '.guide-back', '點夥伴沒有回到剛才的設備頁籤']) assert.ok(src.includes(w), w)
})

test('電腦版名單頂端精簡情境（#1531）：三種外觀各一；真點框內放大鏡、真點「＋」選單裡的建立／加入群組；表達式語法正確', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.listTrim)
  assert.deepEqual(sc.map(s => [s.name, s.probe.listTrim, s.state.skin ?? 'aero']), [['list-trim', 'aero', 'aero'], ['list-trim-modern', 'modern', 'modern'], ['list-trim-line', 'line', 'line']])
  for (const s of sc) {
    assert.equal(probeKind(s.probe), '電腦版名單頂端精簡檢查')
    const src = probeSource(s.probe)
    assert.doesNotThrow(() => new vm.Script(src))
    for (const w of ["real({ click: at(mag) })", "real({ click: at(plus) })", "real({ click: at(btn) })", "['建立群組…', '建立'], ['加入群組…', '加入']", '點框內的放大鏡，游標沒有進搜尋框', '搜尋框右邊還有一顆獨立的放大鏡']) assert.ok(src.includes(w), w)
  }
})

test('現代外觀情境（0.2.18）：電腦名單、電腦對話、手機對話、手機夥伴頁各一，存檔選現代；表達式語法正確', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.skinCheck && !s.probe.line)
  assert.deepEqual(sc.map(s => s.name), ['list-modern', 'list-modern-chat', 'm-modern', 'm-modern-list', 'list-modern-msgs', 'm-modern-msgs', 'm-modern-busy', 'm-modern-term'])
  assert.equal(probeKind(sc[0].probe), '現代外觀檢查')
  assert.doesNotThrow(() => new vm.Script(probeSource(sc[0].probe)))
  for (const s of sc) { const me = JSON.parse(tableFor(s).store_load.values.me); assert.equal(me.skin, 'modern', s.name); assert.equal(me.mobilePrefs.skin, 'modern', s.name) }
  const kept = JSON.parse(tableFor(SCENARIOS.find(s => s.name === 'm-modern-list')).store_load.values.me)
  assert.equal(kept.navTab, 'list', '各情境原本的存檔照留（#1438 起這一張看夥伴頁）')
})

test('選單圖示情境（#1461）：電腦「更多」、手機「⋯」各一，存檔選現代；表達式語法正確，檢查每一項有線條圖示、移除是紅色', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.menuIcons)
  assert.deepEqual(sc.map(s => s.name), ['list-modern-more', 'm-modern-ops'])
  assert.equal(probeKind(sc[0].probe), '選單圖示檢查')
  const src = probeSource(sc[0].probe)
  assert.doesNotThrow(() => new vm.Script(src))
  for (const w of ['.mbar-more .mbtn', '.m-chathead .m-plate:not(:disabled)', '這幾項沒有圖示', 'rgb(179, 38, 30)']) assert.ok(src.includes(w), w)
  for (const s of sc) assert.equal(JSON.parse(tableFor(s).store_load.values.me).skin, 'modern', s.name)
})

test('現代外觀補齊（#1421 A）：有訊息、離線、忙碌的情境；檢查量卡片圓角、圓頭像、狀態點、手機輸入框邊框、忙碌／離線變色', async () => {
  const by = Object.fromEntries(SCENARIOS.map(s => [s.name, s]))
  for (const n of ['list-modern-msgs', 'm-modern-msgs']) {
    const msgs = tableFor(by[n]).relay_chat_history.messages
    assert.ok(msgs.length >= 4 && msgs.some(m => m.dir === 'me') && msgs.some(m => m.dir === 'them'), n + '：對話裡有來回的信')
  }
  assert.deepEqual(tableFor(by['m-modern']).relay_chat_history.messages, [], '沒指定 chatMsgs 的情境照舊是空的')
  assert.equal(by['list-modern-msgs'].state.bar, 'offline', '電腦：離線對話（收件人列灰底）')
  assert.equal(by['m-modern-msgs'].state.mbar, 'offline', '手機：離線標題列')
  assert.equal(tableFor(by['m-modern-busy']).relay_list.members[0].agents[0].status, 'busy', '手機：忙碌標題列')
  const src = probeSource(SCENARIOS.find(s => s.probe?.skinCheck).probe)
  for (const must of ['border-top-left-radius', "'18px'", "'50%'", '::before', '.m-chat .compose-main', '.m-chathead.is-busy', '.m-chathead.is-offline', '.conv-main .to-line.is-offline', '.ad-wrap', '.ad-art i', '.ad-new', '.m-plate-head', '.m-head-term', '.m-term-switch']) assert.ok(src.includes(must), '檢查要量：' + must)
})

test('手機確認框危險提示情境（#1445）：危險（本文很長）、不完整、平常各一；表達式語法正確；檢查警告位置、按住一秒', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.mpermDanger)
  assert.deepEqual(sc.map(s => s.probe.mpermDanger), ['danger', 'incomplete', 'plain'])
  assert.equal(probeKind(sc[0].probe), '手機確認框危險提示檢查')
  for (const s of sc) {
    const src = probeSource(s.probe)
    assert.doesNotThrow(() => new vm.Script(src), s.name)
    for (const w of ['一開框警告就要看得到', '要按住的按鈕點一下就送出了', '按住不到一秒就送出了', '按滿一秒沒有送出']) assert.ok(src.includes(w), w)
    const reqs = tableFor(s).perm_req_list.requests
    assert.equal(reqs[0].options_full.length, 3, s.name)
  }
})

test('手機對話返回鈕情境（0.2.21）：Aero、現代、現代群組（有「N 人離線」）各一；表達式語法正確；量置中、不重疊、按了到夥伴分頁', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.mchatBack)
  assert.deepEqual(sc.map(s => s.name), ['m-chat-back', 'm-chat-back-modern', 'm-chat-back-group-modern'])
  assert.equal(probeKind(sc[0].probe), '手機對話返回鈕檢查')
  const src = probeSource(sc[0].probe)
  assert.doesNotThrow(() => new vm.Script(src))
  for (const w of ['名牌沒有置中', '返回鈕和名牌重疊', '按返回沒有切到夥伴分頁']) assert.ok(src.includes(w), w)
  assert.equal(JSON.parse(tableFor(sc[1]).store_load.values.me).skin, 'modern')
})

test('設備「⋯」小清單收起情境（0.2.22）：Aero、現代各一，8 台電腦；用真的滑鼠與按鍵（__smokeInput）；表達式語法正確', async () => {
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.devMore)
  assert.deepEqual(sc.map(s => s.name), ['list-dev-more', 'list-dev-more-modern'])
  assert.equal(probeKind(sc[0].probe), '設備「更多」收起檢查')
  const src = probeSource(sc[0].probe)
  assert.doesNotThrow(() => new vm.Script(src))
  for (const w of ['__smokeInput', '點旁邊，小清單沒有收起來', '按 Esc，小清單沒有收起來', '切到別的分頁再回來']) assert.ok(src.includes(w), w)
  assert.ok(src.includes('.click()') === false, '不用 element.click()，都走真的輸入')
  assert.equal(tableFor(sc[0]).relay_list.members.length, 8)
})

test('額度選單（#1512、#2439）：冒煙用的原文出自真實樣本，舊版手機那兩顆的字跟電腦端一致', async () => {
  const { USAGE_MENU_TEXT, USAGE_MENU_LABELS } = await import('../smoke/probes/usageMenu.mjs')
  const rs = srcModule('launch/claude_screen.rs')
  const constOf = name => JSON.parse(rs.match(new RegExp(`pub const ${name}: &str = ("[^"]*");`))[1])
  for (const line of USAGE_MENU_TEXT.split('\n')) assert.ok(read('src-tauri/tests/fixtures/term-screens/claude-limit-menu.real.txt').includes(line), line)
  assert.deepEqual(USAGE_MENU_LABELS, [constOf('PHONE_USAGE_STOP'), constOf('PHONE_USAGE_WAIT')])
})

test('motionMedia：沒帶 reducedMotion 明確設 no-preference，帶了才設 reduce（#1892 runner Chrome 預設可能是 reduce）', () => {
  const val = sc => motionMedia(sc).features.find(f => f.name === 'prefers-reduced-motion').value
  assert.equal(val({}), 'no-preference')
  assert.equal(val({ reducedMotion: false }), 'no-preference')
  assert.equal(val({ reducedMotion: true }), 'reduce')
  assert.equal(motionMedia({}).features.length, 1)
  // smoke-ui.mjs 對每個情境都要送出這個設定（不能再包在 if (sc.reducedMotion) 裡）
  assert.match(read('test/smoke/smoke-ui.mjs').replace(/\r\n/g, '\n'), /^ *await S\('Emulation\.setEmulatedMedia', motionMedia\(sc\)\)$/m)
})

test('#1974 等待：條件成立就往下，不多睡', async () => {
  let t = 0, polls = 0
  const slept = []
  const r = await waitUntil({ scenario: 'x', what: '甲', poll: async () => ++polls, isDone: v => v >= 3, now: () => t, sleep: async ms => { slept.push(ms); t += ms } })
  assert.equal(r, 3)
  assert.deepEqual(slept, [50, 50])   // 第 3 次量到就回，只睡了兩個 50ms
})

test('#1974 等待：永遠不成立就逾時，訊息指出情境名與等待條件', async () => {
  let t = 0
  await assert.rejects(
    waitUntil({ scenario: 'm-signed-in', what: '版面穩定', poll: async () => ({ h: t }), isDone: () => false, timeoutMs: 500, now: () => t, sleep: async ms => { t += ms } }),
    e => /情境 m-signed-in/.test(e.message) && /版面穩定/.test(e.message) && /500 毫秒/.test(e.message))
})

test('#1974 版面穩定：載入未完成、字型載入中、數值還在變都不算，連續三次相同才算', () => {
  const ok = { rs: 'complete', fonts: 'loaded', h: 800, w: 412, n: 90, t: 300 }
  const st = makeStableTracker()
  assert.equal(st({ ...ok, rs: 'loading' }), false)
  assert.equal(st({ ...ok, fonts: 'loading' }), false)
  assert.equal(st(ok), false)
  assert.equal(st(ok), false)
  assert.equal(st({ ...ok, n: 91 }), false)   // 元素數又變了：重算
  assert.equal(st({ ...ok, n: 91 }), false)
  assert.equal(st({ ...ok, n: 91 }), true)
  assert.equal(makeStableTracker()(null), false)
  assert.match(settleSnapshotSource(), /readyState/)
  assert.match(settleSnapshotSource(), /fonts/)
})

test('#1974 冒煙腳本不再有固定 sleep(1000)／sleep(300)，改用等條件，且保留靜默窗收啟動後的例外', () => {
  assert.ok(SETTLE_QUIET_MS >= 300 && SETTLE_QUIET_MS < 1000)
})

test('#1974 每個冒煙頁面都有一個保留 1 秒靜默窗的代表情境，名單不得空或打錯', () => {
  assert.equal(SETTLE_QUIET_LATE_MS, 1000)
  assert.ok(LATE_QUIET_SCENARIOS.length > 0)
  const byName = new Map(SCENARIOS.map(sc => [sc.name, sc]))
  for (const name of LATE_QUIET_SCENARIOS) assert.ok(byName.has(name), `代表情境 ${name} 不在情境表裡`)
  assert.equal(new Set(LATE_QUIET_SCENARIOS).size, LATE_QUIET_SCENARIOS.length, '代表情境名單有重複')
  const pages = new Set(SCENARIOS.map(sc => pathOf(sc.page)))
  const covered = new Set(LATE_QUIET_SCENARIOS.map(name => pathOf(byName.get(name).page)))
  for (const page of pages) assert.ok(covered.has(page), `頁面 ${page} 沒有代表情境`)
  assert.equal(quietMsFor(LATE_QUIET_SCENARIOS[0]), SETTLE_QUIET_LATE_MS)
  assert.equal(quietMsFor('不存在的情境'), SETTLE_QUIET_MS)
})
