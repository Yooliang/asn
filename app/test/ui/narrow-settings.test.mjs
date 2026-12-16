import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { NOW_PLAYING_KEY, notifyItems } from '../../ui/parts/notify-panel.mjs'
import { NOW_PLAYING_TEXT } from '../../ui/lib/roster/now-playing.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import {
  NARROW_PANEL_LAYOUT, narrowNormalizePage, narrowNowPlayingInNotify, narrowOnlySettingKeys, narrowPageLayers, narrowPageTabName, narrowPageTitle, narrowPanelProps, narrowSettingKeys,
} from '../../ui/lib/roster/narrow-settings.mjs'
import { NARROW_PAGE, createNarrowFourth, narrowFourthLabel, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { guidePage, normalizePage, pageLayers } from '../../ui/lib/mobile/mobile-fourth.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const DESKTOP = { phone: false }
const PHONE = { phone: true }
const NARROW_ONLY = ['window', 'launch', 'usage']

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

const SIMPLE_PAGES = ['look', 'notify', 'update', 'about', 'advanced', 'advanced:claude', 'me:avatar-style']
const STACK_MARK = { look: '.m-card', notify: '.asn-notify-card.is-stack', update: '.m-card', about: '.m-card', advanced: '.m-dv-list', 'advanced:claude': 'h3.dv-name', 'me:avatar-style': '.avs-page.is-stack' }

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

test('窄版設定分類：電腦比手機多視窗與系統匣、啟動設定、用量三類（語音 #2304 起兩邊都有）；手機的清單與手機現有的一模一樣', () => {
  assert.deepEqual(narrowSettingKeys(PHONE), MOBILE_SETTING_KEYS.filter(k => k !== 'cloud'))
  assert.deepEqual(narrowOnlySettingKeys(DESKTOP), NARROW_ONLY)
  assert.deepEqual(narrowOnlySettingKeys(PHONE), [])
  assert.deepEqual(narrowSettingKeys(DESKTOP).filter(k => !MOBILE_SETTING_KEYS.includes(k)), NARROW_ONLY)
  assert.deepEqual(narrowSettingKeys(), narrowSettingKeys(DESKTOP), '沒說是不是手機就是電腦')
})

test('內頁描述：電腦收電腦限定的三類，手機（phone=true）一律不收；手機本來有的兩邊都收', () => {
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
  const titles = { window: '視窗與系統匣', launch: '啟動設定', usage: '用量' }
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
  const desk = { title: '', layout: 'stack', phone: false, dev: '' }
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'look' }, DESKTOP), { catKey: 'look', ...desk })
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'notify' }, DESKTOP), { catKey: 'notify', ...desk })
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'advanced:claude' }, PHONE), { catKey: 'advanced:claude', ...desk, phone: true })
  assert.deepEqual(narrowPanelProps({ kind: 'setting', cat: 'notify' }, PHONE), { catKey: 'notify', ...desk, phone: true })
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

test('借第 4 格：電腦打得開視窗等三類，推一筆記錄；手機（phone=true）打不開，不推記錄、第 4 格不變', () => {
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

const notifyPage = (props, st = {}) => mountComponent(SettingsPanel, { st: { ...ST, ...st }, catKey: 'notify', ...props })
const npBox = m => m.find(`[role="switch"][aria-label="${NOW_PLAYING_TEXT.label}"]`)

test('正在聽的歌：窄版（stack）放在「提醒與聲音」頁，連同說明；寬版（split）不放，仍在個人頁', async () => {
  const narrow = notifyPage({ layout: 'stack' })
  try {
    assert.ok(npBox(narrow), '窄版的提醒與聲音頁要有這個開關')
    await narrow.trigger(narrow.find(`.asn-help[aria-label="${NOW_PLAYING_TEXT.label}說明"]`), 'click')
    assert.ok(narrow.container.textContent.includes(NOW_PLAYING_TEXT.note), '連說明一起（收在「？」裡）')
    assert.equal(npBox(narrow).getAttribute('aria-checked'), 'false')
  } finally { narrow.unmount() }
  for (const props of [{}, { layout: 'split' }]) {
    const wide = notifyPage(props)
    try { assert.ok(npBox(wide) === null, '寬版的提醒與聲音頁不放歌開關') } finally { wide.unmount() }
  }
  const personal = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: '' })
  try {
    assert.ok(personal.container.textContent.includes(NOW_PLAYING_TEXT.title) && personal.container.textContent.includes(NOW_PLAYING_TEXT.note), '寬版個人頁照舊')
  } finally { personal.unmount() }
})

test('正在聽的歌：由「是不是手機」決定出不出現——phone=true 時窄版的提醒與聲音頁沒有這個開關', () => {
  assert.equal(narrowNowPlayingInNotify('stack', DESKTOP), true)
  assert.equal(narrowNowPlayingInNotify('stack'), true)
  assert.equal(narrowNowPlayingInNotify('stack', PHONE), false)
  assert.equal(narrowNowPlayingInNotify('split', DESKTOP), false)
  const m = notifyPage({ layout: 'stack', phone: true })
  try { assert.ok(npBox(m) === null, '手機沒有這個開關'); assert.ok(!m.container.textContent.includes(NOW_PLAYING_TEXT.note)) } finally { m.unmount() }
  assert.ok(!notifyItems(capsAndroid).some(i => i.token === 'now-playing'), '手機的清單沒有')
  assert.ok(!notifyItems(capsDesktop).some(i => i.token === 'now-playing'), '不帶選項的清單也沒有')
  assert.ok(notifyItems(capsDesktop, { nowPlaying: true }).some(i => i.token === 'now-playing' && i.key === NOW_PLAYING_KEY))
})

test('正在聽的歌：現值跟著設定快照，按開關送 now-playing（不是 notify）', async () => {
  const off = notifyPage({ layout: 'stack' }, { nowPlaying: { on: false } })
  try { assert.equal(npBox(off).getAttribute('aria-checked'), 'false') } finally { off.unmount() }
  const on = notifyPage({ layout: 'stack' }, { nowPlaying: { on: true } })
  try {
    assert.equal(npBox(on).getAttribute('aria-checked'), 'true')
    on.clearEmitted()
    await on.trigger(npBox(on), 'click')
    assert.deepEqual(on.emitted('act'), [['now-playing', false]])
    on.clearEmitted()
    await on.trigger(on.findAll('[role="switch"]')[0], 'click')
    assert.equal(on.emitted('act').length, 1)
    assert.equal(on.emitted('act')[0][0], 'notify')
  } finally { on.unmount() }
})

test('正在聽的歌：說明字只有一份——個人頁（寬版）與提醒與聲音頁（窄版）用同一組字', () => {
  assert.match(read('../../ui/parts/profile-panel.mjs'), /NOW_PLAYING_TEXT\.note/)
  assert.ok(!/開啟後，好友會在你的狀態看到/.test(read('../../ui/parts/profile-panel.mjs')), '個人頁不再自己寫一份')
  assert.equal((read('../../ui/lib/roster/now-playing.mjs').match(/開啟後，好友會在你的狀態看到/g) || []).length, 1)
})
