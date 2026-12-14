import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { DEVICE_DETAIL_TEXT } from '../../ui/lib/device/device-order.mjs'
import { NOW_PLAYING_TEXT } from '../../ui/lib/roster/now-playing.mjs'
import { narrowPageHead, narrowPageTitle, narrowPanelProps, narrowSettingRows, narrowStepsBack } from '../../ui/lib/roster/narrow-settings.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { AsnAcctTabs, AsnSettingHome } from '../../ui/parts/setting-home.mjs'

const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const fakeHistory = () => {
  const entries = [{ state: null }]
  let index = 0
  const queue = []
  const h = {
    onpop: () => {},
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) { queue.push(() => { index += d; h.onpop(entries[index].state) }) },
    flush() { while (queue.length) queue.shift()() },
  }
  return h
}
const fourth = () => {
  const env = { narrow: true }
  const st = narrowFourthState()
  const history = fakeHistory()
  const ctl = createNarrowFourth({ history, st, isNarrow: () => env.narrow, column: () => (env.narrow ? 'list' : ''), showList: () => {} })
  history.onpop = state => ctl.onPop(state)
  return { env, st, history, ctl }
}

test('面板屬性帶「是不是手機」：phone=true 的提醒與聲音頁沒有正在聽的歌開關', () => {
  const page = { kind: 'setting', cat: 'notify' }
  const st = { notify: {}, nowPlaying: { on: false } }
  for (const [phone, there] of [[false, true], [true, false]]) {
    const props = narrowPanelProps(page, { phone })
    assert.equal(props.phone, phone)
    const m = mountComponent(SettingsPanel, { st, meAv: '', ...props })
    try { assert.equal(m.container.textContent.includes(NOW_PLAYING_TEXT.note), there) } finally { m.unmount() }
  }
})

test('電腦窄版：只有雲端、更新、關於沿用電腦原頁，其他（含某一台設備的詳情）照手機；手機本身一律手機版面', async () => {
  const layoutOf = (page, ctx) => narrowPanelProps(page, ctx).layout
  const setting = cat => ({ kind: 'setting', cat })
  assert.deepEqual(['cloud', 'update', 'about'].map(c => layoutOf(setting(c), {})), ['split', 'split', 'split'])
  assert.deepEqual(['me', 'look', 'notify', 'advanced'].map(c => layoutOf(setting(c), {})), ['stack', 'stack', 'stack', 'stack'])
  assert.deepEqual([layoutOf(acctPage(), {}), layoutOf(acctPage('W'), {}), layoutOf(acctPage('W'), { acctTab: 'accounts' })], ['stack', 'stack', 'stack'])
  assert.equal(layoutOf(setting('about'), { phone: true }), 'stack')
  const st = { devices: DEVICES(), accounts: {}, version: '1', upd: { checking: false, installing: false, status: { tone: '', head: '', lines: [] } } }
  for (const [page, words] of [[setting('update'), '立即檢查'], [setting('about'), '檢視記錄']]) {
    const m = mountComponent(SettingsPanel, { st, meAv: '', ...narrowPanelProps(page, {}) })
    try { await settle(m); assert.ok(m.container.textContent.includes(words), words) } finally { m.unmount() }
  }
  const m = mountComponent(SettingsPanel, { st, meAv: '', ...narrowPanelProps(acctPage('H'), {}) })
  try {
    await settle(m)
    assert.ok(m.container.querySelector('.m-dv-node'), '窄版的設備詳情是手機那一頁（m-dv-node）')
    assert.ok(!m.container.querySelector('.dv-dev'), '不再是電腦原頁（dv-dev）')
    assert.ok(!m.container.textContent.includes('這台是哪一台'), '電腦原頁的「這台是哪一台」不該出現')
    assert.ok(m.container.textContent.includes(DEVICE_DETAIL_TEXT.asn), '有 ASN 版本區')
  } finally { m.unmount() }
})

test('設備與帳號的內頁：依上方切換畫面板的哪一類，看某台時帶那一台', () => {
  const stack = { title: '', layout: 'stack', phone: false }
  assert.deepEqual(narrowPanelProps(acctPage(), {}), { catKey: 'devices', ...stack, dev: '' })
  assert.deepEqual(narrowPanelProps(acctPage('W'), { acctTab: 'devices' }), { catKey: 'devices', ...stack, dev: 'W' })
  assert.deepEqual(narrowPanelProps(acctPage('W'), { acctTab: 'accounts' }), { catKey: 'accounts', ...stack, dev: '' })
  assert.equal(narrowPageTitle(acctPage(), { acctTab: 'accounts' }), '帳號')
  assert.equal(narrowPageTitle(acctPage('W'), { acctTab: 'accounts' }), '設備')
})

