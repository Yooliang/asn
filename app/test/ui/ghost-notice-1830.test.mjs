// #1830：「通知」對話不是設備。設備頁（手機與電腦）不能多出一列「未命名設備・電腦・在線・沒回報」；
// 設備在線只認明確的在線狀態；設備順序裡不是節點的鍵（notice）讀與存都忽略。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { noticeFriend } from '../../ui/lib/notice/notice.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { launchDeviceRows } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { launchDevices } from '../../ui/lib/mobile/mobile-launch.mjs'
import { DEVICE_LIVE_STATUSES, buildFriends, isDeviceLiveStatus } from '../../ui/lib/roster/roster.mjs'
import { REASON, launchEligibility } from '../../ui/lib/mobile/mobile-launch.mjs'
import { deviceTabs } from '../../ui/lib/roster/tabs.mjs'
import { applyDeviceOrder, isDeviceHidden, deviceFieldsFromSaved, deviceFieldsToSave, deviceFriends, isDeviceOnline, normalizeKeys, pruneRemoved } from '../../ui/lib/device/device-order.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const F = (node, device, status = 'online', extra = {}) => ({ id: `${node}/a`, node, device, agent: 'a', nick: 'a', engine: 'claude', status, ...extra })
const real = [F('H', '家用機'), F('W', '工作機', 'offline')]
const withNotice = [...real, noticeFriend({ unread: 0 })]
const keys = rows => rows.map(r => r.key)

test('#1830 設備樹（電腦版）：有通知對話也不多一列', () => {
  const o = { selfNode: 'H', nodeOrder: ['H', 'W'] }
  assert.deepEqual(keys(buildDeviceTree({ ...o, friends: withNotice })), keys(buildDeviceTree({ ...o, friends: real })))
  assert.ok(!keys(buildDeviceTree({ ...o, friends: withNotice })).includes('notice'))
})

test('#1830 設備樹（手機版 acctDeviceTree）：有通知對話也不多一列', () => {
  const o = { selfNode: 'P', nodeOrder: ['P', 'H'] }
  const fr = [F('P', '手機'), F('H', '家用機'), noticeFriend()]
  assert.deepEqual(keys(acctDeviceTree({ ...o, friends: fr })), ['P', 'H'])
})

test('#1830 開新夥伴的設備清單（電腦 launchDeviceRows、手機 launchDevices）也不列通知', () => {
  assert.ok(!keys(launchDeviceRows(withNotice, { selfNode: 'H' })).includes('notice'))
  assert.ok(!launchDevices(withNotice, { selfNode: 'P', nodeOrder: ['H', 'notice'] }).map(r => r.key).includes('notice'))
})

test('#1830 已併進通知的舊列也不是設備', () => {
  assert.deepEqual(deviceFriends([F('X', 'x', 'online', { mergedInto: 'notice:me' }), F('H', 'h')]).map(f => f.node), ['H'])
})

test('#1830 在線只認明確的在線狀態：none、空值、不認得的值、offline 都不算', () => {
  for (const status of ['none', '', undefined, null, 'offline', 'weird', 'ONLINE ']) {
    assert.equal(isDeviceOnline('X', [{ ...F('X', 'x'), status }], { selfNode: 'H' }), false, String(status))
    assert.equal(isDeviceLiveStatus(status), false, String(status))
  }
  for (const status of DEVICE_LIVE_STATUSES) assert.equal(isDeviceOnline('X', [{ ...F('X', 'x'), status }], { selfNode: 'H' }), true, status)
})

test('#1830 名單產出的在線狀態全在白名單裡（buildFriends 不會產出白名單外的在線狀態）', () => {
  const members = [{ id: 'N', name: 'n', agents: ['online', 'busy', 'working', 'waiting', 'stopped', 'idle', 'zzz'].map((s, i) => ({ name: `a${i}`, status: s })) }, { id: 'M', name: 'm', agents: [{ name: 'p #1', kind: 'process' }] }]
  for (const f of buildFriends(members, {})) assert.equal(isDeviceLiveStatus(f.status), true, `${f.agent}:${f.status}`)
})

