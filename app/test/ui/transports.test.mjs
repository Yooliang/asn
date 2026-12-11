// 依能力挑傳輸（#3185，總單 #3179 階段 4 第一張）：shells/transports.mjs 的 transportsFor。
// 對假主機驗：電腦與手機兩份傳輸送出的指令一致（手機 start 只差一次性憑證）、挑選邏輯、網頁與缺方法丟白話錯誤、入口真的走它。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, DESKTOP_ONLY_METHODS, TRANSPORT_METHODS,missingMethods, transportKindOf, transportsFor } from '../../ui/shells/transports.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { makeMobileRemoteInputApi,makeMobileRemoteViewApi } from '../../ui/lib/mobile/mobile-remote-view.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8')

const PEERS = { peers: [{ node: 'H', name: '家用機', confirmed: true, fp: 'ab'.repeat(32) }] }
const TOKEN = 'c'.repeat(64)
/** 假主機：記下每一筆指令；認得的電腦列表與一次性憑證給固定答案 */
function withFakeHost(fn) {
  const calls = []
  const orig = host
  setHost({
    available: true, hasEvent: false, window: null,
    invoke: async (cmd, args) => {
      if (cmd === 'android_known_list') return PEERS
      if (cmd === 'android_known_token') return TOKEN
      if (cmd === 'term_view_remote_granted') return false
      calls.push([cmd, args])
      return cmd === 'relay_sent_status' ? { status: [] } : 'ok'
    },
  })
  return fn(calls).finally(() => setHost(orig))
}

/** 手機看畫面與打字的假確認：一律通過（真的生物辨識在外殼，這裡只驗送出的指令） */
const phoneImpls = () => ({
  ...DEFAULT_IMPLS,
  phone: {
    ...DEFAULT_IMPLS.phone,
    remoteView: makeMobileRemoteViewApi({ confirm: async () => 'ok' }),
    remoteInput: makeMobileRemoteInputApi({ confirm: async () => 'ok' }),
  },
})

/** 把同一組呼叫各自送一遍，回兩邊送出的指令 */
async function sendBoth(impls, run) {
  const out = {}
  for (const [kind, caps] of [['desktop', capsDesktop], ['phone', capsAndroid]]) {
    await withFakeHost(async calls => { await run(transportsFor(caps, impls)); out[kind] = calls.map(c => JSON.parse(JSON.stringify(c))) })
  }
  return out
}

test('relay：電腦與手機送出的指令與參數逐筆相同（11 個方法）', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.relay.list(); await t.relay.inbox(); await t.relay.ack(['a', 'b']); await t.relay.send({ to: 'x', body: 'hi' })
    await t.relay.history('N', 'claude', 'p1', 5, 20); await t.relay.sentStatus(['m1']); await t.relay.readSync({ ids: ['m1'] })
    await t.relay.avatar('N'); await t.relay.partnerAvatar('p1'); await t.relay.setAvatar('data:image/png;base64,AA'); await t.relay.sendAttachment({ name: 'f' })
  })
  assert.equal(both.desktop.length, TRANSPORT_METHODS.relay.length, '11 個方法各送一筆')
  assert.deepEqual(both.phone, both.desktop)
})

test('remoteView：available／pause／stop 相同；start 手機只多一次性憑證 challenge', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    assert.equal(await t.remoteView.available('H'), 'ok')
    await t.remoteView.start('H', 'p1', 'm1'); await t.remoteView.pause('v1', true); await t.remoteView.stop('v1')
  })
  assert.equal(both.desktop.length, 4)
  assert.equal(both.phone.length, 4)
  assert.deepEqual([both.phone[0], ...both.phone.slice(2)], [both.desktop[0], ...both.desktop.slice(2)])
  const [dCmd, dArgs] = both.desktop[1], [pCmd, pArgs] = both.phone[1]
  assert.equal(pCmd, dCmd)
  assert.equal(Object.hasOwn(dArgs, 'challenge'), false)
  assert.equal(pArgs.challenge, TOKEN)
  const { challenge, ...rest } = pArgs
  assert.deepEqual(rest, dArgs, '拿掉 challenge 之後逐欄相同')
})

