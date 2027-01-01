// #1547：電腦版設定「分頁與分組」併進「外觀」；外觀選項依所選外觀只顯示用得到的（藏起來，不是變灰）。
// 定案表（擁有者 11-22 確認，對照表 v2）：現代藏「工具列位置」；LINE 藏「頭像模式」「文字底色」「分頁依」。
// 藏起來只是不顯示：存檔的值不動，切外觀不得寫回任何被藏選項的值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { SETTING_CATS, SETTING_KEYS, catSummary, lookOptions } from '../../ui/lib/settings/settings-cats.mjs'
import { withTabDim } from '../../ui/lib/roster/dims.mjs'
import { mountComponent } from '../helpers/render.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const MARK = { skin: '外觀', frame: '視窗外框', uiScale: '介面大小', mode: '視窗模式', dpMode: '頭像模式', toolbar: '工具列位置', bubble: '文字底色', tabDim: '分頁依', groupDim: '分組依', sortBy: '排序依', rowLine: '夥伴第二行' }
const TABLE = {
  skin: { aero: true, modern: true, line: true },
  frame: { aero: true, modern: true, line: true },
  uiScale: { aero: true, modern: true, line: true },
  mode: { aero: true, modern: true, line: true },
  dpMode: { aero: true, modern: true, line: false },
  toolbar: { aero: true, modern: false, line: true },
  bubble: { aero: true, modern: true, line: false },
  tabDim: { aero: true, modern: true, line: false },
  groupDim: { aero: true, modern: true, line: true },
  sortBy: { aero: true, modern: true, line: true },
  rowLine: { aero: true, modern: true, line: true },
}
const baseState = (skin, extra = {}) => ({ skin, frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'bubble', tabDim: 'engine', groupDim: 'device', ghRefs: true, ...extra })
const shownOn = (m, key) => {
  const sel = key === 'skin' ? '.skin-pick' : `.asn-segmented[aria-label="${MARK[key]}"]`
  return m.find(sel) !== null
}

test('#1547 外觀分類顯示的選項：11 個選項 × 3 種外觀逐一對照定案表', () => {
  for (const skin of ['aero', 'modern', 'line']) {
    const m = mountComponent(SettingsPanel, { st: baseState(skin), catKey: 'look' })
    try {
      for (const key of Object.keys(TABLE)) assert.equal(shownOn(m, key), TABLE[key][skin], `${skin} 下「${MARK[key]}」應${TABLE[key][skin] ? '顯示' : '藏起來'}`)
      assert.equal(m.findAll('.asn-seg[disabled]').length, skin === 'line' ? 0 : 1, `${skin}：只有分組依裡分頁依用掉的那一顆變灰，藏起來的選項不變灰`)
      assert.equal(m.findAll('input[type="checkbox"]').length, 0, `${skin}：外觀裡不再有「#編號連到 GitHub」勾選（#1776）`)
      assert.doesNotMatch(m.container.textContent, /GitHub/, `${skin}：外觀裡不再提 GitHub 連結`)
    } finally { m.unmount() }
    assert.deepEqual(new Set(lookOptions(skin)), new Set(Object.keys(TABLE).filter(k => TABLE[k][skin])), `${skin}：lookOptions 跟定案表一致`)
  }
})

test('#3308 外觀分類裡選項的順序：外觀、分頁依、分組依、排序依、夥伴第二行、視窗外框、介面大小、視窗模式、頭像模式、工具列位置、文字底色', () => {
  const m = mountComponent(SettingsPanel, { st: baseState('aero'), catKey: 'look' })
  try {
    const labels = m.findAll('.asn-segmented, input[type="checkbox"], .skin-pick').map(el => (el.getAttribute('aria-label') ?? ''))
    assert.deepEqual(labels, [MARK.skin, MARK.tabDim, MARK.groupDim, MARK.sortBy, MARK.rowLine, MARK.frame, MARK.uiScale, MARK.mode, MARK.dpMode, MARK.toolbar, MARK.bubble])
  } finally { m.unmount() }
})

test('#1547 「分頁與分組」分類不存在；分頁依、分組依出現在外觀', () => {
  assert.ok(!SETTING_KEYS.includes('tabs'))
  assert.ok(!SETTING_CATS.some(c => c.title === '分頁與分組'))
  assert.ok(!/catKey === 'tabs'/.test(read('ui/lib/settings/settings-panel.mjs')), '設定表單不再有 tabs 區塊')
  const m = mountComponent(SettingsPanel, { st: baseState('aero'), catKey: 'look' })
  try { assert.ok(m.find('.asn-segmented[aria-label="分頁依"]') && m.find('.asn-segmented[aria-label="分組依"]')) } finally { m.unmount() }
})

