import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vue, answers, listHtml, settle, win } from '../helpers/list-page-rig.mjs'
import { memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const now = new Date().toISOString()
const row = (id, name, agents, more = {}) => ({
  id, name, kind: 'claude', machine: '電腦', last_seen_at: now, created_at: now, offline_agents: [], archived_keys: [],
  agents: agents.map(a => ({ name: a, status: 'idle', engine: 'claude', detail: null, partner_id: `p_${Buffer.from(id + a).toString('hex').padEnd(20, '0').slice(-20)}` })),
  asn: [{ window_name: 'ASN', status: 'online', version: '0.4.20' }], ...more,
})
const A = 'n_aaaa1111', B = 'n_bbbb2222', C = 'n_cccc3333', WEB = 'n_wwww4444'
const PAIR = [row(A, 'ubuntu', ['小白', '阿福']), row(B, 'ubuntu', ['小白']), row(C, '書房電腦', ['小花'])]
let members = PAIR
answers.relay_list = () => ({ members })
const launcher = { profiles: [{ id: 'claude', label: 'Claude', engine: 'claude' }], cwd_allow: ['/root/x'], max_per_hour: 6 }
answers.relay_launchers = () => ({ machines: members.map(m => ({ node: m.id, name: m.name, platform: 'linux', online: true, launcher })), launches: [] })

const pd = await import('../../ui/pages/list/partner-dialog.mjs')
const at = await import('../../ui/pages/list/ads-terms.mjs')
const page = await import('../../ui/pages/list/core-roster.mjs')
const ls = await import('../../ui/pages/list/launch-state.mjs')
const { devPrefs } = await import('../../ui/pages/list/startup-prefs.mjs')
const { launchDevices } = await import('../../ui/lib/mobile/mobile-launch.mjs')
const { buildDeviceTree } = await import('../../ui/lib/device/device-tree.mjs')
const { deviceNameOf, joinKnown, removedDevices, withDeviceLabels } = await import('../../ui/lib/device/device-known.mjs')
const { createReplaceFlow, newReplaceState, replaceCardsView } = await import('../../ui/lib/device/device-replace.mjs')
const { nodeLabelOf, shortDevice } = await import('../../ui/lib/account/account-roster.mjs')
const { rosterShownGroups } = await import('../../ui/lib/chat/search.mjs')
const { aiChoices, aiRowInfo } = await import('../../ui/lib/rooms/groups.mjs')
const { opDialogText } = await import('../../ui/lib/partner/partner-ops-ui.mjs')
const { nickWithDevice } = await import('../../ui/lib/roster/twin-device.mjs')
const { AsnCore } = await import('../../ui/lib/core/core.mjs')
const { useNarrowAsks } = await import('../../ui/pages/list/use-narrow-asks.mjs')
const { rig: loginRig } = await import('../helpers/relogin-rig.mjs')
const kit = await import('../../ui/lib/core/ui-kit.mjs')
const { AsnDialog } = await import('../../ui/lib/core/dialog.mjs')
const { AsnLaunchStage } = await import('../../ui/parts/launch-stage.mjs')
const { AsnChoiceCard } = await import('../../ui/parts/choice-card.mjs')

const load = async (list, removed = []) => {
  members = list
  devPrefs.deviceRemoved = []
  await page.core.refreshRoster()
  await settle()
  devPrefs.deviceRemoved = removed
  await ls.refreshLaunchers()
  await settle()
}
const treeNow = () => buildDeviceTree({ friends: page.friends.value, nodeNames: page.nodeNames.value, realNames: page.realNames?.value, nodeKinds: page.nodeKinds.value, nodeOrder: page.nodeOrder.value, removed: devPrefs.deviceRemoved, selfNode: 'self' })
const labels = () => Object.fromEntries(treeNow().filter(d => d.key !== 'self').map(d => [d.key, d.label]))
const partners = () => page.friends.value.filter(f => f.partnerId)

await page.core.start().catch(() => {})

test('開夥伴的選設備與第 3 步：同名的兩台後面有代號末 4 碼，按哪一台就寫哪一台', async t => {
  await load(PAIR)
  const template = listHtml.match(/<asn-dialog v-if="partnerDlg.open"[\s\S]*?<\/asn-dialog>/)[0].replaceAll('&amp;', '&')
  const box = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp({ components: { ...kit, AsnDialog, AsnLaunchStage, AsnChoiceCard }, setup: () => ({ ...pd, ...at, launchDeviceRows: pd.launchDeviceRowsList, launchDisableReason: pd.launchDisableReasonFor, LAUNCH_DEVICES_TEXT: { none: '' }, rosterGap: null, selfNode: 'self', PARTNER_NAME_MAX: 60, CWD_EMPTY_HINT: '', LAUNCH_ACTION_TEXT: {} }), template })
  app.mount(box)
  t.after(() => { pd.partnerDlg.open = false; app.unmount(); box.remove() })
  pd.openPartnerDlg()
  await settle()
  const shown = [...win.document.querySelectorAll('.pdevice')].map(b => b.textContent.replace(/\s+/g, ' ').trim())
  assert.deepEqual(shown.slice(1), ['書房電腦', 'ubuntu（1111）', 'ubuntu（2222）'])
  pd.pickPartnerDevice(B)
  pd.partnerDlg.step = 3
  await settle()
  assert.equal(win.document.querySelector('.partner-node').textContent, '設備：ubuntu（2222）')
  assert.equal(pd.partnerDlg.node, B, '送出去的還是代號')
})

test('手機選設備、設備清單、頁籤、分組、帳號列都分得出來；沒重複的照舊', async () => {
  await load(PAIR)
  const want = { [A]: 'ubuntu（1111）', [B]: 'ubuntu（2222）', [C]: '書房電腦' }
  assert.deepEqual(labels(), want)
  const phone = launchDevices(page.friends.value, { selfNode: 'self', nodeNames: page.nodeNames.value, nodeOrder: page.nodeOrder.value, machines: {} })
  assert.deepEqual(Object.fromEntries(phone.map(d => [d.key, d.label])), want)
  const groups = rosterShownGroups(page.friends.value, { groupDim: 'device', tabDim: 'none', tabKey: null, selfNode: 'self', nodeNames: page.nodeNames.value, plainText: s => s })
  assert.deepEqual(Object.fromEntries(groups.filter(g => g.kind === 'device').map(g => [g.node, g.label])), want)
  const label = nodeLabelOf(page.friends.value, { nodeNames: page.nodeNames.value })
  assert.deepEqual([A, B, C].map(label), Object.values(want))
})

test('名單補的設備名、關閉視窗的確認、群組的成員清單', async () => {
  await load(PAIR)
  assert.deepEqual(partners().map(nickWithDevice).sort(), ['小白（ubuntu（1111））', '小白（ubuntu（2222））', '小花', '阿福'].sort())
  const at2 = partners().find(f => f.node === B)
  assert.match(JSON.stringify(opDialogText('close', at2.nick, at2.device, 'claude', {})), /ubuntu（2222）/)
  const rows = aiChoices(page.friends.value).map(c => [c.key.split('~')[0], aiRowInfo(c).device])
  assert.deepEqual(rows.filter(r => r[0] === A).map(r => r[1]), ['ubuntu（1111）', 'ubuntu（1111）'])
  assert.deepEqual(rows.filter(r => r[0] === C).map(r => r[1]), ['書房電腦'])
})

test('帳號列的額度來源把長名字截短時，末 4 碼留著', () => {
  assert.equal(shortDevice('ubuntu（1111）', 8, A), 'ubuntu（1111）')
  assert.equal(shortDevice('good-workstation（1111）', 8, A), 'good-wor（1111）')
  assert.equal(shortDevice('good-workstation', 8, A), 'good-wor')
})

test('已移除的那台不算重複：換新電腦沿用舊名字，現在這台照舊只寫名字，舊的那台看得出是哪一台', async () => {
  const off = r => ({ ...r, agents: [], asn: [] })
  const rest = [off(PAIR[0]), PAIR[1], PAIR[2]]
  await load(rest, [A])
  assert.deepEqual(devPrefs.deviceRemoved, [A])
  assert.deepEqual(labels(), { [A]: 'ubuntu（1111）', [B]: 'ubuntu', [C]: '書房電腦' })
  devPrefs.deviceRemoved = []
  await settle()
  assert.equal(labels()[B], 'ubuntu（2222）', '恢復以後馬上又是兩台')
  await load([off(PAIR[0]), off(PAIR[1]), PAIR[2]], [A, B])
  assert.deepEqual([labels()[A], labels()[B]], ['ubuntu（1111）', 'ubuntu（2222）'], '兩台都移除了，恢復時也要認得出來')
})

test('網頁登入不是設備，名字一樣也不算重複', async () => {
  await load([PAIR[0], row(WEB, 'ubuntu', [], { kind: 'web', machine: '網頁' }), PAIR[2]])
  assert.equal(labels()[A], 'ubuntu')
  assert.equal(deviceNameOf(WEB, { nodeNames: page.nodeNames.value }), 'ubuntu')
})

test('只改顯示：存進檔案的設備名、後台記的名字、清單先後都不變', async () => {
  const store = memStore()
  const core = new AsnCore({ transport: { list: async () => ({ members: PAIR }), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', log: () => {} })
  await core.start()
  for (const f of core.friends.values()) f.known = true
  await core.flush()
  await core.stop()
  const saved = JSON.stringify(await store.load())
  assert.match(saved, /"device":"ubuntu"/)
  assert.doesNotMatch(saved, /ubuntu（/)
  assert.deepEqual(core.nodeNames, { [A]: 'ubuntu', [B]: 'ubuntu', [C]: '書房電腦' })
  assert.deepEqual(core.nodeOrder, [C, A, B])
})

test('名單還沒讀到時，存檔裡的兩台同名設備也分得出來', () => {
  const snap = withDeviceLabels({ nodeNames: {}, nodeKinds: {}, selfNode: 'ME', friends: [{ node: A, device: 'ubuntu' }, { node: B, device: 'ubuntu' }, { node: C, device: '書房電腦' }] })
  assert.deepEqual(snap.friends.map(f => f.device), ['ubuntu（1111）', 'ubuntu（2222）', '書房電腦'])
})

test('名單上已經沒有的舊設備只標它自己，現在用的那台照舊', () => {
  const snap = withDeviceLabels({ nodeNames: { [B]: 'ubuntu' }, nodeKinds: {}, selfNode: 'ME', friends: [{ node: A, device: 'ubuntu' }, { node: B, device: 'ubuntu' }] })
  assert.deepEqual(snap.friends.map(f => f.device), ['ubuntu（1111）', 'ubuntu'])
  assert.deepEqual(snap.nodeNames, { [B]: 'ubuntu' })
})

test('改名框帶的是真的名字，不把末 4 碼存回去', async () => {
  await load(PAIR)
  assert.deepEqual(treeNow().filter(d => d.key === A).map(d => [d.label, d.realLabel, d.named]), [['ubuntu（1111）', 'ubuntu', true]])
})

test('認得的紀錄照代號對到那一台；同名舊紀錄照舊併進現在那一列；只剩紀錄的兩台同名也分得出來', async () => {
  await load(PAIR)
  const peer = (node, label) => ({ id: node, node, label, firstSeenMs: 0 })
  assert.equal(joinKnown(treeNow(), [peer(A, 'ubuntu')]).byNode[A].label, 'ubuntu（1111）')
  assert.equal(joinKnown(treeNow(), [peer(C, '書房電腦')]).byNode[C].label, '書房電腦')
  assert.deepEqual(removedDevices(treeNow(), [peer('n_dddd5555', 'ubuntu')]).items, [])
  const gone = removedDevices(treeNow(), [peer('n_dddd5555', '舊筆電'), peer('n_eeee6666', '舊筆電'), peer('n_ffff7777', '平板')]).items
  assert.deepEqual(gone.map(x => [x.label, x.peer.label]), [['舊筆電（5555）', '舊筆電（5555）'], ['舊筆電（6666）', '舊筆電（6666）'], ['平板', '平板']])
})

test('從手機替那台授權：標題看得出是哪一台，記下來的名字與比對還是後台的名字', async () => {
  const r = loginRig({ state: { trusted: false, paired: false } })
  const nav = Vue.reactive({ sheet: '' })
  const asks = useNarrowAsks({
    reactive: Vue.reactive, enabled: () => false, drawerEnabled: () => true, askApi: {}, accountAuth: r.api, verifyApi: { challenge: async () => ({ state: 'ok', id: 'CH1', options: [] }) },
    openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => true, visible: () => true, bellTaps: [], onAuthorized: () => {}, setIntervalFn: () => 0,
    deviceName: () => 'ubuntu（1111）', realLabel: () => 'ubuntu', sheetNav: { nav, push: () => true, gate: { busy: () => false, whenSettled: async () => {} } },
  })
  asks.openRelogin({ node: A, label: 'ubuntu（1111）', account: 'a@x.test', route: 'device' })
  await settle()
  const { state, press, claims } = asks.reloginDrawer
  assert.equal(state.label, 'ubuntu（1111）')
  await press('next')
  assert.deepEqual(r.w.calls.find(c => c[0] === 'nodeKey'), ['nodeKey', A, 'ubuntu'], '這個名字會寫進這支手機記住的設備')
  assert.equal(claims({ nodeName: 'ubuntu', program: 'Claude Code 授權' }), true, '後台的請求只帶原本的名字')
  assert.match(jsSource('ui/pages/list/list.js'), /realLabel: node => displayDeviceName\(realNames\.value\[node\]\)/)
})

test('新設備取代卡：同名的看得出是哪一台，沿用的名字寫原本的', async () => {
  const cards = { cards: [{ node: A, name: 'ubuntu', platform: 'linux', candidates: [{ node: B, name: 'ubuntu', last_seen: null, renames: true }, { node: C, name: '書房電腦', last_seen: null, renames: true }] }] }
  const [c] = replaceCardsView(cards)
  assert.match(c.intro, /「ubuntu（1111）」是第一次連上/)
  assert.deepEqual(c.candidates.map(x => x.label), ['ubuntu（2222）', '書房電腦'])
  assert.equal(c.explain, '取代後，ubuntu（2222） 會移到「已移除的設備」，可以恢復；新的這台沿用「ubuntu」這個名字。')
  const state = newReplaceState()
  const sent = []
  const flow = createReplaceFlow({ state, api: { candidates: async () => cards, replace: async (...a) => { sent.push(a); return { renamed: true } } }, log: () => {} })
  await flow.load()
  await flow.replace(A, B)
  assert.deepEqual(sent, [[A, B]])
})