test('remoteInput：send／pause／stop 相同；start 手機只多一次性憑證 challenge', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.remoteInput.start('H', 'p1', 'm1'); await t.remoteInput.send('v1', 'ls', true); await t.remoteInput.pause('v1', false); await t.remoteInput.stop('v1')
  })
  assert.equal(both.desktop.length, 4)
  assert.deepEqual(both.phone.slice(1), both.desktop.slice(1))
  const [dCmd, dArgs] = both.desktop[0], [pCmd, pArgs] = both.phone[0]
  assert.equal(pCmd, dCmd)
  assert.equal(Object.hasOwn(dArgs, 'challenge'), false)
  assert.equal(pArgs.challenge, TOKEN)
  const { challenge, ...rest } = pArgs
  assert.deepEqual(rest, dArgs, '拿掉 challenge 之後逐欄相同')
})

test('partnerOps：管理夥伴四個方法，兩邊只差指令前綴（relay_ 對 android_），參數逐筆相同', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.partnerOps.partnerOp({ node: 'N', op: 'rename' }); await t.partnerOps.partnerOps(['o1', 'o2'])
    await t.partnerOps.partnerArchive({ partner_id: 'p1', archived: true }); await t.partnerOps.partnerUsageSince({ node: 'N', partner_id: 'p1' })
  })
  assert.equal(both.desktop.length, TRANSPORT_METHODS.partnerOps.length, '4 個方法各送一筆')
  assert.deepEqual(both.desktop.map(c => c[0]), ['relay_partner_op', 'relay_partner_ops', 'relay_partner_archive', 'relay_partner_usage_since'])
  assert.deepEqual(both.phone.map(c => c[0]), ['android_partner_op', 'android_partner_ops', 'android_partner_archive', 'android_partner_usage_since'])
  assert.deepEqual(both.phone.map(c => c[1]), both.desktop.map(c => c[1]))
})

test('launch：啟動夥伴兩個方法，兩邊只差指令前綴，參數相同', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.launch.launch({ node: 'N', name: 'x' }); await t.launch.launchers(['l1'])
  })
  assert.deepEqual(both.desktop.map(c => c[0]), ['relay_launch', 'relay_launchers'])
  assert.deepEqual(both.phone.map(c => c[0]), ['android_launch', 'android_launchers'])
  assert.deepEqual(both.phone.map(c => c[1]), both.desktop.map(c => c[1]))
})

test('launchers 的參數：不帶參數時電腦送 { ids: null }、手機送 {}；帶陣列時兩邊都送 { ids: [...] }', async () => {
  const none = await sendBoth(phoneImpls(), async t => { await t.launch.launchers() })
  assert.deepEqual(none.desktop, [['relay_launchers', { ids: null }]])
  assert.deepEqual(none.phone, [['android_launchers', {}]])
  // sendBoth 經 JSON 複製會吃掉值為 undefined 的欄位，手機「不帶 ids」要看原始參數的鍵
  await withFakeHost(async calls => {
    await transportsFor(capsAndroid, phoneImpls()).launch.launchers()
    assert.deepEqual(Object.keys(calls[0][1]), [], '手機不帶參數時連 ids 這個鍵都不送')
  })
  const some = await sendBoth(phoneImpls(), async t => { await t.launch.launchers(['l1', 'l2']) })
  assert.deepEqual(some.desktop, [['relay_launchers', { ids: ['l1', 'l2'] }]])
  assert.deepEqual(some.phone, [['android_launchers', { ids: ['l1', 'l2'] }]])
})

test('models：電腦把 vendor／force 送給 agent_models；手機沒有本機探測，什麼都不送、回 { models: null }', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    assert.equal(typeof t.models.agentModels, 'function')
    const r = await t.models.agentModels({ vendor: 'pi', force: true })
    if (t.kind === 'phone') assert.deepEqual(r, { models: null })
  })
  assert.deepEqual(both.desktop, [['agent_models', { vendor: 'pi', force: true }]])
  assert.deepEqual(both.phone, [], '手機不送任何指令')
})

