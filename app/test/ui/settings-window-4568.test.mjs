import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { TERM_SERVER_LOCKED_NOTE, TERM_SERVER_OFF_NOTE, TERM_SERVER_ON_NOTE, TERM_SERVER_RESTART_NOTE } from '../../ui/lib/term/term-server-setting.mjs'

const bridge = (over = {}) => ({ enabled: true, running: true, legacy: false, takeoverAllowed: false, remoteLaunch: false, autoResume: true, mobileView: true, termServer: true, termServerSupported: true, termServerActive: true, termServerLocked: false, termServerBackground: 0, unaddressedTo: '', error: '', busy: false, confirm: false, ...over })
const state = (over = {}) => ({ closeTo: 'tray', trayOk: true, autostart: { supported: true, on: false, busy: false, blocked: '', note: '' }, guard: { supported: true, on: false, busy: false, paused: '', blocked: '' }, bridge: bridge(), ...over })
const panel = async (props = {}) => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  return mountComponent(SettingsPanel, { catKey: 'window', st: state(), ...props })
}
const titles = m => m.findAll('.asn-sec-title').map(e => e.childNodes[0].textContent.trim())
const labels = m => m.findAll('.asn-row-label > span').map(e => e.textContent.trim())
const toggle = (m, name) => m.find(`[role="switch"][aria-label="${name}"]`)
const ALL_LABELS = ['關閉視窗時', '登入時自動啟動 ASN', '意外關閉時自動重新開啟', '允許我的其他設備替這台開新夥伴', '電腦重開後自動接回夥伴', '夥伴共用同一個終端服務', '允許移動設備查看終端', '沒指定收件人的信交給']
const SWITCHES = [['登入時自動啟動 ASN', ['autostart', true]], ['意外關閉時自動重新開啟', ['guard', true]], ['允許我的其他設備替這台開新夥伴', ['bridge-launch', true]], ['電腦重開後自動接回夥伴', ['bridge-auto-resume', false]], ['夥伴共用同一個終端服務', ['bridge-term-server', false]], ['允許移動設備查看終端', ['bridge-mobile-view', false]]]

test('#4568 視窗與系統匣分成三段，原本的項目一個不少、順序照稿', async () => {
  for (const layout of ['split', 'stack']) {
    const m = await panel({ layout })
    try {
      assert.deepEqual(titles(m), ['關閉與啟動', '夥伴', '收發信'], layout)
      assert.deepEqual(labels(m), ALL_LABELS, layout)
      assert.equal(m.find('.asn-sec-aside').textContent.trim(), '這台的收發信由 ASN 負責')
      assert.ok(m.find('.asn-window-set').classList.contains(`is-${layout}`), layout)
    } finally { m.unmount() }
  }
})

test('#4568 每一個項目都改得動，送出的指令和改版前相同', async () => {
  const m = await panel()
  try {
    for (const [name, act] of SWITCHES) {
      m.clearEmitted()
      await m.trigger(toggle(m, name), 'click')
      assert.deepEqual(m.emitted('act'), [act], name)
    }
    m.clearEmitted()
    await m.trigger(m.find('select[aria-label="關閉視窗時"]'), 'change', { value: 'quit' })
    await m.trigger(m.find('input[aria-label="沒指定收件人的信交給哪個視窗"]'), 'change', { value: '辦公室' })
    assert.deepEqual(m.emitted('act'), [['closeTo', 'quit'], ['bridge-unaddressed', '辦公室']])
  } finally { m.unmount() }
})

test('#4568 說明收進「？」，點開才出現', async () => {
  const m = await panel()
  try {
    const text = () => m.container.textContent
    for (const [name, sentence] of [['意外關閉時自動重新開啟', '只在 ASN 意外關閉時重開'], ['電腦重開後自動接回夥伴', '接回原本的對話'], ['夥伴共用同一個終端服務', TERM_SERVER_ON_NOTE], ['沒指定收件人的信交給', '沒有指定收件人']]) {
      assert.ok(!text().includes(sentence), `${name}：預設不展開`)
      await m.trigger(m.find(`.asn-help[aria-label="${name}說明"]`), 'click')
      assert.ok(text().includes(sentence), `${name}：點開看得到`)
    }
  } finally { m.unmount() }
})

test('#4568 出錯、被擋、需要人處理的話不收進「？」，直接看得到', async () => {
  const st = state({
    trayOk: false,
    autostart: { supported: true, on: false, busy: false, blocked: '自動啟動被擋住了', note: '' },
    guard: { supported: true, on: true, busy: false, paused: '已暫停自動重開', blocked: '' },
    bridge: bridge({ running: false, legacy: true, takeoverAllowed: true, termServer: false, termServerActive: true, error: '這台電腦還沒有節點金鑰' }),
  })
  const m = await panel({ st })
  try {
    const text = m.container.textContent
    for (const s of ['建不起系統匣圖示', '自動啟動被擋住了', '已暫停自動重開', '恢復自動重開', TERM_SERVER_RESTART_NOTE, '由舊版收發信小程式負責', '改由 ASN 負責', '這台電腦還沒有節點金鑰']) assert.ok(text.includes(s), s)
    assertNoEl(m, '.asn-sec-aside', '收發信不是 ASN 負責時小標右側不寫')
    assert.equal(toggle(m, '登入時自動啟動 ASN').disabled, true)
  } finally { m.unmount() }
})

test('#4568 舊版後端沒有這些功能：只剩關閉與啟動一段', async () => {
  const m = await panel({ st: state({ autostart: { supported: false }, guard: undefined, bridge: undefined }) })
  try {
    assert.deepEqual(titles(m), ['關閉與啟動'])
    assert.deepEqual(labels(m), ['關閉視窗時'])
  } finally { m.unmount() }
})

test('#4568 終端服務的說明和現況分開：固定關著時現況直接寫出來', async () => {
  const { termServerHelp, termServerStateLine } = await import('../../ui/lib/term/term-server-setting.mjs')
  const locked = bridge({ termServer: false, termServerActive: false, termServerLocked: true, termServerBackground: 2 })
  assert.equal(termServerHelp(locked), TERM_SERVER_OFF_NOTE)
  assert.ok(termServerStateLine(locked).startsWith(TERM_SERVER_LOCKED_NOTE) && termServerStateLine(locked).includes('還有 2 位夥伴'))
  assert.equal(termServerStateLine(bridge()), '')
  assert.equal(termServerHelp(null), '')
  assert.equal(termServerStateLine(undefined), '')
})
