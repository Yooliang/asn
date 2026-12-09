// #1803 設備名稱只有一份：後台的 nodes.name。
// 讀：手機自己沒有夥伴列，名字也要讀得到（nodeNames）；電腦版、手機版讀名字只走 deviceNameOf 一個函式。
// 寫：全 repo 只有設備頁一個改名入口；本機視窗名由 Rust 跟著後台走；啟動時以後台為準對齊一次。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deviceNameOf, nodeNamesOf } from '../../ui/lib/device/device-known.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { launchDeviceRows } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'
import { alignDeviceName, alignNote, followSelfRename, renameDevice } from '../../ui/lib/device/device-rename.mjs'
import { renameCommandOf } from '../../ui/lib/core/tauri.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID } from '../fake-relay.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')
const uiFiles = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : uiFiles(path.join(dir, e.name))) : [path.join(dir, e.name)]))

// 擁有者回報的狀況：手機（本機 P）在名單裡在線、底下沒有夥伴；後台記的名字是「測試手機」。另一台是有夥伴的辦公室電腦
const MEMBERS = [
  { id: 'P', name: '測試手機', kind: 'phone', asn: [{ window_name: '測試手機', version: '0.2.33', status: 'online' }], agents: [] },
  { id: 'Q', name: '辦公室', kind: 'claude', asn: [{ window_name: 'Q-ASN', version: '0.2.33', status: 'online' }], agents: [{ name: 'demo', status: 'idle', engine: 'claude', partner_id: PID('Q', 'demo') }] },   // 沒有夥伴代號的列不會列成好友，要有代號才有這位夥伴
]
const friends = buildFriends(MEMBERS, { selfNode: 'P', selfName: '測試手機' })
const ASN = { P: MEMBERS[0].asn, Q: MEMBERS[1].asn }

test('#1803 讀名字：名單成員的名字不靠夥伴列（手機沒有夥伴也有名字）', () => {
  assert.deepEqual(nodeNamesOf(MEMBERS), { P: '測試手機', Q: '辦公室' })
  assert.deepEqual(nodeNamesOf([{ id: 'x', name: '  ' }, { id: 5, name: 'a' }, null, { id: 'y' }]), {})
  assert.equal(friends.some(f => f.node === 'P'), false, '手機節點底下沒有夥伴列（這就是舊程式讀不到名字的原因）')
  assert.equal(deviceNameOf('P', { nodeNames: nodeNamesOf(MEMBERS), friends }), '測試手機')
  // 後台名字像指紋就當沒有名字；沒有 nodeNames 時才借夥伴的 device，再不行用 fallback
  assert.equal(deviceNameOf('P', { nodeNames: { P: 'n1a2b3c4d-ASN' }, friends }), '')
  assert.equal(deviceNameOf('Q', { nodeNames: {}, friends }), '辦公室')
  assert.equal(deviceNameOf('Z', { fallback: '備用名' }), '備用名')
})

test('#1803 手機設備頁：本機那一列寫真名，同一台只有一列，沒有「未命名設備」', () => {
  const rows = acctDeviceTree({ friends, nodeNames: nodeNamesOf(MEMBERS), nodeOrder: ['P', 'Q'], selfNode: 'P', launchers: {}, machines: {} })
  assert.deepEqual(rows.map(r => r.key), ['P', 'Q'], '每台設備只列一次')
  assert.equal(rows[0].label, '測試手機')
  assert.equal(rows[0].self, true)
  assert.equal(rows[0].kind, '手機')
  assert.equal(rows.some(r => /未命名設備/.test(r.label)), false)
  // 沒給 nodeNames（舊程式的讀法）＝本機也寫辨認線索（不寫「這支手機」，那只當小標籤）
  const old = acctDeviceTree({ friends, nodeOrder: ['P', 'Q'], selfNode: 'P', launchers: {}, machines: {} })
  assert.equal(old[0].label, '手機（P）')
})

test('#1803 電腦設備頁：本機沒有夥伴時也寫真名；用的是和手機同一個讀法', () => {
  const rows = buildDeviceTree({ friends: friends.filter(f => f.node !== 'Q'), nodeNames: { P: '測試電腦', Q: '辦公室' }, nodeOrder: ['P'], selfNode: 'P' })
  assert.equal(rows[0].label, '測試電腦')
})

