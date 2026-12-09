import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import {
  NARROW_PANEL_LAYOUT, narrowNormalizePage, narrowOnlySettingKeys, narrowPageLayers, narrowPageTabName, narrowPageTitle, narrowPanelProps, narrowSettingKeys,
} from '../../ui/lib/roster/narrow-settings.mjs'
import { NARROW_PAGE, createNarrowFourth, narrowFourthLabel, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { guidePage, normalizePage, pageLayers } from '../../ui/lib/mobile/mobile-fourth.mjs'

const DESKTOP = { phone: false }
const PHONE = { phone: true }
const NARROW_ONLY = ['voice', 'window', 'launch', 'usage']

const ST = {
  version: '9.9.9', skin: 'aero', frame: 'win', mode: 'merged', dpMode: 'right', toolbar: 'top', bubble: 'classic', tabDim: 'device', groupDim: 'none',
  autoCheck: true, upd: { checking: false, installing: false, status: '' }, log: [], logNote: '', notify: { desktop: true, sound: true, voice: true, files: true },
  avSelf: { id: 'self', name: '我', status: 'online' }, avMates: [], deviceName: '測試機', known: {}, accounts: { list: [], current: null, busy: false, msg: '' },
  devices: [], status: 'online', psm: '', hasUpload: false, avBusy: false, avMsg: '', nowPlaying: { on: false },
}

const render = (catKey, layout) => {
  const m = mountComponent(SettingsPanel, { st: ST, catKey, meAv: '', ...(layout === undefined ? {} : { layout }) })
  try { return m.container.innerHTML } finally { m.unmount() }
}

const SIMPLE_PAGES = ['look', 'notify', 'update', 'about', 'advanced', 'advanced:claude', 'me:avatar-style', 'cloud']
const STACK_MARK = { look: '.m-card', notify: '.m-card.asn-notify-card.is-stack', update: '.m-card', about: '.m-card', advanced: '.m-dv-list', 'advanced:claude': 'h3.dv-name', 'me:avatar-style': '.avs-page.is-stack', cloud: '.m-card.m-cloud' }

const has = (html, selector) => {
  const m = mountComponent({ template: `<div v-html="html"></div>`, props: { html: String } }, { html })
  try { return m.find(selector) !== null } finally { m.unmount() }
}

test('設定面板沒傳版面就是電腦的 split：各頁和明傳 split 的畫面一字不差，也沒有手機的卡片', () => {
  for (const cat of SIMPLE_PAGES) {
    const byDefault = render(cat)
    assert.equal(byDefault, render(cat, 'split'), `${cat} 預設要等於 split`)
    assert.ok(!/m-card|is-stack|m-dv-list/.test(byDefault), `${cat} 預設不該出現手機版面的標記`)
  }
})

test('設定面板傳 stack：各頁畫出手機的版面（共用元件同一份，只換版面）', () => {
  for (const cat of SIMPLE_PAGES) {
    const html = render(cat, NARROW_PANEL_LAYOUT)
    assert.notEqual(html, render(cat, 'split'), `${cat} 傳 stack 要和 split 不同`)
    assert.ok(has(html, STACK_MARK[cat]), `${cat} 在 stack 下要有手機的標記 ${STACK_MARK[cat]}`)
  }
})

test('設定面板的版面值不認得就當 split，不會畫出半套', () => {
  for (const cat of ['look', 'about']) {
    assert.equal(render(cat, 'wide'), render(cat, 'split'))
    assert.equal(render(cat, ''), render(cat, 'split'))
  }
})

test('窄版設定分類：電腦比手機多語音、視窗與系統匣、啟動設定、用量四類；手機的清單與手機現有的一模一樣', () => {
  assert.deepEqual(narrowSettingKeys(PHONE), MOBILE_SETTING_KEYS)
  assert.deepEqual(narrowOnlySettingKeys(DESKTOP), NARROW_ONLY)
  assert.deepEqual(narrowOnlySettingKeys(PHONE), [])
  assert.deepEqual(narrowSettingKeys(DESKTOP).filter(k => !MOBILE_SETTING_KEYS.includes(k)), NARROW_ONLY)
  assert.deepEqual(narrowSettingKeys(), narrowSettingKeys(DESKTOP), '沒說是不是手機就是電腦')
})

test('內頁描述：電腦收電腦限定的四類，手機（phone=true）一律不收；手機本來有的兩邊都收', () => {
  for (const cat of NARROW_ONLY) {
    assert.deepEqual(narrowNormalizePage({ kind: 'setting', cat }, DESKTOP), { kind: 'setting', cat })
    assert.equal(narrowNormalizePage({ kind: 'setting', cat }, PHONE), null, `${cat} 手機不收`)
    assert.equal(normalizePage({ kind: 'setting', cat }), null, `${cat} 手機現有的 normalizePage 也不收，我們沒有去改它`)
  }
  const shared = [{ kind: 'setting', cat: 'me' }, { kind: 'setting', cat: 'notify' }, { kind: 'setting', cat: 'advanced:claude' }, { kind: 'setting', cat: 'me:avatar-style' }, guidePage('start'), guidePage(''), { kind: 'acct', node: '' }, { kind: 'launch', step: 2 }]
  for (const page of shared) {
    assert.deepEqual(narrowNormalizePage(page, DESKTOP), normalizePage(page))
    assert.deepEqual(narrowNormalizePage(page, PHONE), normalizePage(page))
  }
})

test('內頁描述：設備與帳號走自己的 acct 內頁，不當成設定分類；亂填的一律不收', () => {
  for (const cat of ['devices', 'accounts', 'nope', '', null, 7, undefined]) {
    assert.equal(narrowNormalizePage({ kind: 'setting', cat }, DESKTOP), null, String(cat))
    assert.equal(narrowNormalizePage({ kind: 'setting', cat }, PHONE), null, String(cat))
  }
  for (const raw of [null, undefined, 3, 'x', {}, { kind: 'zzz' }, { kind: 'setting' }]) assert.equal(narrowNormalizePage(raw, DESKTOP), null, JSON.stringify(raw))
})

test('層數、標題、第 4 格分頁字：電腦限定的類各一層、標題用設定分類的名稱；手機現有的頁和手機算的一樣', () => {
  const titles = { voice: '語音', window: '視窗與系統匣', launch: '啟動設定', usage: '用量' }
  for (const cat of NARROW_ONLY) {
    const page = { kind: 'setting', cat }
    assert.deepEqual(narrowPageLayers(page, DESKTOP), [page])
    assert.equal(narrowPageTitle(page, DESKTOP), titles[cat])
    assert.equal(narrowPageTabName(page, DESKTOP), '')
    assert.deepEqual(narrowPageLayers(page, PHONE), [])
    assert.equal(narrowPageTitle(page, PHONE), '')
  }
  const style = { kind: 'setting', cat: 'me:avatar-style' }
  assert.equal(narrowPageLayers(style, DESKTOP).length, 2)
  assert.deepEqual(narrowPageLayers(style, DESKTOP), pageLayers(style))
  assert.equal(narrowPageTabName({ kind: 'setting', cat: 'advanced:claude' }, DESKTOP), '進階設定')
  assert.equal(narrowPageTitle({ kind: 'setting', cat: 'notify' }, DESKTOP), '提醒與聲音')
})

test('面板屬性：設定的內頁帶 stack 版面、標題留空（標題在第 4 格）；不是設定的頁、手機收不到的頁沒有面板', () => {
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'look' }, DESKTOP), { catKey: 'look', title: '', layout: 'stack' })
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'voice' }, DESKTOP), { catKey: 'voice', title: '', layout: 'stack' })
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'advanced:claude' }, PHONE), { catKey: 'advanced:claude', title: '', layout: 'stack' })
  assert.equal(narrowPanelProps({ kind: 'setting', cat: 'voice' }, PHONE), null)
  assert.equal(narrowPanelProps(guidePage('start'), DESKTOP), null)
  assert.equal(narrowPanelProps(null, DESKTOP), null)
})