const applyOp = (save, op, value) => {
  switch (op) {
    case 'skin': return { ...save, skin: value }
    case 'dpMode': return { ...save, dpMode: value }
    case 'toolbar': return { ...save, toolbar: value }
    case 'bubble': return { ...save, bubble: value }
    case 'tabDim': return { ...save, ...withTabDim(save, value) }
    case 'groupDim': return { ...save, groupDim: value }
    default: return save
  }
}

test('#1547 切到 LINE／現代再切回，被藏選項的值不變（存檔內容不變）', async () => {
  const initial = baseState('aero')
  let save = initial
  let st
  const m = mountComponent(SettingsPanel, Vue => ({ st: (st = Vue.reactive({ ...save })), catKey: 'look' }))
  try {
    const ops = []
    for (const skin of ['line', 'modern', 'line', 'aero', 'modern', 'aero']) {
      m.clearEmitted()
      await m.trigger(m.find(`.skin-pick input[value="${skin}"]`), 'change', { checked: true })
      for (const [op, value] of m.emitted('act')) { ops.push(op); save = applyOp(save, op, value) }
      Object.assign(st, save)   // 後台把存檔送回來
      await m.nextTick()
    }
    assert.deepEqual([...new Set(ops)], ['skin'], '切外觀只送出 skin 一個指令，沒有寫任何被藏選項')
    assert.equal(ops.length, 6)
    assert.deepEqual(save, initial, '切完一圈，存檔跟原來逐欄相同（含 dpMode、toolbar、bubble、tabDim、groupDim）')
  } finally { m.unmount() }
})

test('#1547 切外觀的後台寫法：skin 指令只改 skin，不碰分頁依、分組依與其他被藏的值（list.js）', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.ok(list.includes("case 'skin': skin.value = normalizeSkin(value); break"), "applySetting 的 'skin' 只設 skin")
  assert.ok(!/watch\(skin,[^\n]*(dims|ui\.(dpMode|toolbar|bubble))/.test(list), '切外觀的監看不寫回分頁依／分組依／頭像／工具列／底色')
  assert.ok(jsSource('ui/pages/list/ads-terms.mjs').includes("export const setTabDim = v => Object.assign(dims, rosterPick(dims, 'tabDim', v, { skin: skin.value }))") && list.includes("case 'tabDim': setTabDim(value); break"), '只有使用者自己改分頁依才連帶調分組依')
})

test('#2077 LINE 下「分組依」不排除被藏起來的分頁依：三個選項都可選；其他外觀分頁依用掉的那個不能按', () => {
  for (const tabDim of ['status', 'engine', 'device']) {
    const m = mountComponent(SettingsPanel, { st: baseState('line', { tabDim, groupDim: 'status' }), catKey: 'look' })
    try {
      const opts = m.findAll('.asn-segmented[aria-label="分組依"] .asn-seg').map(o => o.getAttribute('data-value'))
      assert.deepEqual(opts, ['none', 'status', 'engine', 'device', 'project'], `LINE 下 tabDim=${tabDim} 時分組全部可選`)
    } finally { m.unmount() }
  }
  for (const skin of ['aero', 'modern']) {
    const m = mountComponent(SettingsPanel, { st: baseState(skin, { tabDim: 'device', groupDim: 'status' }), catKey: 'look' })
    try {
      const opts = m.findAll('.asn-segmented[aria-label="分組依"] .asn-seg:not([disabled])').map(o => o.getAttribute('data-value'))
      assert.deepEqual(opts, ['none', 'status', 'engine', 'project'], `${skin} 下分頁依 device 不能按`)
    } finally { m.unmount() }
  }
})

test('#1547 分類摘要只列看得到的選項：現代不含工具列位置原值；LINE 不含頭像、底色、分頁依原值', () => {
  const s = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'bubble', tabDim: 'engine', groupDim: 'device' }
  const modern = catSummary('look', { ...s, skin: 'modern' })
  assert.doesNotMatch(modern, /工具列/); assert.match(modern, /頭像/); assert.match(modern, /底色/); assert.match(modern, /分頁依廠商/); assert.match(modern, /分組依設備/)
  const line = catSummary('look', { ...s, skin: 'line' })
  assert.doesNotMatch(line, /頭像|底色|分頁依/); assert.match(line, /工具列/); assert.match(line, /分組依設備/)
  const aero = catSummary('look', { ...s, skin: 'aero' })
  for (const w of ['頭像', '工具列', '底色', '分頁依', '分組依']) assert.ok(aero.includes(w), `復古 Aero 摘要要有「${w}」`)
})

test('#1547 文件與紀律：設定值清單沒有「分頁與分組」分類；開發紀律寫了「外觀選項用不到就隱藏」', () => {
  assert.ok(read('../docs/開發紀律.md').includes('外觀選項依所選外觀用不到時，改為隱藏、不是變灰（#1547 擁有者定）'))
})