test('site：兩邊都取得到、方法齊全，且都送 site_releases（force 只認 true）', async () => {
  for (const caps of [capsDesktop, capsAndroid]) assert.equal(typeof transportsFor(caps).site.siteReleases, 'function', transportKindOf(caps))
  assert.deepEqual(TRANSPORT_METHODS.site, ['siteReleases'])
  assert.equal(transportsFor(capsDesktop).site, DEFAULT_IMPLS.desktop.site)
  assert.equal(transportsFor(capsAndroid).site, DEFAULT_IMPLS.phone.site)
  const both = await sendBoth(phoneImpls(), async t => { await t.site.siteReleases(true); await t.site.siteReleases(); await t.site.siteReleases('x') })
  const want = [['site_releases', { force: true }], ['site_releases', { force: false }], ['site_releases', { force: false }]]
  assert.deepEqual(both.desktop, want)
  assert.deepEqual(both.phone, want)
  assert.ok(missingMethods({ ...DEFAULT_IMPLS.desktop, site: {} }).includes('site.siteReleases'))
})

test('desktopOnly 啟動設定：電腦拿現有那份傳輸、指令與參數不變；手機是 null；缺方法丟錯', async () => {
  const d = transportsFor(capsDesktop)
  assert.equal(d.desktopOnly.launchSetup, DEFAULT_IMPLS.desktop.relay, '指向同一個物件，不另寫一份')
  assert.equal(transportsFor(capsAndroid).desktopOnly, null)
  await withFakeHost(async calls => {
    const a = d.desktopOnly.launchSetup
    await a.cliDetect(); await a.cliStatus(true); await a.cliInstall('claude'); await a.launchPrefsGet(); await a.launchPrefsSet({ maxPerHourSet: 3 })
    await a.launchCwdCandidates(); await a.launchCwdBrowse(); await a.launchCwdRemove('D:\\Work')
    assert.deepEqual(JSON.parse(JSON.stringify(calls.map(c => [c[0], c[1] ?? null]))), [
      ['ai_cli_detect', null], ['ai_cli_status', { force: true }], ['ai_cli_install', { toolId: 'claude' }], ['launch_prefs_get', null],
      ['launch_prefs_set', { prefs: { maxPerHourSet: 3 } }], ['launch_cwd_candidates', null], ['launch_cwd_browse', null], ['launch_cwd_remove', { cwd: 'D:\\Work' }],
    ])
  })
  const broken = { ...DEFAULT_IMPLS, desktop: { ...DEFAULT_IMPLS.desktop, desktopOnly: { ...DEFAULT_IMPLS.desktop.desktopOnly, launchSetup: {} } } }
  assert.throws(() => transportsFor(capsDesktop, broken), /desktop 傳輸缺少方法：desktopOnly\.launchSetup\.cliDetect/)
  assert.equal(DESKTOP_ONLY_METHODS.launchSetup.length, 9)
})