test('#1803 雲端節點（#1707）：夥伴沒帶 device 時，名字取自名單成員的名字，不寫「未命名設備」', () => {
  const cloud = [{ id: 'c1', node: 'A', agent: '麗麗', nick: '麗麗', status: 'idle', engine: 'aegis' }]   // 存檔還原的夥伴列沒有 device
  const rows = buildDeviceTree({ friends: cloud, nodeNames: { A: '牧陽 Aegis' }, nodeOrder: ['A'], selfNode: 'P' })
  assert.equal(rows.find(r => r.key === 'A').label, '牧陽 Aegis')
  const none = buildDeviceTree({ friends: cloud, nodeOrder: ['A'], selfNode: 'P' })
  assert.equal(none.find(r => r.key === 'A').label, '電腦（A）', '沒有 nodeNames 時寫辨認線索（#1829）')
})

test('#1803 其餘讀名字的地方也吃 nodeNames：啟動器清單、頁籤', () => {
  const rows = launchDeviceRows(cloudless(), { selfNode: 'P', nodeNames: { P: '測試手機', Q: '辦公室' }, nodeOrder: ['P', 'Q'] })
  assert.deepEqual(rows.map(r => r.label), ['測試手機', '辦公室'])
  const tabs = pageTabs(friends, 'device', { selfNode: 'P', selfName: '', nodeNames: nodeNamesOf(MEMBERS), nodeOrder: ['P', 'Q'] })
  assert.deepEqual(tabs.all.map(t => t.label), ['測試手機', '辦公室'])
})
function cloudless() { return friends.map(f => ({ ...f, device: '' })) }

test('#1803 守門：電腦版與手機版讀設備名字都走 deviceNameOf，不准各寫一份借夥伴列的寫法', () => {
  for (const f of ['ui/lib/device/device-tree.mjs', 'ui/lib/partner/partner-launch-ui.mjs', 'ui/lib/roster/dims.mjs', 'ui/lib/roster/tabs.mjs', 'ui/lib/mobile/mobile-launch.mjs', 'ui/lib/account/account-roster.mjs', 'ui/pages/list/list.js', 'ui/pages/m/m.js']) {
    assert.match(jsSource(f), /\bdeviceNameOf\b/, `${f} 要用 deviceNameOf 讀設備名`)
  }
  // 這幾個地方不得再自己從夥伴列借名字（f.device || …／find(... f.device)?.device）
  for (const f of ['ui/lib/device/device-tree.mjs', 'ui/lib/roster/dims.mjs', 'ui/lib/roster/tabs.mjs', 'ui/lib/mobile/mobile-launch.mjs', 'ui/lib/account/account-roster.mjs', 'ui/pages/list/list.js', 'ui/pages/m/m.js']) {
    const s = jsSource(f)
    assert.doesNotMatch(s, /find\(f => f\.node === [^)]*&& f\.device\)\?\.device/, `${f} 不能自己借夥伴列的名字`)
    assert.doesNotMatch(s, /f\.device \|\| (UNNAMED_DEVICE|'未命名設備')/, `${f} 不能自己借夥伴列的名字`)
  }
  assert.match(read('ui/lib/core/core.mjs'), /nodeNames = nodeNamesOf\(members\)/)
  assert.match(read('ui/lib/core/core.mjs'), /nodeNames: \{ \.\.\.this\.nodeNames \}/, '快照要帶 nodeNames，畫面才讀得到')
  for (const f of ['ui/pages/list/list.js', 'ui/pages/m/m.js']) assert.match(jsSource(f), /nodeNames\.value = s\.nodeNames/, `${f} 同步時要收 nodeNames`)
})