test('窄版看某一台設備時，內頁左上返回鈕旁寫那台的名字與狀態標籤，跟手機標題列同一個算法；列表頁與找不到那台沒有標頭，第 4 格的字仍是「設備」', () => {
  const devices = [
    { key: 'W', label: '辦公室', identity: { title: '辦公室 電腦' }, online: true, onlineText: '在線', kind: '電腦' },
    { key: 'X', label: '書房手機', online: false, onlineText: '離線', kind: '手機', hidden: true },
  ]
  assert.deepEqual(narrowPageHead(acctPage('W'), { devices, hiddenTag: '已隱藏' }), { title: '辦公室 電腦', tags: [{ text: '在線', cls: 'on' }] })
  assert.deepEqual(narrowPageHead(acctPage('X'), { devices, hiddenTag: '已隱藏' }), { title: '書房手機', tags: [{ text: '手機', cls: 'kind' }, { text: '離線', cls: 'off' }, { text: '已隱藏', cls: 'hid' }] })
  assert.equal(narrowPageHead(acctPage('Z'), { devices }), null)
  assert.equal(narrowPageHead(acctPage(), { devices }), null)
  assert.equal(narrowPageTitle(acctPage('W'), { acctTab: 'devices', devices }), '設備')
})

test('窄版設定首頁的列：電腦的全部分類照順序，有圖示名與摘要；手機只有手機那幾類', () => {
  const rows = narrowSettingRows(key => `${key} 摘要`)
  assert.deepEqual(rows.map(r => r.key), ['me', 'devices', 'accounts', 'advanced', 'cloud', 'look', 'notify', 'voice', 'window', 'launch', 'usage', 'update', 'about'])
  assert.ok(rows.every(r => r.title && r.icon && r.lic && r.summary === `${r.key} 摘要`))
  assert.ok(narrowSettingRows(() => '', { phone: true }).some(r => r.key === 'voice'), '#2304 手機有語音類')
  for (const k of ['window', 'launch', 'usage']) assert.ok(!narrowSettingRows(() => '', { phone: true }).some(r => r.key === k), k)
})

test('底下那一層回上一層是「返回」，不是再疊一層', () => {
  const sub = { kind: 'setting', cat: 'advanced:claude' }
  assert.equal(narrowStepsBack(sub, { kind: 'setting', cat: 'advanced' }), true)
  assert.equal(narrowStepsBack({ kind: 'setting', cat: 'me:avatar-style' }, { kind: 'setting', cat: 'me' }), true)
  assert.equal(narrowStepsBack({ kind: 'setting', cat: 'advanced' }, sub), false)
  assert.equal(narrowStepsBack({ kind: 'setting', cat: 'me' }, { kind: 'setting', cat: 'me' }), false)
})

test('寬版收到返回：第 4 格跟著退層，退到 0 就收起', () => {
  const t = fourth()
  t.ctl.open({ kind: 'setting', cat: 'advanced' })
  t.ctl.pushLayer({ kind: 'setting', cat: 'advanced:claude' })
  t.env.narrow = false
  t.history.go(-1); t.history.flush()
  assert.deepEqual([t.ctl.held(), t.st.viewing, t.st.fourth.page.cat], [1, true, 'advanced'])
  t.history.go(-1); t.history.flush()
  assert.deepEqual([t.ctl.held(), t.st.viewing, t.st.fourth], [0, false, null])
})

test('正在退層時點分頁：等退完才做，不丟掉', async () => {
  const t = fourth()
  t.ctl.open({ kind: 'setting', cat: 'look' })
  t.ctl.back()
  let runs = 0
  t.ctl.whenIdle(() => runs++)
  assert.equal(runs, 0)
  t.history.flush()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(runs, 1)
  t.ctl.whenIdle(() => runs++)
  assert.equal(runs, 2)
})

const view = () => {
  const t = fourth()
  const calls = []
  const env = mountComponent({ template: '<i></i>' })
  const Vue = globalThis.Vue
  const st = Vue.reactive(t.st)
  const ctl = createNarrowFourth({ history: t.history, st, isNarrow: () => true, column: () => 'list', showList: () => {} })
  t.history.onpop = state => ctl.onPop(state)
  const v = useNarrowSettings({
    fourth: ctl, st, setSt: Vue.reactive({ acctTab: 'devices' }), summary: key => key,
    apply: (op, value) => calls.push([op, value]), wakeDevices: () => calls.push(['wake']), updateWaiting: () => true,
  })
  return { env, v, st, history: t.history, calls }
}

test('窄版設定首頁點一類：開第 4 格；設備、帳號走同一個內頁並帶上方切換', () => {
  const t = view()
  try {
    t.v.openCat('voice')
    assert.deepEqual([t.v.panel.value.catKey, t.v.seg.value, t.st.fourth.page.kind], ['voice', false, 'setting'])
    t.v.openCat('accounts')
    t.history.flush()
    assert.deepEqual([t.v.panel.value.catKey, t.v.seg.value, t.v.acctTab.value], ['accounts', true, 'accounts'])
    t.v.setAcctTab('devices')
    assert.equal(t.v.panel.value.catKey, 'devices')
    assert.ok(t.calls.some(c => c[0] === 'wake'), '開設備頁要補查新設備')
    assert.deepEqual([t.v.hasDot('update'), t.v.hasDot('look')], [true, false])
  } finally { t.env.unmount() }
})