test('desktopOnly 本機終端、夥伴提醒與本機啟動：指令與參數不變，缺哪一組都丟錯', async () => {
  const d = transportsFor(capsDesktop).desktopOnly
  for (const g of ['localTerm', 'partnerNotice', 'deskAsk', 'partnerConsole']) assert.equal(d[g], DEFAULT_IMPLS.desktop.relay, g)
  await withFakeHost(async calls => {
    const t = d.localTerm, n = d.partnerNotice
    await d.launchSetup.partnerLaunchLocal({ name: 'x' })
    await t.termAnswer({ id: 'a' }); await t.termSend({ id: 'a' }); await t.termRead({ id: 'a', lines: 40 }); await t.termStop({ id: 'a' })
    await t.termAdopt({ pid: 1 }); await t.termAdoptCandidates(); await t.termAdoptUnlock({ id: 'a' })
    await n.partnerNotices(); await n.partnerPermissionPrompt('p'); await n.partnerPermissionChoose('p', 'h', 2); await n.partnerPermissionAnswer('p', 'h', true); await n.autoResumeStatus()
    await d.deskAsk.partnerAskOffer('p'); await d.deskAsk.partnerAskChoose('p', 'h', 2)
    await n.partnerNoticesActive(); await d.partnerConsole.partnerConsoleQuery({ name: 'x' }); await d.partnerConsole.partnerConsoleSet({ name: 'x', visible: true })
    assert.deepEqual(JSON.parse(JSON.stringify(calls.map(c => [c[0], c[1] ?? null]))), [
      ['partner_launch_local', { req: { name: 'x' } }],
      ['term_answer', { req: { id: 'a' } }], ['term_send', { req: { id: 'a' } }], ['term_read', { req: { id: 'a', lines: 40 } }], ['term_stop', { req: { id: 'a' } }],
      ['term_adopt', { req: { pid: 1 } }], ['term_adopt_candidates', null], ['term_adopt_unlock', { req: { id: 'a' } }],
      ['partner_notices', null], ['partner_permission_prompt', { partnerId: 'p' }], ['partner_permission_choose', { partnerId: 'p', hash: 'h', n: 2 }],
      ['partner_permission_answer', { partnerId: 'p', hash: 'h', allow: true }], ['auto_resume_status', null],
      ['partner_ask_offer', { partnerId: 'p' }], ['partner_ask_choose', { partnerId: 'p', hash: 'h', n: 2 }],
      ['partner_notices_active', null], ['partner_console_query', { req: { name: 'x' } }], ['partner_console_set', { req: { name: 'x', visible: true } }],
    ])
  })
  for (const g of ['localTerm', 'partnerNotice', 'deskAsk', 'partnerConsole']) {
    const broken = { ...DEFAULT_IMPLS, desktop: { ...DEFAULT_IMPLS.desktop, desktopOnly: { ...DEFAULT_IMPLS.desktop.desktopOnly, [g]: {} } } }
    assert.throws(() => transportsFor(capsDesktop, broken), new RegExp(`desktopOnly\\.${g}\\.${DESKTOP_ONLY_METHODS[g][0]}`))
  }
})

test('接線：啟動設定、本機終端、夥伴提醒只經 ops-transport 取，不再直接用電腦的 transport', () => {
  assert.match(read('pages/list/ops-transport.mjs'), /const picked = transportsFor\(caps\)/)
  assert.match(read('pages/list/ops-transport.mjs'), /export const \{ launchSetup: launchSetupApi, localTerm: localTermApi, partnerNotice: partnerNoticeApi, piLocal: piLocalApi, deskAsk: deskAskApi, partnerConsole: partnerConsoleApi \} = picked\.desktopOnly \?\? \{\}/)
  const methods = Object.values(DESKTOP_ONLY_METHODS).flat()
  for (const f of ['pages/list/launch-state.mjs', 'pages/list/partner-dialog.mjs', 'pages/list/ads-terms.mjs']) {
    assert.match(read(f), /import \{[^}]*\blaunchSetupApi\b[^}]*\} from '\.\/ops-transport\.mjs'/, f)
    for (const m of methods) assert.doesNotMatch(read(f), new RegExp(`\\btransport\\??\\.${m}\\b`), `${f}：${m}`)
  }
  assert.match(read('pages/list/ads-terms.mjs'), /import \{[^}]*\blocalTermApi\b[^}]*\bpartnerNoticeApi\b[^}]*\} from '\.\/ops-transport\.mjs'/)
})

test('ops-transport 在手機能力表下載得起來：電腦專屬匯出是 undefined、共用組照常', () => {
  const src = read('pages/list/ops-transport.mjs').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor',`${src}\nreturn { launchSetupApi, localTermApi, partnerNoticeApi, siteApi }`)(caps, transportsFor)
  const phone = load(capsAndroid)
  assert.deepEqual([phone.launchSetupApi, phone.localTermApi, phone.partnerNoticeApi], [undefined, undefined, undefined])
  assert.equal(phone.siteApi, DEFAULT_IMPLS.phone.site)
  assert.equal(load(capsDesktop).localTermApi, DEFAULT_IMPLS.desktop.relay)
  assert.match(read('pages/list/ads-terms.mjs'), /partnerNoticeApi\?\.autoResumeStatus/, '載入時就讀的那一處，手機上不能炸')
})