test('#1830 永久移除的自動解除：status none 不算活過來', () => {
  assert.deepEqual(pruneRemoved(['N1'], [{ id: 'N1/a', node: 'N1', status: 'none' }], { selfNode: 'H' }), ['N1'], 'none 不算活過來')
})

test('#1830 設備順序：notice 讀與存都忽略，其他照舊', () => {
  assert.deepEqual(normalizeKeys(['A', 'notice', 'B', 'A']), ['A', 'B'])
  const saved = { deviceOrder: ['notice', 'B'], deviceShown: ['notice'], deviceRemoved: ['A', 'notice'] }
  const read = deviceFieldsFromSaved(saved)
  assert.deepEqual([read.deviceOrder, read.deviceShown, read.deviceRemoved], [['B'], [], ['A']])
  const wrote = deviceFieldsToSave({ deviceOrder: ['notice', 'B'], deviceShown: [], deviceRemoved: [] })
  assert.deepEqual(wrote.deviceOrder, ['B'])
  const rows = [{ key: 'H' }, { key: 'A' }, { key: 'B' }]
  assert.deepEqual(applyDeviceOrder(rows, { selfNode: 'H', deviceOrder: ['notice', 'B', 'A'] }).map(r => r.key), ['H', 'B', 'A'])
})

test('#1830 守門：手機與電腦的設備列都經過同一個過濾函式 deviceFriends，沒有各寫一份', () => {
  const src = f => readFileSync(new URL(`../../ui/lib/${f}`, import.meta.url), 'utf8')
  for (const f of ['device/device-tree.mjs', 'partner/partner-launch-ui.mjs', 'mobile/mobile-launch.mjs', 'roster/tabs.mjs']) assert.match(src(f), /deviceFriends\(/, f)
  assert.match(src('mobile/mobile-acct.mjs'), /buildDeviceTree\(/, '手機設備樹走 buildDeviceTree')
  assert.match(jsSource('ui/pages/list/list.js'), /buildDeviceTree\(/, '電腦設備樹走 buildDeviceTree')
  // 設備在線／隱藏／自動解除只看 isLiveStatus，不再各自寫 status !== 'offline'
  assert.doesNotMatch(src('device/device-order.mjs'), /status !== 'offline'/)
  assert.doesNotMatch(src('partner/partner-launch-ui.mjs'), /status !== 'offline'/)
  assert.doesNotMatch(src('mobile/mobile-launch.mjs'), /f.node === node && f.status !== 'offline'/, '手機開新夥伴的在線判斷走 isDeviceOnline')
  assert.doesNotMatch(src('roster/tabs.mjs'), /isNotice === true|mergedInto/, 'deviceTabs 不自己寫通知過濾，走 deviceFriends')
})

test('#1830 守門：isDeviceLiveStatus（stopped 也算在線）只有設備層級的檔案可以引用，不能拿來判斷夥伴能不能收信', () => {
  // 搬進 pages/<頁>/、lib/<組>/ 後（#2479 畫面批）：搬前掃 ui/ 根的 .js、ui/lib/ 這一層、scripts/；現在對應 pages/<頁>/ 裡跟頁同名的 .js（同資料夾的子模組不掃，和搬前一樣）、themes/、lib/<組>/、scripts/
  const ui = new URL('../../ui/', import.meta.url)
  // lib/ 第一層現在也有單檔（partner-id.mjs）：只把資料夾當「組」展開，lib/ 這一層本身也掃（單檔照樣檢查）
  const dirs = ['../../ui/themes/', '../../ui/lib/', ...readdirSync(new URL('pages/', ui)).map(p => `../../ui/pages/${p}/`), ...readdirSync(new URL('lib/', ui), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => `../../ui/lib/${e.name}/`), '../smoke/', '../smoke/lib/', '../smoke/shots/', '../../../release/', '../../../build/', '../../../build/lib/', '../../../ci/', '../../../plugins/aegis/']   // 4b：原本 scripts/ 第一層的腳本搬到這幾個資料夾
  const allowed = new Set(['roster.mjs', 'device-order.mjs', 'partner-launch-ui.mjs', 'tabs.mjs', 'mobile-launch.mjs'])   // 都是設備層級的用途（設備在線、頁籤排序、開新夥伴的設備清單）
  const users = []
  for (const d of dirs) {
    for (const f of readdirSync(new URL(d, import.meta.url))) {
      if (!/\.(mjs|js)$/.test(f)) continue
      if (d.includes('/pages/') && f !== `${d.split('/').slice(-2)[0]}.js`) continue
      if (/isDeviceLiveStatus|DEVICE_LIVE_STATUSES/.test(readFileSync(new URL(d + f, import.meta.url), 'utf8'))) users.push(f)
    }
  }
  assert.deepEqual(users.filter(f => !allowed.has(f)), [], '設備在線狀態只能用在設備層級（device-order／partner-launch-ui）')
  assert.ok(users.includes('device-order.mjs') && users.includes('partner-launch-ui.mjs'))
})

const hideOpts = { selfNode: 'H' }
const away = (status, extra = {}) => ({ id: 'X/a', node: 'X', agent: 'a', nick: 'a', engine: 'claude', status, archived: true, unread: 0, ...extra })

test('#1830 行為：自動隱藏——只有 none／空值／不認得值視窗的別台設備會被隱藏，stopped 視窗代表設備還活著、不隱藏', () => {
  for (const status of ['none', '', 'weird', 'offline']) assert.equal(isDeviceHidden('X', [away(status)], hideOpts), true, String(status))
  assert.equal(isDeviceHidden('X', [away('stopped')], hideOpts), false)
  assert.equal(isDeviceHidden('X', [away('online')], hideOpts), false)
})

test('#1830 行為：launchDeviceRows 的在線排序——none 不算有人在線（排在後面），stopped 算（排在前面）', () => {
  const friends = [F('B', 'b', 'none'), F('D', 'd', 'stopped'), F('C', 'c', 'offline'), F('H', 'h', 'online')]
  assert.deepEqual(keys(launchDeviceRows(friends, { selfNode: 'H' })), ['H', 'D', 'B', 'C'])
})

test('#1830 行為：頁籤的在線排序／計數（deviceTabs）與設備頁同一份判斷', () => {
  const friends = [F('B', 'b', 'none'), F('D', 'd', 'stopped'), F('C', 'c', 'offline'), F('H', 'h', 'online')]
  const t = deviceTabs(friends, { selfNode: 'H', nodeOrder: ['H', 'B', 'D', 'C'] })
  assert.deepEqual(t.all.map(x => [x.key, x.online]), [['H', 1], ['D', 1], ['B', 0], ['C', 0]])
  assert.ok(!t.all.some(x => x.key === 'notice'))
})

test('#1830 行為：手機開新夥伴的設備可不可選——none 視窗的設備是離線，stopped 的設備不是', () => {
  const ctx = { loaded: true, signedIn: true, machines: {} }
  assert.equal(launchEligibility('X', { ...ctx, friends: [F('X', 'x', 'none')] }).reason, REASON.offline)
  assert.equal(launchEligibility('X', { ...ctx, friends: [{ ...F('X', 'x'), status: '' }] }).reason, REASON.offline)
  assert.notEqual(launchEligibility('X', { ...ctx, friends: [F('X', 'x', 'stopped')] }).reason, REASON.offline)
  assert.equal(launchEligibility('notice', { ...ctx, friends: [noticeFriend()] }).reason, REASON.offline, '通知對話不是設備')
})
