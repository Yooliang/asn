import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { rig } from '../helpers/narrow-sheet-rig.mjs'
import { ADD_BUTTON_TEXT, ADD_PICK_TEXT, rosterView } from '../../ui/lib/account/account-roster.mjs'

const { AsnAccountList } = await import('../../ui/parts/account-list.mjs')
const { useAddPick } = await import('../../ui/pages/list/use-add-pick.mjs')

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const slots = { card: () => globalThis.Vue.h('li') }
const VIEW = rosterView({ accounts: [] }, { now: Date.parse('2026-12-21T00:00:00Z') })

async function setup(layout, { pick = true } = {}) {
  const t = rig()
  t.back.enter()
  const addPick = pick ? useAddPick(t.sheetNav) : null
  const m = mountComponent(AsnAccountList, { layout, vendors: VIEW.vendors, title: VIEW.title, pairable: true, addsDevice: true, addPick }, { slots })
  await settle(m)
  return { ...t, m, addPick, end: () => { m.unmount(); t.end() } }
}
const claudeAdd = m => m.find('[data-vendor="claude"] [data-addbar] button')
const items = m => m.findAll('.m-ops-item')

test('接線標記：只有窄版清單頁把抽屜狀態交給設定面板，抽屜走共用外殼', () => {
  assert.match(read('ui/pages/list/list.html'), /<settings-panel v-if="narrowSet\.panel"[^>]*:add-pick="addPick"/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /<asn-account-list [^>]*:add-pick="addPick"/)
  assert.match(read('ui/parts/add-pick-drawer.mjs'), /<asn-dialog layout="stack"/)
  assert.match(read('ui/pages/list/use-add-pick.mjs'), /bindSheetBack\(\{ record: 'add-pick'/)
})

test('寬版：每列還是兩個原本的鈕、字與標籤不變、沒有抽屜', async () => {
  const t = await setup('split')
  try {
    const bar = t.m.find('[data-vendor="claude"] [data-addbar]')
    assert.deepEqual([...bar.querySelectorAll('button')].map(b => b.textContent), [ADD_BUTTON_TEXT.pc, ADD_BUTTON_TEXT.agent])
    assert.deepEqual([...bar.querySelectorAll('button')].map(b => b.getAttribute('aria-label')), ['＋一般設備（Claude）', '＋雲端代理（Claude）'])
    assertNoEl(t.m, '.m-ops')
  } finally { t.end() }
})

test('窄版：每列只有一個「＋」，按了才從下方升起抽屜，兩個選項各有一句說明', async () => {
  const t = await setup('stack')
  try {
    const bars = t.m.findAll('[data-addbar]')
    assert.equal(bars.length, 4)
    assert.ok(bars.every(b => b.querySelectorAll('button').length === 1 && b.querySelector('button').textContent === '＋'))
    assert.equal(claudeAdd(t.m).getAttribute('aria-label'), ADD_PICK_TEXT.title('Claude'))
    assertNoEl(t.m, '.m-ops', '還沒按之前沒有抽屜')
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    assert.equal(t.m.find('.m-ops-h').textContent, '新增到Claude')
    assert.deepEqual(items(t.m).map(r => r.querySelector('.m-opt-t').textContent), ['一般設備', '雲端代理'])
    assert.deepEqual(items(t.m).map(r => r.querySelector('.m-opt-desc').textContent), [ADD_PICK_TEXT.notes.pc, ADD_PICK_TEXT.notes.agent])
    assert.equal(t.nav.sheet, 'add-pick')
    assert.deepEqual(t.m.emitted('add'), []); assert.deepEqual(t.m.emitted('add-pc'), [])
  } finally { t.end() }
})

test('窄版：選「一般設備」才送出 add-pc、選「雲端代理」才送出 add，各自帶廠商，抽屜收掉', async () => {
  for (const [kind, event] of [['pc', 'add-pc'], ['agent', 'add']]) {
    const t = await setup('stack')
    try {
      const other = event === 'add' ? 'add-pc' : 'add'
      await t.m.trigger(t.m.find('[data-vendor="muse"] [data-addbar] button'), 'click'); await settle(t.m)
      await t.m.trigger(t.m.find(`[data-pick="${kind}"]`), 'click')
      t.flush(); await settle(t.m)
      assert.deepEqual(t.m.emitted(event), [['muse']], kind)
      assert.deepEqual(t.m.emitted(other), [], kind)
      assertNoEl(t.m, '.m-ops'); assert.equal(t.nav.sheet, '')
    } finally { t.end() }
  }
})

test('窄版：取消鈕、點外面、系統返回鍵都能關抽屜，關掉不送出任何要求', async () => {
  const closers = {
    取消鈕: async t => t.m.trigger(t.m.find('.m-ops-cancel'), 'click'),
    點外面: async t => t.m.trigger(t.m.find('.m-ops'), 'click'),
    返回鍵: async t => { t.press() },
  }
  for (const [name, close] of Object.entries(closers)) {
    const t = await setup('stack')
    try {
      await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
      assert.equal(items(t.m).length, 2, name)
      await close(t); t.flush(); await settle(t.m)
      assertNoEl(t.m, '.m-ops', name)
      assert.equal(t.nav.sheet, '', name)
      assert.deepEqual(t.m.emitted('add'), [], name); assert.deepEqual(t.m.emitted('add-pc'), [], name)
    } finally { t.end() }
  }
})

test('窄版沒接抽屜狀態時照舊兩個鈕（殼沒接返回鍵就不開抽屜）', async () => {
  const t = await setup('stack', { pick: false })
  try { assert.equal(t.m.find('[data-vendor="claude"] [data-addbar]').querySelectorAll('button').length, 2) } finally { t.end() }
})

test('字串出口：一般設備的字只有一份、說明純中文白話', () => {
  assert.equal(ADD_BUTTON_TEXT.pc, '＋一般設備')
  for (const note of Object.values(ADD_PICK_TEXT.notes)) assert.doesNotMatch(note, /[A-Za-z]{4,}/)
})
