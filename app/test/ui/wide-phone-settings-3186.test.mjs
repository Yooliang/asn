import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextTick, reactive, watch } from 'vue'
import { mountComponent } from '../helpers/render.mjs'
import { useNarrowPeerVerify } from '../../ui/pages/list/use-narrow-peer-verify.mjs'
import { peerVerifyPanel, widePhonePanelProps, wideSettingCats } from '../../ui/lib/roster/narrow-settings.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = file => fs.readFileSync(path.join(APP, file), 'utf8')
const HTML = read('ui/pages/list/list.html')
const CAT_LIST = `${HTML.slice(HTML.indexOf('<div class="list cat-list"'), HTML.indexOf('</ul>', HTML.indexOf('<div class="list cat-list"')) + 5)}</div>`
const PANEL = HTML.split('\n').find(line => line.includes('<settings-panel :title="panelTitle(k'))
const DESKTOP_ONLY = ['window', 'launch', 'usage']

test('#3186 寬版手機的設定分類照手機能力，電腦照舊', () => {
  const phone = wideSettingCats({ phone: true }).map(c => c.key)
  assert.ok(phone.includes('notify') && phone.includes('devices'))
  for (const key of DESKTOP_ONLY) assert.ok(!phone.includes(key), key)
  assert.equal(wideSettingCats({ phone: false }), SETTING_CATS)
})

function mountList(isPhone) {
  const m = mountComponent({
    template: CAT_LIST,
    components: { LineIcon: { props: ['name'], template: '<i></i>' } },
    setup: () => ({ paneOnly: '', tab: 'settings', settingCats: wideSettingCats({ phone: isPhone }), openPanel: () => {}, catSub: () => '', GUIDE_ENTRY_LABEL: '', GUIDE_ENTRY_SUB: '' }),
  })
  const titles = m.findAll('.b-nick').map(el => el.textContent).filter(Boolean)
  m.unmount()
  return titles
}

test('#3186 寬版清單的設定分類列：手機沒有視窗、啟動設定、用量', () => {
  const phone = mountList(true)
  const desktop = mountList(false)
  assert.equal(desktop.length, SETTING_CATS.length)
  assert.equal(phone.length, SETTING_CATS.length - DESKTOP_ONLY.length)
  assert.ok(!phone.includes('視窗與系統匣'))
})

async function panelGot(isPhone, peerVerify) {
  let got = null
  const launched = []
  const m = mountComponent({
    template: PANEL,
    components: {
      SettingsPanel: {
        inheritAttrs: false,
        props: { phone: { type: Boolean, default: false }, peerVerify: { type: Object, default: null } },
        emits: ['launch'],
        setup: (props, { emit }) => { got = { props: { phone: props.phone, peerVerify: props.peerVerify }, launch: v => emit('launch', v) }; return {} },
        template: '<i></i>',
      },
    },
    setup: () => ({
      widePanel: widePhonePanelProps({ phone: isPhone, peerVerify }), openPartnerDlgOn: v => launched.push(v),
      k: 'setting', panelTitle: () => '設定', settingsState: {}, ui: { panel: { setting: 'devices' } }, meAv: '', wideDev: '', wideDevice: { devUpdate: null, pressDevUpdate() {}, openBuddy() {} },
      avOf: () => '', applySetting() {}, pickAvatarFile() {}, paneOnly: '', narrow: { usageBar: null, setUsageBar() {} }, narrowAccountAuth: null, narrowRemoteCli: null, cloudClaim: null, listScreen: null,
    }),
  })
  got.launch({ node: 'M1', vendor: 'claude' })
  m.unmount()
  return { ...got.props, launched }
}

test('#3186 寬版手機的設定面板拿到手機旗標、指紋驗證與啟動事件', async () => {
  const verify = { id: 'pv' }
  const phone = await panelGot(true, verify)
  assert.equal(phone.phone, true)
  assert.equal(phone.peerVerify?.id, 'pv')
  assert.deepEqual(phone.launched, [{ node: 'M1', vendor: 'claude' }])
  const desktop = await panelGot(false, null)
  assert.equal(desktop.phone, false)
  assert.equal(desktop.peerVerify, null)
})

const WIDE_AT = { paneOnly: '', view: 'chat', active: 't-setting', tabId: 't-setting', cat: 'devices', dev: 'W', narrowPanel: null }

test('#3186 指紋驗證看的面板：寬版看寬版的分類與電腦，窄版照窄版面板', () => {
  assert.deepEqual(peerVerifyPanel(WIDE_AT), { catKey: 'devices', dev: 'W' })
  assert.equal(peerVerifyPanel({ ...WIDE_AT, active: 'chat-1' }).catKey, '')
  assert.equal(peerVerifyPanel({ ...WIDE_AT, view: 'partners' }).catKey, '')
  const narrowPanel = { catKey: 'notify' }
  assert.equal(peerVerifyPanel({ ...WIDE_AT, paneOnly: 'list', narrowPanel }), narrowPanel)
  assert.equal(peerVerifyPanel({ ...WIDE_AT, paneOnly: 'list' }), null)
})

test('#3186 寬版手機進設備重讀認得的電腦，換一台看清掉上一台的提示', async () => {
  const at = reactive({ ...WIDE_AT, cat: 'info', dev: '' })
  let reads = 0
  const pv = useNarrowPeerVerify({ isPhone: true, reactive, watch, panel: () => peerVerifyPanel(at), api: { list: async () => { reads++; return [] } } })
  await nextTick()
  assert.equal(reads, 1)
  at.cat = 'devices'
  await nextTick()
  assert.equal(reads, 2)
  at.active = 'chat-1'
  await nextTick()
  at.active = 't-setting'
  await nextTick()
  assert.equal(reads, 3)
  at.dev = 'W'
  await nextTick()
  Object.assign(pv.vp, { note: '對方沒回應', noteOwn: true })
  at.dev = 'K'
  await nextTick()
  assert.equal(pv.ownNote(), '')
})

test('#3186 清單頁讓指紋驗證跟著寬版或窄版的面板', () => {
  assert.match(read('ui/pages/list/list.js'), /panel: \(\) => peerVerifyPanel\(\{ paneOnly: paneOnly\.value, view: view\.value, active: ui\.active, tabId: panelTabId\('setting'\), cat: normalizeCatKey\(ui\.panel\.setting\), dev: wideDev\.value, narrowPanel: narrowSet\.panel \}\)/)
})

test('#3186 清單頁把分類清單與手機旗標交給樣板', () => {
  assert.match(read('ui/pages/list/list.js'), /settingCats: wideSettingCats\(\{ phone: isPhone \}\), widePanel: widePhonePanelProps\(\{ phone: isPhone, peerVerify, caps \}\)/)
})