test('rooms：兩邊都有；清單與傳附件同指令，讀與發言手機走 android_room_*，參數相同', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.rooms.rooms(); await t.rooms.read({ room: 'g1', since: 0 }); await t.rooms.post({ room: 'g1', body: 'hi' }); await t.rooms.attach({ name: 'f' })
  })
  assert.deepEqual(both.desktop.map(c => c[0]), ['relay_rooms', 'relay_room_read', 'relay_room_post', 'relay_send_attachment'])
  assert.deepEqual(both.phone.map(c => c[0]), ['relay_rooms', 'android_room_read', 'android_room_post', 'relay_send_attachment'])
  assert.deepEqual(both.phone.map(c => c[1]), both.desktop.map(c => c[1]))
  assert.ok(missingMethods({ ...DEFAULT_IMPLS.phone, rooms: {} }).includes('rooms.post'))
})

test('群組 hub 給了 roomApi 就走它，沒給照舊用 invoke 建', async () => {
  const seen = []
  const quiet = { groupApi: {}, selfNode: 'T', windowName: 'w' }
  await createRoomHub({ ...quiet, invoke: async c => { seen.push(`invoke:${c}`); return { rooms: [], signed: true } }, roomApi: { rooms: async () => { seen.push('roomApi'); return { rooms: [], signed: true } } } }).refresh()
  await createRoomHub({ ...quiet, invoke: async c => { seen.push(`invoke:${c}`); return { rooms: [], signed: true } } }).refresh()
  assert.deepEqual(seen, ['roomApi', 'invoke:relay_rooms'])
})

test('手機本人確認沒過就什麼都不送（取消與沒設鎖）', async () => {
  for (const r of ['cancel', 'no_lock']) {
    await withFakeHost(async calls => {
      const view = makeMobileRemoteViewApi({ confirm: async () => r }), input = makeMobileRemoteInputApi({ confirm: async () => r })
      await assert.rejects(() => view.start('H', 'p1', null))
      await assert.rejects(() => input.start('H', 'p1', null))
      assert.deepEqual(calls, [])
    })
  }
})

test('挑選：電腦拿電腦那份、手機拿手機那份（同一個物件）；網頁丟白話錯誤', () => {
  const d = transportsFor(capsDesktop), p = transportsFor(capsAndroid)
  assert.equal(d.kind, 'desktop')
  assert.equal(p.kind, 'phone')
  assert.equal(d.relay, DEFAULT_IMPLS.desktop.relay)
  assert.equal(d.remoteView, DEFAULT_IMPLS.desktop.remoteView)
  assert.equal(d.remoteInput, DEFAULT_IMPLS.desktop.remoteInput)
  assert.equal(p.relay, DEFAULT_IMPLS.phone.relay)
  assert.equal(p.remoteView, DEFAULT_IMPLS.phone.remoteView)
  assert.equal(p.remoteInput, DEFAULT_IMPLS.phone.remoteInput)
  assert.equal(d.partnerOps, DEFAULT_IMPLS.desktop.partnerOps)
  assert.equal(d.launch, DEFAULT_IMPLS.desktop.launch)
  assert.equal(p.partnerOps, DEFAULT_IMPLS.phone.partnerOps)
  assert.equal(p.launch, DEFAULT_IMPLS.phone.launch)
  assert.equal(d.models, DEFAULT_IMPLS.desktop.models)
  assert.equal(p.models, DEFAULT_IMPLS.phone.models)
  assert.notEqual(d.models, p.models)
  assert.notEqual(d.partnerOps, p.partnerOps)
  assert.notEqual(d.relay, p.relay)
  assert.equal(transportKindOf(capsWeb), 'web')
  assert.throws(() => transportsFor(capsWeb), /web.*還沒做/)
  assert.throws(() => transportsFor({}), /還沒做/)
  assert.throws(() => transportsFor(undefined), /還沒做/)
})