test('窄版設定內頁：看某台推一層、面板返回退一層；換頁指令留在第 4 格，其他指令照舊', () => {
  const t = view()
  try {
    t.v.openCat('devices')
    t.v.dev('W')
    assert.deepEqual([t.st.fourth.page, t.v.seg.value], [acctPage('W'), false])
    t.v.dev('W')
    t.v.dev('')
    t.history.flush()
    assert.deepEqual(t.st.fourth.page, acctPage())
    t.v.act('look', 1)
    assert.deepEqual(t.calls.at(-1), ['look', 1])
    const n = t.calls.length
    t.v.openCat('advanced')
    t.history.flush()
    t.v.act('open-setting', 'advanced:claude')
    assert.equal(t.st.fourth.page.cat, 'advanced:claude')
    t.v.act('open-setting', 'advanced')
    t.history.flush()
    assert.equal(t.st.fourth.page.cat, 'advanced')
    assert.ok(!t.calls.slice(n).some(c => c[0] === 'open-setting'), '不能開到右邊窗格')
  } finally { t.env.unmount() }
})

test('窄版「關於」的更新連結在名單欄換到更新頁，返回回設定首頁，不開到右邊', () => {
  const t = view()
  try {
    t.v.openCat('about')
    t.v.act('open-update')
    t.history.flush()
    assert.deepEqual([t.st.fourth.page.cat, t.st.viewing], ['update', true])
    assert.ok(!t.calls.some(c => c[0] === 'open-update'))
    t.history.go(-1); t.history.flush()
    assert.equal(t.st.viewing, false)
  } finally { t.env.unmount() }
})

const DEVICES = () =>[['H', true], ['W', false]].map(([key, self]) => withIdentity({ key, label: key, self, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [] }))

test('面板的某台細部跟著外面的 dev 走，自己進出也回報', async () => {
  let props
  const m = mountComponent(SettingsPanel, Vue => (props = Vue.reactive({ st: { devices: DEVICES(), accounts: {} }, meAv: '', catKey: 'devices', layout: 'stack', dev: '' })))
  try {
    await settle(m)
    assert.ok(m.find('.m-dv-list'))
    props.dev = 'W'
    await settle(m)
    assert.ok(!m.find('.m-dv-list'), '帶 dev 直接看那一台')
    props.dev = ''
    await settle(m)
    assert.ok(m.find('.m-dv-list'))
    await m.trigger(m.findByText('詳情', 'button', m.find('li.m-dv-row[data-dev="W"]')), 'click')
    assert.deepEqual(m.emitted('dev').at(-1), ['W'])
  } finally { m.unmount() }
})

test('首頁清單與設備帳號切換是手機和電腦共用的元件', async () => {
  const rows = [{ key: 'look', title: '外觀', icon: 'M0 0', lic: 'look', summary: '復古' }]
  const m = mountComponent(AsnSettingHome, { rows, hasDot: k => k === 'look' })
  try {
    assert.ok(m.find('.m-set-list .m-row-dot'))
    assert.equal(m.find('.m-set-list .m-row-tx small').textContent.trim(), '復古', '每列的摘要要畫出來')
    await m.trigger(m.find('.m-set-list .m-row-btn'), 'click')
    await m.trigger(m.find('.m-guide-entry .m-row-btn'), 'click')
    assert.deepEqual([m.emitted('open'), m.emitted('guides').length], [[['look']], 1])
  } finally { m.unmount() }
  const s = mountComponent(AsnAcctTabs, { tab: 'devices' })
  try {
    await s.trigger(s.find('[data-tab="accounts"]'), 'click')
    assert.deepEqual(s.emitted('pick'), [['accounts']])
  } finally { s.unmount() }
  const phone = read('../../ui/pages/m/m.html'), desk = read('../../ui/pages/list/list.html')
  for (const html of [phone, desk]) for (const tag of ['<asn-setting-home ', '<asn-acct-tabs ']) assert.equal(html.split(tag).length - 1, 1, tag)
})

test('名單頁接線：第 4 格掛面板與個人頁資料、首頁用手機清單、手機樣式跟著開、分頁字帶未讀數', () => {
  const html = read('../../ui/pages/list/list.html')
  const body = html.slice(html.indexOf('<div class="nf-body'), html.indexOf('</section>', html.indexOf('<div class="nf-body')))
  assert.match(body, /<settings-panel v-if="narrowSet\.panel" v-bind="narrowSet\.panel"[^>]*:profile-api="authApi"[^>]*@dev="narrowSet\.dev"/)
  assert.match(html, /:aria-label="\(t\.key === 'notice' && fourthLabel \? fourthLabel : t\.label\) \+ \(t\.key === 'notice' && noticeUnreadN \? /)
  assert.match(jsSource('ui/pages/list/core-roster.mjs'), /phone: \(\) => isPhone,/)
  assert.match(read('../../ui/pages/list/use-devices-voice.mjs'), /narrowFourth\.whenIdle\(/)
  assert.match(jsSource('ui/pages/list/list.js'), /extraPhoneCss: /)
})
