import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { UNREADABLE_TEXT } from '../../ui/lib/update/releases.mjs'
import { deviceListed, wideDeviceKept } from '../../ui/lib/settings/wide-device.mjs'
import { setNarrowPhoneCss, NARROW_PHONE_CSS_ID, NARROW_PHONE_PAGE_CSS_ID } from '../../ui/lib/settings/phone-css.mjs'
import { fid } from '../fake-relay.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { usePanelDevice } = await import('../../ui/pages/panel/use-panel-device.mjs')
const { useDevicePane } = await import('../../ui/lib/device/use-device-pane.mjs')
const { createReleasesLoader } = await import('../../ui/lib/update/releases.mjs')
const { ref, computed, reactive, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const friends = [friend('Q', '甲', { lastAt: 3 }), friend('Q', '乙', { lastAt: 2 }), friend('H', '本機的')]
const tree = () => withDeviceBuddies(buildDeviceTree({
  friends, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
  asn: { Q: [{ version: '0.3.17', status: 'online' }] },
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends, selfNode: 'H' })
const known = { peers: [{ node: 'Q', label: 'Q', fingerprint: 'aabbccddeeff00112233445566778899', firstSeenMs: Date.parse('2026-11-09T12:00:00+08:00'), loginOk: false }], ownFp: '00112233445566778899aabbccddeeff' }
const quota = { grokInstalled: false, grok: false, agy: false, extra: false, extraDirs: [], extraRefresh: false, confirm: '', busy: false, minimaxSupported: false, minimax: [], msg: '', status: {} }

const quiet = {
  api: { remoteStatus: async () => { throw new Error('offline') }, remoteRequest: async () => { throw new Error('offline') } },
  visibility: { hidden: () => true, watch: () => {} },
}

const cssLinks = () => {
  const base = document.createElement('link'), page = document.createElement('link')
  base.id = NARROW_PHONE_CSS_ID; page.id = NARROW_PHONE_PAGE_CSS_ID
  for (const l of [base, page]) { l.rel = 'stylesheet'; l.media = 'not all'; document.head.appendChild(l) }
  return { base, page, drop: () => { base.remove(); page.remove() } }
}

function panelRig({ kind = 'setting', cat = 'devices', devices = [{ key: 'H' }, { key: 'Q' }] } = {}) {
  const key = ref(cat), list = ref(devices), opened = []
  const rel = reactive({ phase: 'ok', entries: [{ version: '0.3.19', platform: 'windows', date: '2026-12-01', notes: [] }], text: '' })
  const device = usePanelDevice({ kind, key, devices: list, openChat: id => { opened.push(id) }, rel, loadRel: () => {}, ...quiet })
  return { key, list, opened, device }
}

test('#3494 獨立設定視窗什麼時候算在看設備詳情：只有設定視窗、類別是設備、選了那一台、那台還在名單裡', () => {
  const css = cssLinks()
  try {
    const r = panelRig()
    assert.equal(r.device.shown, false, '還沒選那一台')
    assert.equal(css.base.media, 'not all')
    r.device.dev = 'Q'
    assert.equal(r.device.shown, true)
    assert.equal(css.base.media, 'all', '詳情開著時才載手機樣式本體')
    assert.equal(css.page.media, 'not all', '頁面層級的規則（body 背景、#splash）不載入')
    r.key.value = 'look'
    assert.equal(r.device.dev, '', '換到別的類別，選的那一台就清掉')
    assert.equal(css.base.media, 'not all')
    r.key.value = 'devices'
    assert.equal(r.device.dev, '', '回到設備是列表，不是上次那一台')
    const guide = panelRig({ kind: 'guide' })
    guide.device.dev = 'Q'
    assert.equal(guide.device.shown, false, '指引視窗不是設備詳情')
  } finally { css.drop() }
})

test('#3494 獨立設定視窗正在看的那台從名單消失：選的那台與手機樣式一起收掉；別台消失不受影響', () => {
  const css = cssLinks()
  try {
    const r = panelRig()
    r.device.dev = 'Q'
    r.list.value = [{ key: 'H' }]
    assert.equal(r.device.dev, '')
    assert.equal(r.device.shown, false)
    assert.deepEqual([css.base.media, css.page.media], ['not all', 'not all'], '退回列表時手機樣式不能繼續開著')
    r.list.value = [{ key: 'H' }, { key: 'Q' }, { key: 'X' }]
    r.device.dev = 'H'
    r.list.value = [{ key: 'H' }, { key: 'X' }]
    assert.equal(r.device.dev, 'H', '別台出現、消失都不影響正在看的這台')
    assert.equal(css.base.media, 'all')
  } finally { css.drop() }
})

test('#3494 獨立設定視窗點夥伴＝請名單視窗開那位的對話（同一個出口，不另做）', () => {
  const r = panelRig()
  r.device.pane.openBuddy('Q/甲')
  assert.deepEqual(r.opened, ['Q/甲'])
})

test('#3494 設備詳情的更新資料要在範本裡直接讀得到：useDevicePane 回傳的是已解開的物件，不是裡面包著 computed 的普通物件', async () => {
  const rel = reactive({ phase: 'error', entries: [], text: '' })
  const asked = []
  const Host = {
    setup() {
      const pane = useDevicePane({ panel: computed(() => ({ catKey: 'devices', dev: 'P' })), viewing: ref(true), deviceTree: ref([{ key: 'P', phone: true, asnVersion: '0.3.17' }]), openChat: () => {}, rel, loadRel: () => { asked.push('load') }, ...quiet })
      return { pane }
    },
    template: '<p class="u">{{ pane.devUpdate && pane.devUpdate.line }}</p>',
  }
  const m = mountComponent(Host, {})
  try {
    await settle(m)
    assert.equal(m.container.querySelector('.u').textContent, UNREADABLE_TEXT)
    assert.ok(asked.length >= 1, '開詳情時版本紀錄沒讀過就去讀')
  } finally { m.unmount() }
})

test('#3494 獨立設定視窗：選一台＝手機同一頁（頁頭、返回、夥伴列），按返回回列表並收掉手機樣式', async () => {
  const css = cssLinks()
  let opened = ''
  const Host = {
    components: { 'settings-panel': SettingsPanel },
    setup() {
      const key = ref('devices'), list = computed(() => tree())
      const rel = reactive({ phase: 'ok', entries: [], text: '' })
      const device = usePanelDevice({ kind: 'setting', key, devices: list, openChat: id => { opened = id }, rel, loadRel: () => {}, ...quiet })
      device.dev = 'Q'
      return { key, device, st: { devices: tree(), accounts: { allowSwitch: true, msg: '' }, quotaReaders: quota, known, version: '1' }, avatarOf: () => '' }
    },
    template: '<settings-panel title="設定：設備" :st="st" :cat-key="key" me-av="" device-stack :dev="device.dev" @dev="device.dev = $event" :device-update="device.pane.devUpdate" :avatar-of="avatarOf" @device-update="device.pane.pressDevUpdate" @buddy="device.pane.openBuddy"></settings-panel>',
  }
  const m = mountComponent(Host, {})
  try {
    await settle(m)
    const root = m.container
    assert.ok(root.querySelector('.m-dv-node'), '用手機那一頁')
    assert.ok(!root.querySelector('.dv-dev') && !root.querySelector('.dv-cards'), '沒有舊的兩張卡')
    assert.equal(root.querySelector('.m-dv-node > .dv-dev-h .dv-back').getAttribute('aria-label'), DEVICE_TEXT.back)
    assert.deepEqual([...root.querySelectorAll('.m-group .m-buddy .b-nick')].map(e => e.textContent), ['甲', '乙'])
    assert.equal(css.base.media, 'all')
    await m.trigger(root.querySelector('.dv-back'), 'click')
    await settle(m)
    assert.ok(!root.querySelector('.m-dv-node'), '按返回回到設備列表')
    assert.deepEqual([css.base.media, css.page.media], ['not all', 'not all'])
    assert.equal(opened, '')
  } finally { m.unmount(); css.drop() }
})

test('#3494 版本紀錄的讀取器：名單頁與獨立設定視窗共用，讀取中不重讀、略過條件成立就不讀、失敗照實說', async () => {
  let reads = 0, release = null
  const gate = new Promise(r => { release = r })
  const { releases, reload } = createReleasesLoader(async force => { reads++; await gate; return force ? [{ version: '0.3.19', platform: 'windows' }] : [] })
  const first = reload()
  await nextTick()
  assert.equal(releases.phase, 'loading')
  await reload()
  assert.equal(reads, 1, '讀取中再叫不會再讀一次')
  release()
  await first
  assert.equal(releases.phase, 'ok')
  let skip = true
  const guarded = createReleasesLoader(async () => { reads++; return [] }, () => skip)
  await guarded.reload()
  assert.equal(reads, 1, '略過條件成立（例如截圖用的殼）不讀')
  assert.equal(guarded.releases.phase, 'idle')
  skip = false
  const broken = createReleasesLoader(async () => { throw new Error('boom') })
  await broken.reload(true)
  assert.equal(broken.releases.phase, 'error')
  assert.equal(broken.releases.text, UNREADABLE_TEXT)
  const forced = []
  const plain = createReleasesLoader(async force => { forced.push(force); return [] })
  await plain.reload()
  await plain.reload(true)
  assert.deepEqual(forced, [false, true], '重試帶的 force 要原樣傳到讀取指令')
})

test('#3494 deviceListed：類別是設備而且那台在名單裡才算；寬版多一個「分頁還開著」', () => {
  const devices = [{ key: 'H' }, { key: 'Q' }]
  assert.equal(deviceListed({ cat: 'devices', dev: 'Q', devices }), true)
  assert.equal(deviceListed({ cat: 'look', dev: 'Q', devices }), false)
  assert.equal(deviceListed({ cat: 'devices', dev: 'Z', devices }), false)
  assert.equal(wideDeviceKept({ tabs: ['@setting'], tabId: '@setting', cat: 'devices', dev: 'Q', devices }), true)
  assert.equal(wideDeviceKept({ tabs: [], tabId: '@setting', cat: 'devices', dev: 'Q', devices }), false)
})

test('#3494 setNarrowPhoneCss 搬到共用模組後行為不變：整頁手機樣式開＝兩個都開，只開詳情＝只開本體', () => {
  const css = cssLinks()
  try {
    assert.equal(setNarrowPhoneCss(true), true)
    assert.deepEqual([css.base.media, css.page.media], ['all', 'all'])
    setNarrowPhoneCss(false, document, true)
    assert.deepEqual([css.base.media, css.page.media], ['all', 'not all'])
    setNarrowPhoneCss(false)
    assert.deepEqual([css.base.media, css.page.media], ['not all', 'not all'])
  } finally { css.drop() }
})

test('#3494 獨立設定視窗接線：panel.html 把詳情接到共用的更新與夥伴出口，手機樣式本體排在 kit.css 後、只載本體', () => {
  const html = read('pages/panel/panel.html'), js = read('pages/panel/panel.js')
  assert.match(html, /<settings-panel :title="title" :st="st" :cat-key="key" :me-av="meAv" device-stack :dev="device\.dev" @dev="device\.dev = \$event" :device-update="device\.pane\.devUpdate" :avatar-of="avatarOf" :account-auth="accountAuthApi" @device-update="device\.pane\.pressDevUpdate" @buddy="device\.pane\.openBuddy" @act="act" @avatar-file="pickFile">/)
  assert.equal((html.match(/<settings-panel /g) || []).length, 1)
  assert.match(html, /<link rel="stylesheet" href="..\/..\/themes\/base\/kit\.css">\n<link id="narrow-phone-css" rel="stylesheet" href="..\/..\/themes\/base\/mobile\.css" media="not all">\n/)
  assert.ok(!html.includes('narrow-phone-page-css') && !html.includes('mobile-page.css'), '頁面層級的手機規則不進設定視窗')
  assert.match(js, /const device = usePanelDevice\(\{ kind, key, devices, openChat: id => emit\('asn:cmd', \{ op: 'open-chat', id \}\), rel: releases, loadRel: reloadReleases \}\)/)
  assert.match(js, /const devices = computed\(\(\) => \(Array\.isArray\(settings\.value\?\.devices\) \? settings\.value\.devices : \[\]\)\)/)
  assert.match(js, /const \{ releases, reload: reloadReleases \} = createReleasesLoader\(f => siteApi\.siteReleases\(f\)\)/)
  assert.match(js, /pickFile, device, avatarOf, accountAuthApi,/)
  assert.match(read('pages/panel/use-panel-device.mjs'), /watch\(\(\) => dev\.value !== '' && !listed\.value, stale => \{ if \(stale\) dev\.value = '' \}, \{ flush: 'sync' \}\)/)
  assert.match(read('pages/list/startup-prefs.mjs'), /export const \{ releases, reload: reloadReleases \} = createReleasesLoader\(f => siteApi\.siteReleases\(f\), \(\) => info\.shot\)/, '名單頁與設定視窗讀版本紀錄走同一個讀取器')
  assert.match(read('lib/device/use-device-pane.mjs'), /return reactive\(\{ devUpdate, pressDevUpdate, openBuddy: id => void openChat\(id\) \}\)/)
})

test('#3494 每個掛設定頁的外殼都把授權出口傳進去：獨立設定視窗、名單頁寬版、名單頁窄版走同一份', () => {
  const hosts = { 'pages/panel/panel.html': 1, 'pages/list/list.html': 2 }
  for (const [f, n] of Object.entries(hosts)) {
    const tags = read(f).match(/<settings-panel [^>]*>/g) || []
    assert.equal(tags.length, n, `${f} 掛設定頁的地方數量變了，要一起檢查授權出口`)
    for (const t of tags) assert.match(t, / :account-auth="accountAuthApi"/, `${f} 有一處設定頁沒接授權出口`)
  }
  assert.match(read('pages/panel/panel.js'), /const \{ accountAuth: accountAuthApi \} = transportsFor\(caps\)/, '設定視窗的授權出口跟名單頁一樣從能力表挑')
  assert.match(read('pages/list/ops-transport.mjs'), /accountAuth: accountAuthApi \} = picked/)
})