test('#1803 守門：全 repo 只有設備頁一個改名入口（ui 沒有 set_window_name、個人頁沒有可編輯的設備名欄位）', () => {
  const scriptDirs = ['test/smoke', 'test/smoke/lib', 'test/smoke/shots', '../release', '../build', '../build/lib', '../ci', '../plugins/aegis']   // 4b：原本 scripts/ 第一層的腳本搬到這幾處
  const files = [...uiFiles('ui'), ...scriptDirs.flatMap(d => fs.readdirSync(path.join(root, d)).map(f => path.join(d, f)))].filter(f => /\.(m?js|html)$/.test(f))
  for (const f of files) assert.doesNotMatch(read(f), /set_window_name/, `${f} 不能再叫 set_window_name`)
  const html = read('ui/pages/m/m.html'), js = jsSource('ui/pages/m/m.js')
  assert.doesNotMatch(js, /commitNick/, '手機個人頁的改名函式要拿掉')
  assert.doesNotMatch(js, /goDeviceRename|selfDevName|renameAfterOpen/, '手機個人頁的設備名稱函式要拿掉（#1855）')
  // 改名表單的輸入框搬進 AsnDeviceDetail（#1763 C7b-1）：手機殼用 v-model:name-model 把 dn.text 接進元件，輸入欄在元件裡（v-model="renameText"），仍只有這一個
  assert.ok([...html.matchAll(/v-model:name-model="dn\.text"/g)].length === 1 && !/v-model="(me\.nick|nickDraft)"/.test(html), '手機設備名輸入欄只有設備頁的改名表單（共用 dn 這一份狀態）')
  assert.equal([...read('ui/parts/device-detail.mjs').matchAll(/<input[^>]*v-model="renameText"/g)].length, 2, '元件裡改名的輸入框只有電腦、手機各一個（同一份 renameText）')
  // 叫改名命令的地方只有 device-rename.mjs 一個檔案
  for (const f of files) {
    if (f.endsWith('device-rename.mjs')) continue
    const s = read(f)
    if (f.startsWith('ui')) assert.doesNotMatch(s.replace(/\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, ''), /invoke\('(device_rename|android_known_rename)'/, `${f} 要透過 renameDevice 改名`)
  }
})

test('#1803 守門（Rust 原始碼）：沒有 set_window_name 命令；兩個改名命令都讓本機視窗名跟上；啟動對齊命令兩邊都登記', () => {
  const lib = srcModule('lib.rs'), android = read('src-tauri/src/android/android.rs'), names = read('src-tauri/src/mailroom/names.rs')
  assert.doesNotMatch(lib, /fn set_window_name\b/)
  assert.doesNotMatch(lib, /\bset_window_name,/)
  assert.match(lib, /Ok\(follow_self_rename\(&app, r\.as_ref\(\), &node, v\)\)/, '電腦的 device_rename 要讓本機視窗名跟上')
  assert.equal(lib.split('device_name_align,').length - 1, 2, '電腦與手機兩份命令清單都要登記 device_name_align')
})

test('#1803 改名命令：手機走 android_known_rename、電腦走 device_rename；失敗丟中文 Error', async () => {
  assert.equal(renameCommandOf(true), 'android_known_rename')
  assert.equal(renameCommandOf(false), 'device_rename')
  const calls = []
  const ok = async (cmd, args) => { calls.push([cmd, args]); return { ok: true, name: args.name, changed: true } }
  await renameDevice(ok, { node: 'P', name: '  測試手機 ', phone: true })
  assert.deepEqual(calls[0], ['android_known_rename', { node: 'P', name: '測試手機' }])
  await assert.rejects(renameDevice(async () => { throw '名字不合規則' }, { node: 'P', name: 'x' }), /名字不合規則/)
  await assert.rejects(renameDevice(async () => { throw new Error('') }, { node: 'P', name: 'x' }), /改名沒有成功/)
})

test('#1803 改的是這台自己：Rust 說本機視窗名換了，畫面就地更新（info、核心、我的暱稱）；別台不動', () => {
  const info = { window_name: 'P-ASN', old_names: [] }, me = { nick: 'P-ASN' }, seen = []
  const core = { setWindowName: n => seen.push(n) }
  assert.equal(followSelfRename({ info, core, me }, { ok: true, name: '別台', changed: true }), false)
  assert.equal(info.window_name, 'P-ASN')
  assert.equal(followSelfRename({ info, core, me }, { ok: true, name: '測試手機', self_renamed: true, window_name: '測試手機' }), true)
  assert.deepEqual([info.window_name, me.nick, seen], ['測試手機', '測試手機', ['測試手機']])
  assert.deepEqual(info.old_names, ['P-ASN'], '舊名要留著，改名前寄來的回信還收得到')
})

test('#1803 後台名字蓋過本機（kept）時不准靜默：啟動對齊換掉本機名字會明說，其餘不打擾', async () => {
  const mk = () => ({ info: { window_name: 'P-ASN', old_names: [] }, me: { nick: 'P-ASN' }, core: { setWindowName() {} } })
  const notes = []
  const c1 = mk()
  const r1 = await alignDeviceName(async () => ({ state: 'adopted', name: '測試手機' }), c1, t => notes.push(t))
  assert.equal(r1.state, 'adopted')
  assert.equal(c1.info.window_name, '測試手機')
  assert.deepEqual(notes, ['這台的名字已統一為設備頁設定的「測試手機」，要改請到設備頁。'])
  assert.equal(alignNote('X'), '這台的名字已統一為設備頁設定的「X」，要改請到設備頁。')
  for (const state of ['ok', 'pushed', 'later']) {
    const c = mk()
    await alignDeviceName(async () => ({ state }), c, t => notes.push(t))
    assert.equal(c.info.window_name, 'P-ASN')
  }
  assert.equal(notes.length, 1)
  // 命令失敗（舊版 Rust 沒這個命令、沒網路）：不丟錯、不動畫面
  const c2 = mk()
  assert.equal(await alignDeviceName(async () => { throw 'no' }, c2, t => notes.push(t)), null)
  assert.equal(c2.info.window_name, 'P-ASN')
})

test('#1803 分組標題與頁籤：夥伴列沒有 device、名字只在 nodeNames（雲端節點、手機）時也寫真名', async () => {
  const { groupItems, pageTabs: tabsOf } = await import('../../ui/lib/roster/dims.mjs')
  const bare = [
    { id: 'A/麗麗', node: 'A', agent: '麗麗', nick: '麗麗', status: 'idle' },   // 存檔還原的夥伴列：沒有 device
    { id: 'S/x', node: 'S', agent: 'x', nick: 'x', status: 'idle' },
  ]
  const nn = { A: '雲端設備', S: '本機名' }
  const groups = groupItems(bare, 'device', { selfNode: 'S', nodeNames: nn })
  assert.deepEqual(groups.map(g => g.label).sort(), ['本機名', '雲端設備'])
  assert.equal(groups.find(g => g.node === 'A').label, '雲端設備', '其他設備：名字只在 nodeNames')
  const tabs = tabsOf(bare, 'device', { selfNode: 'S', nodeNames: nn, nodeOrder: ['S', 'A'] })
  assert.equal(tabs.all.find(t => t.key === 'A').label, '雲端設備', '頁籤：其他設備只在 nodeNames')
  assert.equal(tabs.all.find(t => t.key === 'S').label, '本機名', '頁籤：本機沒給視窗名也讀 nodeNames')
  // 沒有 nodeNames 就寫辨認線索（#1829）
  assert.equal(groupItems(bare, 'device', { selfNode: 'S' }).find(g => g.node === 'A').label, '電腦（A）')
})

test('#1803 守門：電腦版左上角的設備名只顯示不能改（list.html 沒有輸入欄、list.js 沒有 commitNick）；手機個人頁不寫死「這支手機」', () => {
  const html = read('ui/pages/list/list.html'), js = jsSource('ui/pages/list/list.js'), m = read('ui/pages/m/m.html')
  assert.doesNotMatch(js, /commitNick|nickText/, '電腦版沒有第二個改名入口')
  // 全 ui：能編輯設備名的 v-model 只剩設備頁的改名框（手機 dn.text、電腦設定頁 renameText）
  for (const f of uiFiles('ui').filter(x => /\.(html|mjs|js)$/.test(x) && !x.endsWith('cloud-invite.mjs') && !x.endsWith('cloud-panel.mjs') && !x.endsWith('onboard-card.mjs') && !x.endsWith('settings-panel.mjs') && !x.endsWith('device-detail.mjs'))) {   // 設備詳情元件（#1763 C7b-1，原本在 settings-panel）的改名框就是那唯一的入口    // 雲端代理的改名（cloud_agent_rename）是另一個功能；首次引導取名字走同一條 renameDevice，只出現一次，不算第二個入口
    const s = read(f).replace(/\/\/.*$/gm, '')
    for (const mm of s.matchAll(/v-model="([^"]*)"[^>]*(?:aria-label|class)="[^"]*(?:設備名|設備的名字|nick-input)/g)) assert.fail(`${f} 還有可編輯的設備名欄位：${mm[1]}`)
  }
  // 手機與電腦的「個人」頁都不准出現設備名稱的欄位或按鈕：文字標籤只准出現在設備頁（手機 .m-dv 區、電腦設定「設備」頁）與首次引導
  const profileSrc = read('ui/parts/profile-panel.mjs')   // 手機「個人」頁的畫面在共用元件 AsnProfilePanel（#1763 C5）
  const personalM = profileSrc.slice(profileSrc.indexOf('我的名字'), profileSrc.indexOf('m-logout'))
  assert.ok(personalM.length > 200, '找得到手機個人頁那一段')
  assert.doesNotMatch(personalM, /設備名稱|設備的名字|這台設備的名稱/, '手機個人頁不能有設備名稱')
  // 電腦版沒有「個人」設定頁（帳號名稱在左上角與登入面板）；也不能有「到設備頁改名」連結或第二處設備名稱說明
  for (const f of ['ui/pages/list/list.html', 'ui/pages/list/list.js', 'ui/lib/settings/settings-panel.mjs']) assert.doesNotMatch((f === 'ui/pages/list/list.js' ? jsSource(f) : read(f)), /到設備頁改名|設備名稱只在設備頁|goDeviceRename|selfDevName/, `${f} 不能有第二處設備名稱入口或說明（#1855）`)
})

test('#1803 名字被規則擋下不能靜默：後台已改、本機寄信名字沒換成時，畫面說原因並寫 log；對齊換不成同樣要說', async () => {
  const { windowRenameFailedNote, alignFailedNote } = await import('../../ui/lib/device/device-rename.mjs')
  const info = { window_name: 'P-ASN', old_names: [] }, me = { nick: 'P-ASN' }, notes = [], logs = []
  const core = { setWindowName() { throw new Error('不該被叫') } }
  const r = { ok: true, name: '家用收發室', window_rename_failed: '這個名字是保留給系統通知的' }
  assert.equal(followSelfRename({ info, core, me }, r, t => notes.push(t), (...a) => logs.push(a.join(' '))), false)
  assert.equal(info.window_name, 'P-ASN', '本機視窗名沒動')
  assert.deepEqual(notes, [windowRenameFailedNote('家用收發室', '這個名字是保留給系統通知的')])
  assert.match(notes[0], /家用收發室/)
  assert.match(notes[0], /保留給系統通知/)
  assert.match(notes[0], /請改用別的名字/, '要說怎麼辦')
  assert.ok(logs.length === 1 && logs[0].includes('保留給系統通知'), '要寫進 ui.log')
  const n2 = [], l2 = []
  await alignDeviceName(async () => ({ state: 'failed', name: '設備頁名', reason: '名字不能含控制字元' }), { info, core, me }, t => n2.push(t), (...a) => l2.push(a.join(' ')))
  assert.deepEqual(n2, [alignFailedNote('設備頁名', '名字不能含控制字元')])
  assert.equal(l2.length, 1)
  // 手機的改名結果要把這個旗標帶到畫面
  const { makeKnownPeers } = await import('../../ui/lib/mobile/mobile-known-peers.mjs')
  const kp = makeKnownPeers({ invoke: async () => ({ ok: true, name: 'x', changed: true, window_rename_failed: '原因' }) })
  assert.equal((await kp.rename('P', 'x')).windowRenameFailed, '原因')
  // Rust 兩處都要回這個旗標／狀態
  const lib = srcModule('lib.rs')
  assert.match(lib, /v\["window_rename_failed"\] = Value::String\(e\)/)
  assert.match(lib, /"state": "failed", "name": n, "reason": e/)
})

test('#1803 首次引導連不上或沒簽章時不卡住：名字先存本機、說「連上後會自動套用」，之後補送；名字不合規則照舊擋', async () => {
  const { setDeviceNameOnboard, syncPendingDeviceName, PENDING_NOTE, PENDING_KEY } = await import('../../ui/lib/device/device-rename.mjs')
  const mkStore = init => { let v = init; return { load: async () => v, save: async x => { v = x }, patch: async f => { const d = { ...(v ?? {}) }; for (const [k, x] of Object.entries(f)) { if (x === null) delete d[k]; else d[k] = x } v = d }, get: () => v } }
  // 離線：存本機、回 deferred
  const st = mkStore({ other: 1 })
  const off = await setDeviceNameOnboard(async () => { throw '改名沒成功，請稍後再試' }, st, { node: 'P', name: ' 測試手機 ' })
  assert.deepEqual(off, { deferred: true, note: PENDING_NOTE })
  assert.deepEqual(st.get(), { other: 1, [PENDING_KEY]: '測試手機' })
  // 沒登入簽章
  const st2 = mkStore(null)
  assert.equal((await setDeviceNameOnboard(async () => { throw '要先登入 ASN 帳號才能改設備名稱' }, st2, { node: 'P', name: 'x' })).deferred, true)
  // 名字不合規則：丟錯讓人改（改了也不會成功，不存）
  const st3 = mkStore({})
  const coded = (code, msg) => Object.assign(new Error(msg), { code })
  await assert.rejects(setDeviceNameOnboard(async () => { throw coded('rename:invalid_name', '名字不合規則：1～40 字') }, st3, { node: 'P', name: '指紋' }), /不合規則/)
  assert.deepEqual(st3.get(), {})
  // 後台改好、本機寄信名字被擋：不讓引導往下走
  await assert.rejects(setDeviceNameOnboard(async () => ({ ok: true, name: 'x', window_rename_failed: '保留字' }), mkStore({}), { node: 'P', name: 'x' }), /保留字/)
  // 補送：成功清掉並套用；失敗留著
  const info = { window_name: 'P-ASN', old_names: [] }, me = { nick: '' }, core = { setWindowName() {} }
  const st4 = mkStore({ done: true, [PENDING_KEY]: '測試手機' })
  const sent = []
  await syncPendingDeviceName(async (c, a) => { sent.push([c, a]); return { ok: true, name: a.name, self_renamed: true, window_name: a.name } }, st4, { info, core, me }, { node: 'P' })
  assert.deepEqual(sent, [['device_rename', { node: 'P', name: '測試手機' }]])
  assert.deepEqual(st4.get(), { done: true }, '補送成功就清掉')
  assert.equal(info.window_name, '測試手機')
  const st5 = mkStore({ [PENDING_KEY]: '測試手機' })
  assert.equal(await syncPendingDeviceName(async () => { throw '連不上' }, st5, { info, core, me }, { node: 'P', log: () => {} }), null)
  assert.equal(st5.get()[PENDING_KEY], '測試手機', '還是送不出去就留著下次再試')
  assert.equal(await syncPendingDeviceName(async () => { throw 'x' }, mkStore({}), { info, core, me }, { node: 'P' }), null, '沒有待補的就什麼都不做')
  // 接線：兩個引導頁都走這條、卡片會顯示說明
  assert.match(read('ui/pages/onboard/onboard.js'), /setDeviceNameOnboard\(invoke, flag,/)
  assert.match(jsSource('ui/pages/m/m.js'), /setDeviceNameOnboard\(invoke, store\(ONBOARD_STORE\)/)
  assert.match(read('ui/lib/onboard/onboard-card.mjs'), /r\.deferred === true && r\.note/)
  for (const f of ['ui/pages/list/list.js', 'ui/pages/m/m.js']) assert.match(jsSource(f), /syncPendingDeviceName\(invoke, store\(ONBOARD_STORE\)/, `${f} 啟動時補送`)
})

test('#1840 改名錯誤照代號分類：每一類代號對到該有的行為，文字改了也不會分錯', async () => {
  const { setDeviceNameOnboard, renameDevice, RENAME_CODE, RENAME_FINAL_CODES, PENDING_KEY } = await import('../../ui/lib/device/device-rename.mjs')
  const mkStore = init => { let v = init; return { load: async () => v, save: async x => { v = x }, patch: async f => { const d = { ...(v ?? {}) }; for (const [k, x] of Object.entries(f)) { if (x === null) delete d[k]; else d[k] = x } v = d }, get: () => v } }
  const coded = (code, msg) => Object.assign(new Error(msg), { code })
  // 與 Rust 的 CODE_RENAME_* 同一組（relay.rs）
  const rs = srcModule('relay.rs')
  for (const c of Object.values(RENAME_CODE)) assert.ok(rs.includes(`"[${c}]"`), `relay.rs 要有 [${c}]`)
  // 改了也不會成功的（名字不合規則、後台還不支援）：丟錯讓人處理、不存本機
  for (const code of RENAME_FINAL_CODES) {
    const st = mkStore({})
    await assert.rejects(setDeviceNameOnboard(async () => { throw coded(code, '隨便一句話，和代號無關') }, st, { node: 'P', name: 'x' }), /隨便一句話/, code)
    assert.deepEqual(st.get(), {}, `${code} 不存本機`)
  }
  assert.deepEqual([...RENAME_FINAL_CODES].sort(), [RENAME_CODE.invalidName, RENAME_CODE.unsupported].sort())
  // 其餘類別（沒簽章、登入過期、太頻繁、連不上）：先存本機、說連上後套用；就算文案恰好含「不能」「保留」「不合規則」也一樣
  for (const code of [RENAME_CODE.unsigned, RENAME_CODE.loginExpired, RENAME_CODE.rateLimited, RENAME_CODE.failed]) {
    const st = mkStore({})
    const r = await setDeviceNameOnboard(async () => { throw coded(code, '名字不合規則、不能、保留、1～40') }, st, { node: 'P', name: ' 好名 ' })
    assert.equal(r.deferred, true, code)
    assert.equal(st.get()[PENDING_KEY], '好名', code)
  }
  // 沒有代號（舊版後端、系統錯誤）：不靠文字猜，一律當暫時性、先存本機
  const st = mkStore({})
  assert.equal((await setDeviceNameOnboard(async () => { throw '名字不合規則：1～40 字' }, st, { node: 'P', name: 'x' })).deferred, true, '沒代號不比對文字')
  // renameDevice 保留代號給呼叫端
  await assert.rejects(renameDevice(async () => { throw coded('rename:rate_limited', '改名太頻繁') }, { node: 'P', name: 'x' }), e => e.code === 'rename:rate_limited' && /太頻繁/.test(e.message))
  await assert.rejects(renameDevice(async () => { throw '字串錯誤' }, { node: 'P', name: 'x' }), e => e.code === undefined && e.message === '字串錯誤')
})

test('#1840 守門：改名的前端不准再用正規表示式比對錯誤的中文；invoke 出口認得 rename 代號', () => {
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const src = strip(read('ui/lib/device/device-rename.mjs'))
  // 正規表示式字面值（含 .test／.match／replace）裡不能有中文
  const regexLiterals = src.match(/(?<![\w)\]'"`])\/(?![/*])(?:\\.|\[[^\]]*\]|[^/\n\\])+\/[a-z]*/g) ?? []
  const withCjk = regexLiterals.filter(r => /[　-鿿＀-￯]/.test(r))
  assert.deepEqual(withCjk, [], '改名的分類只能看 err.code')
  assert.ok(!/\.(message|toString\(\))\s*\)?\s*\.?(includes|startsWith|match)\(/.test(src), '不准用 includes／match 比對 e.message')
  assert.match(read('ui/lib/core/tauri.mjs'), /\\\[\(settings\|report\|rename\|auth\|stt\):/, 'invoke 出口要拆 rename 代號')
})

test('#1839 首次引導存的待送名字，不能蓋掉之後在設備頁改的新名字（兩道防線）', async () => {
  const { setDeviceNameOnboard, syncPendingDeviceName, renameDeviceFromPage, PENDING_KEY, PENDING_BASE_KEY } = await import('../../ui/lib/device/device-rename.mjs')
  const mkStore = init => { let v = init; return { load: async () => v, save: async x => { v = x }, patch: async f => { const d = { ...(v ?? {}) }; for (const [k, x] of Object.entries(f)) { if (x === null) delete d[k]; else d[k] = x } v = d }, get: () => v } }
  const mk = () => ({ info: { window_name: '舊預設名', old_names: [] }, me: { nick: '' }, core: { setWindowName() {}, nodeNames: {} } })
  const offline = async () => { throw '改名沒成功，請稍後再試' }
  // 第一道：引導離線存待送 → 設備頁改名成功 → 待送被清掉 → 補送什麼都不送
  {
    const st = mkStore({ done: true }), ctx = mk()
    await setDeviceNameOnboard(offline, st, { node: 'P', name: '引導取的名', base: '舊預設名' })
    assert.equal(st.get()[PENDING_KEY], '引導取的名')
    const sent = []
    await renameDeviceFromPage(async (c, a) => { sent.push(a.name); return { ok: true, name: a.name } }, st, { node: 'P', name: '設備頁新名' })
    assert.deepEqual(st.get(), { done: true }, '改名成功就清掉待送名字與基準')
    ctx.core.nodeNames = { P: '設備頁新名' }
    assert.equal(await syncPendingDeviceName(async (c, a) => { sent.push(a.name); return { ok: true, name: a.name } }, st, ctx, { node: 'P' }), null)
    assert.deepEqual(sent, ['設備頁新名'], '補送不能再送出舊的引導名字')
  }
  // 改名失敗時不清待送（還沒改成）
  {
    const st = mkStore({ [PENDING_KEY]: '引導取的名', [PENDING_BASE_KEY]: '舊預設名' })
    await assert.rejects(renameDeviceFromPage(offline, st, { node: 'P', name: 'x' }))
    assert.equal(st.get()[PENDING_KEY], '引導取的名')
  }
  // 第二道：待送還在，但後台名字已被改過（例如在別台改）→ 不送、清掉、寫 log
  {
    const st = mkStore({ [PENDING_KEY]: '引導取的名', [PENDING_BASE_KEY]: '舊預設名' }), ctx = mk(), logs = []
    ctx.core.nodeNames = { P: '別台改的新名' }
    const sent = []
    assert.equal(await syncPendingDeviceName(async (c, a) => { sent.push(a); return { ok: true } }, st, ctx, { node: 'P', log: (...a) => logs.push(a.join(' ')) }), null)
    assert.deepEqual(sent, [], '後台已被改過就不送')
    assert.deepEqual(st.get(), {}, '待送名字清掉')
    assert.ok(logs.length === 1 && logs[0].includes('別台改的新名'), '要寫 log 說明原因')
  }
  // 沒改過名：後台名字還是當初那個 → 照常補送
  {
    const st = mkStore({ [PENDING_KEY]: '引導取的名', [PENDING_BASE_KEY]: '舊預設名' }), ctx = mk()
    ctx.core.nodeNames = { P: '舊預設名' }
    const sent = []
    const r = await syncPendingDeviceName(async (c, a) => { sent.push(a.name); return { ok: true, name: a.name, self_renamed: true, window_name: a.name } }, st, ctx, { node: 'P' })
    assert.deepEqual(sent, ['引導取的名'], '沒改過名照常補送')
    assert.equal(r.ok, true)
    assert.deepEqual(st.get(), {})
    // 名單還沒讀到後台名字時也照常補送
    const st2 = mkStore({ [PENDING_KEY]: 'y' }); const s2 = []
    await syncPendingDeviceName(async (c, a) => { s2.push(a.name); return { ok: true, name: a.name } }, st2, mk(), { node: 'P' })
    assert.deepEqual(s2, ['y'])
  }
  // 接線：電腦設備頁與手機設備頁都走會清待送的入口，引導把基準名字存下來
  assert.match(jsSource('ui/pages/list/list.js'), /renameDeviceFromPage\(invoke, store\(ONBOARD_STORE\)/)
  assert.match(read('ui/lib/mobile/mobile-known-peers.mjs'), /renameDeviceFromPage\(invoke, pendingStore \?\? tauriStore\(ONBOARD_STORE\)/)
  for (const f of ['ui/pages/m/m.js', 'ui/pages/onboard/onboard.js']) assert.match(jsSource(f), /base: info\.window_name/, `${f} 引導存基準名字`)
})