test('缺方法就丟錯，並指出缺哪一個', () => {
  const { remoteInput, ...noInput } = DEFAULT_IMPLS.desktop
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.desktop), [])
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.phone), [])
  assert.equal(missingMethods(noInput).length, TRANSPORT_METHODS.remoteInput.length)
  assert.throws(() => transportsFor(capsDesktop, { ...DEFAULT_IMPLS, desktop: noInput }), /desktop 傳輸缺少方法：remoteInput\.start/)
  const partial = { ...DEFAULT_IMPLS.phone, relay: { ...DEFAULT_IMPLS.phone.relay, ack: undefined } }
  assert.throws(() => transportsFor(capsAndroid, { ...DEFAULT_IMPLS, phone: partial }), /relay\.ack/)
})

test('接線：名單核心與手機啟動前段只經 transportsFor 取傳輸，不再直接 import 兩邊的實作', () => {
  const roster = read('pages/list/core-roster.mjs'), boot = read('pages/m/boot.mjs'), m = read('pages/m/m.js')
  assert.match(roster, /transportsFor\(caps\)/)
  assert.match(boot, /transportsFor\(capsAndroid\)/)
  const importOf = (src, name) => new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from`).test(src)
  assert.equal(importOf(roster, 'transport'), false, 'core-roster 不直接 import 電腦的 transport')
  assert.equal(importOf(roster, 'remoteViewApi'), false)
  assert.equal(importOf(boot, 'mobileRelayApi'), false, 'boot 不直接 import 手機的 mobileRelayApi')
  assert.doesNotMatch(m, /from '[^']*mobile-remote-view\.mjs'/, 'm.js 不直接 import 手機的看畫面實作')
  assert.match(m, /phoneRemoteView as mobileRemoteViewApi, phoneRemoteInput as mobileRemoteInputApi/, 'm.js 從 boot 取（boot 經 transportsFor 挑）')
  assert.equal(importOf(read('pages/list/list.js'), 'remoteInputApi'), false)
  // 夥伴管理與啟動夥伴：手機的 boot／啟動設定／管理請求、電腦的選單／啟動狀態／啟動對話都從 transportsFor 取
  assert.match(boot, /partnerOps: opsTransport/)
  assert.equal(importOf(boot, 'mobileOpsApi'), false)
  for (const f of ['pages/m/use-ops-requests.mjs', 'pages/m/use-peers-settings.mjs']) {
    assert.match(read(f), /launch: mobileLaunchApi \} = transportsFor\(capsAndroid\)/, f)
    assert.equal(importOf(read(f), 'mobileLaunchApi'), false, `${f} 不直接 import 手機的啟動實作`)
  }
  assert.match(read('pages/list/ops-transport.mjs'), /transportsFor\(caps\)/)
  // 本機型號清單（#3185 4-3）：開新夥伴對話框經 ops-transport 的 modelsApi，不再直接用電腦的 transport.agentModels
  assert.match(read('pages/list/ops-transport.mjs'), /models: modelsApi/)
  // 版本紀錄（#3185 4-5b）：電腦經 ops-transport 的 siteApi、手機經 transportsFor 的 site 組；兩邊都不直接用 transport.siteReleases／mobileSiteApi
  assert.match(read('pages/list/ops-transport.mjs'), /site: siteApi/)
  assert.match(read('pages/list/startup-prefs.mjs'), /siteApi\.siteReleases\(f\)/)
  assert.doesNotMatch(read('pages/list/startup-prefs.mjs'), /\btransport\.siteReleases\b/)
  assert.match(read('pages/list/startup-prefs.mjs'), /loadReleases\(f => siteApi\.siteReleases\(f\), \{ force \}\)/, '電腦：重試帶的 force 要原樣傳給 loadReleases')
  assert.match(read('pages/m/use-peers-settings.mjs'), /loadReleases\(f => siteApi\.siteReleases\(f\), \{ force \}\)/, '手機：force 要原樣傳給 loadReleases')
  assert.match(read('pages/m/use-peers-settings.mjs'), /site: siteApi, launch: mobileLaunchApi \} = transportsFor\(capsAndroid\)/)
  assert.equal(importOf(read('pages/m/use-peers-settings.mjs'), 'siteApi'), false)
  assert.match(read('pages/list/partner-dialog.mjs'), /from '\.\/ops-transport\.mjs'/)
  assert.doesNotMatch(read('pages/list/partner-dialog.mjs'), /\btransport\.agentModels\b/)
  for (const f of ['pages/list/buddy-menu.mjs', 'pages/list/launch-state.mjs', 'pages/list/ads-terms.mjs']) {
    assert.match(read(f), /from '\.\/ops-transport\.mjs'/, f)
    assert.doesNotMatch(read(f), /\btransport\.(launchers?|partnerOps?|partnerArchive|partnerUsageSince)\b/, `${f} 不再直接用電腦的 transport 做夥伴管理與啟動`)
  }
})

// 還直送電腦 transport 的點（docs/唯一出口.md「依平台能力挑傳輸」那一列有點名）：哪天搬走了，這裡會紅，提醒同步改那份文件並把這張清單拿掉
// 每筆：[檔案, 還在直送的特徵, 說明, 文件那一列要出現的字]
const STILL_DIRECT = [
  ['pages/list/list.html', /<partner-op-dialog[^>]*:api="transport"/, '夥伴操作對話框（partner-ops-ui.mjs）', 'list.html 的 partner-op-dialog'],
  ['pages/list/buddy-menu.mjs', /createModelSwitcher\(\{ transport,/, '型號切換', 'modelSwitchQuery'],
  ['lib/launch/model-switch.mjs', /transport\.modelSwitchRun\(/, '型號切換送出', 'modelSwitchRun'],
  ['pages/list/use-devices-voice.mjs', /import \{[^}]*\btransport\b[^}]*\} from '[^']*core\/tauri\.mjs'/, '裝置與語音把 transport 交給子模組（比對 import 那行，不看參數順序；檔內仍有 bare 用法另驗）', 'use-devices-voice.mjs'],
  ['pages/chat/chat.html', /:agent-api="transport"/, '聊天窗上方功能列 agentApi', 'chat.html 的 agentApi'],
  ['lib/chat/chatpane/pane-usage.mjs', /props\.usageApi \|\| props\.agentApi/, '聊天窗用量 usageApi／agentApi', 'pane-usage.mjs 的 usageApi'],
  ['pages/list/chat-open.mjs', /createTaskManager\(\{ api: transport/, '工作管理員的 api', 'chat-open.mjs 的工作管理員'],
  ['pages/list/ads-terms.mjs', /closeTermRun\(transport,/, 'closeTermRun(transport, …)', 'closeTermRun(transport'],
]
// 文件只看「依平台能力挑傳輸」那一列：別列也出現同樣的檔名不算數（拿掉這一列的點名，守門要紅）
export function transportRowOf(doc) {
  const rows = doc.split(/\r?\n/).filter(l => l.startsWith('| 依平台能力挑傳輸'))
  assert.equal(rows.length, 1, 'docs/唯一出口.md 要正好有一列「依平台能力挑傳輸」')
  return rows[0]
}
test('守門：清單裡的點還直送 transport；搬走了就要更新 docs/唯一出口.md 與這張清單', () => {
  const doc = fs.readFileSync(fileURLToPath(new URL('../../../docs/唯一出口.md', import.meta.url)), 'utf8')
  const row = transportRowOf(doc)
  assert.match(row, /不只下列這些/, '「仍直送」的點名要保留「不只這些」，免得被當成完整清單')
  for (const [f, re, what, token] of STILL_DIRECT) {
    assert.match(read(f), re, `${f}（${what}）已不再直送 transport：請把它從 docs/唯一出口.md 與 STILL_DIRECT 拿掉`)
    assert.ok(row.includes(token), `docs/唯一出口.md「依平台能力挑傳輸」那一列沒點名「${token}」（${f}）`)
  }
  // use-devices-voice 不只 import：檔內（import 行以外）還要有把 transport 當參數交出去的 bare 用法，避免只剩 import 的死碼
  const body = read('pages/list/use-devices-voice.mjs').split(/\r?\n/).filter(l => !/^\s*import\b/.test(l)).join('\n')
  assert.match(body, /\btransport\b(?!\s*\??\.)/, 'use-devices-voice.mjs 已不再把 transport 交出去：請把它從 docs/唯一出口.md 與 STILL_DIRECT 拿掉')
})