const fakeHistory = () => {
  const entries = [{ state: null }]
  let index = 0
  return {
    get state() { return entries[index].state },
    get index() { return index },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go() {},
    back() {},
  }
}

const makeFourth = phone => {
  const st = narrowFourthState()
  const history = fakeHistory()
  const ctl = createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {}, phone: () => phone })
  return { st, history, ctl }
}

test('借第 4 格：電腦打得開語音等四類，推一筆記錄；手機（phone=true）打不開，不推記錄、第 4 格不變', () => {
  for (const cat of NARROW_ONLY) {
    const desk = makeFourth(false)
    assert.equal(desk.ctl.open({ kind: 'setting', cat }), true, `${cat} 電腦要能開`)
    assert.equal(desk.history.index, 1)
    assert.equal(desk.history.state.asnNarrow, NARROW_PAGE)
    assert.equal(desk.st.viewing, true)
    const phone = makeFourth(true)
    assert.equal(phone.ctl.open({ kind: 'setting', cat }), false, `${cat} 手機不能開`)
    assert.equal(phone.history.index, 0)
    assert.equal(phone.st.viewing, false)
    assert.equal(phone.st.fourth, null)
  }
})

test('借第 4 格：沒說是不是手機就是電腦；第 4 格的字用同一套規則（手機收不到的頁沒有字）', () => {
  const st = narrowFourthState()
  const ctl = createNarrowFourth({ history: fakeHistory(), st, isNarrow: () => true, column: () => 'list', showList: () => {} })
  assert.equal(ctl.open({ kind: 'setting', cat: 'usage' }), true)
  assert.equal(narrowFourthLabel(st.fourth), '用量')
  assert.equal(narrowFourthLabel(st.fourth, PHONE), '')
  assert.equal(narrowFourthLabel({ page: { kind: 'setting', cat: 'notify' } }, PHONE), '提醒與聲音')
})
