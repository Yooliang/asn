import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { reactive, rig } from '../helpers/narrow-sheet-rig.mjs'
import { pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { ADD_BUTTON_TEXT, ADD_PICK_TEXT, rosterView } from '../../ui/lib/account/account-roster.mjs'

const { AsnAccountList } = await import('../../ui/parts/account-list.mjs')
const { AsnAddPickDrawer } = await import('../../ui/parts/add-pick-drawer.mjs')
const { useAddPick } = await import('../../ui/pages/list/use-add-pick.mjs')

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const slots = { card: () => globalThis.Vue.h('li') }
const VIEW = rosterView({ accounts: [] }, { now: Date.parse('2026-12-21T00:00:00Z') })

function mountHost(P, addPick, events) {
  const { h } = globalThis.Vue
  const on = { onAdd: v => events.push(['add', v]), onAddPc: v => events.push(['add-pc', v]) }
  const Host = { setup: () => () => h(AsnAccountList, { ...P, title: VIEW.title, addsDevice: true, addPick, ...on }, { ...slots, default: () => h(AsnAddPickDrawer, { addPick, vendors: P.vendors, ...on }) }) }
  return mountComponent(Host)
}

async function setup(layout, { pick = true } = {}) {
  const t = rig()
  t.back.enter()
  const addPick = pick ? useAddPick(t.sheetNav) : null
  const P = reactive({ layout, vendors: VIEW.vendors, pairable: true })
  const events = []
  const m = mountHost(P, addPick, events)
  await settle(m)
  const emitted = kind => events.filter(e => e[0] === kind).map(e => [e[1]])
  return { ...t, m, P, addPick, emitted, events, end: closeAll(m, t) }
}
const closeAll = (m, t) => async () => {
  m.unmount()
  for (let i = 0; i < 3; i++) { t.flush(); await new Promise(r => setTimeout(r, 0)) }
  t.end()
}
const claudeAdd = m => m.find('[data-vendor="claude"] [data-addbar] button')
const items = m => m.findAll('.m-ops-item', m.document.body)

test('接線標記：只有窄版清單頁把抽屜狀態交給設定面板，抽屜走共用外殼', () => {
  assert.match(read('ui/pages/list/list.html'), /<settings-panel v-if="narrowSet\.panel"[^>]*:add-pick="addPick"/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /<asn-account-list [^>]*:add-pick="addPick"[^]*<asn-add-pick-drawer :add-pick="addPick"/)
  assert.match(read('ui/parts/add-pick-drawer.mjs'), /<asn-dialog [^>]*layout="stack"/)
  assert.match(read('ui/pages/list/use-add-pick.mjs'), /bindSheetBack\(\{ record: 'add-pick'/)
})

test('寬版：每列還是兩個原本的鈕、字與標籤不變、沒有抽屜', async () => {
  const t = await setup('split')
  try {
    const bar = t.m.find('[data-vendor="claude"] [data-addbar]')
    assert.deepEqual([...bar.querySelectorAll('button')].map(b => b.textContent), [ADD_BUTTON_TEXT.pc, ADD_BUTTON_TEXT.agent])
    assert.deepEqual([...bar.querySelectorAll('button')].map(b => b.getAttribute('aria-label')), ['＋一般設備（Claude）', '＋雲端代理（Claude）'])
    assertNoEl(t.m.document.body, '.m-ops')
  } finally { await t.end() }
})

test('窄版：每列只有一個「＋」，按了才從下方升起抽屜，兩個選項各有一句說明', async () => {
  const t = await setup('stack')
  try {
    const bars = t.m.findAll('[data-addbar]')
    assert.equal(bars.length, 5)
    assert.ok(bars.every(b => b.querySelectorAll('button').length === 1 && b.querySelector('button').textContent === '＋'))
    assert.equal(claudeAdd(t.m).getAttribute('aria-label'), ADD_PICK_TEXT.title('Claude'))
    assertNoEl(t.m.document.body, '.m-ops', '還沒按之前沒有抽屜')
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    assert.equal(t.m.find('.m-ops-h', t.m.document.body).textContent, '新增到Claude')
    assert.deepEqual(items(t.m).map(r => r.querySelector('.m-opt-t').textContent), ['一般設備', '雲端代理'])
    assert.deepEqual(items(t.m).map(r => r.querySelector('.m-opt-desc').textContent), [ADD_PICK_TEXT.notes.pc, ADD_PICK_TEXT.notes.agent])
    assert.equal(t.nav.sheet, 'add-pick')
    assert.deepEqual(t.emitted('add'), []); assert.deepEqual(t.emitted('add-pc'), [])
  } finally { await t.end() }
})

test('窄版：選「一般設備」才送出 add-pc、選「雲端代理」才送出 add，各自帶廠商，抽屜收掉', async () => {
  for (const [kind, event] of [['pc', 'add-pc'], ['agent', 'add']]) {
    const t = await setup('stack')
    try {
      const other = event === 'add' ? 'add-pc' : 'add'
      await t.m.trigger(t.m.find('[data-vendor="muse"] [data-addbar] button'), 'click'); await settle(t.m)
      await t.m.trigger(t.m.find(`[data-pick="${kind}"]`, t.m.document.body), 'click')
      t.flush(); await settle(t.m)
      assert.deepEqual(t.emitted(event), [['muse']], kind)
      assert.deepEqual(t.emitted(other), [], kind)
      assertNoEl(t.m.document.body, '.m-ops'); assert.equal(t.nav.sheet, '')
    } finally { await t.end() }
  }
})

test('窄版：取消鈕、點外面、系統返回鍵都能關抽屜，關掉不送出任何要求', async () => {
  const closers = {
    取消鈕: async t => t.m.trigger(t.m.find('.m-ops-cancel', t.m.document.body), 'click'),
    點外面: async t => t.m.trigger(t.m.find('.m-ops', t.m.document.body), 'click'),
    返回鍵: async t => { t.press() },
  }
  for (const [name, close] of Object.entries(closers)) {
    const t = await setup('stack')
    try {
      await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
      assert.equal(items(t.m).length, 2, name)
      await close(t); t.flush(); await settle(t.m)
      assertNoEl(t.m.document.body, '.m-ops', name)
      assert.equal(t.nav.sheet, '', name)
      assert.deepEqual(t.emitted('add'), [], name); assert.deepEqual(t.emitted('add-pc'), [], name)
    } finally { await t.end() }
  }
})

test('窄版沒接抽屜狀態時照舊兩個鈕（殼沒接返回鍵就不開抽屜）', async () => {
  const t = await setup('stack', { pick: false })
  try { assert.equal(t.m.find('[data-vendor="claude"] [data-addbar]').querySelectorAll('button').length, 2) } finally { await t.end() }
})

test('字串出口：一般設備的字只有一份、說明純中文白話', () => {
  assert.equal(ADD_BUTTON_TEXT.pc, '＋一般設備')
  for (const note of Object.values(ADD_PICK_TEXT.notes)) assert.doesNotMatch(note, /[A-Za-z]{4,}/)
})

const quiet = async t => { for (let i = 0; i < 3; i++) { t.flush(); await settle(t.m) } }

test('復原：抽屜開著時整份清單被拆掉（切到設備分頁、離開帳號頁、窄版轉寬版），狀態與返回記錄一起清掉，回來不會自己彈出', async () => {
  const t = await setup('stack')
  try {
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    assert.equal(t.addPick.st.vendor, 'claude')
    t.m.unmount(); await quiet({ ...t, m: { nextTick: () => Promise.resolve() } })
    assert.equal(t.addPick.st.vendor, '')
    assert.equal(t.nav.sheet, '')
    const again = mountHost(t.P, t.addPick, [])
    await settle(again)
    try { assertNoEl(again.document.body, '.m-ops', '回來時抽屜不會自己彈出') } finally { again.unmount() }
  } finally { await t.end() }
})

test('復原：同一份清單從窄版轉成寬版時抽屜關閉並清掉記錄', async () => {
  const t = await setup('stack')
  try {
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    t.P.layout = 'split'; await quiet(t)
    assert.equal(t.addPick.st.vendor, '')
    assert.equal(t.nav.sheet, '')
    assertNoEl(t.m.document.body, '.m-ops')
  } finally { await t.end() }
})

test('廠商中途不能再新增（不再可配對、或不在名單裡）：抽屜關閉，不會出現空標題', async () => {
  for (const change of [{ pairable: false }, { vendors: VIEW.vendors.filter(v => v.key !== 'claude') }]) {
    const t = await setup('stack')
    try {
      await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
      assert.equal(items(t.m).length, 2)
      Object.assign(t.P, change); await quiet(t)
      assert.equal(t.addPick.st.vendor, '', JSON.stringify(Object.keys(change)))
      assert.equal(t.nav.sheet, '')
      assertNoEl(t.m.document.body, '.m-ops')
    } finally { await t.end() }
  }
})

test('選定之後到跳頁完成之前，再按「＋」不會開第二個抽屜；跳頁後才恢復', async () => {
  const t = await setup('stack')
  try {
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    await t.m.trigger(t.m.find('[data-pick="pc"]', t.m.document.body), 'click')
    t.addPick.open('muse')
    assert.equal(t.addPick.st.vendor, '', '記錄還沒退完，不准再開')
    assert.equal(t.emitted('add-pc').length, 0, '還沒跳頁')
    for (let i = 0; i < 20 && t.nav.sheet !== ''; i++) { t.flush(); if (t.nav.sheet === '') break; await new Promise(r => setTimeout(r, 0)) }
    assert.equal(t.nav.sheet, '')
    t.addPick.open('muse')
    assert.equal(t.addPick.st.vendor, '', '記錄退完、跳頁還沒發生的空檔也不准再開')
    await settle(t.m)
    assert.deepEqual(t.emitted('add-pc'), [['claude']])
    t.addPick.open('muse'); await settle(t.m)
    assert.equal(t.addPick.st.vendor, 'muse', '跳頁完成後可以再開')
  } finally { await t.end() }
})

test('每個能新增的廠商：寬版兩個鈕、抽屜兩個選項（不會只剩一種）', async () => {
  const addable = VIEW.vendors.filter(v => ['claude', 'codex', 'gemini', 'grok', 'muse'].includes(v.key)).map(v => v.key)
  const wide = await setup('split')
  try {
    for (const key of addable) assert.equal(wide.m.find(`[data-vendor="${key}"] [data-addbar]`).querySelectorAll('button').length, 2, key)
  } finally { await wide.end() }
  for (const key of addable) {
    const t = await setup('stack')
    try {
      await t.m.trigger(t.m.find(`[data-vendor="${key}"] [data-addbar] button`), 'click'); await settle(t.m)
      assert.deepEqual(items(t.m).map(r => r.getAttribute('data-pick')), ['pc', 'agent'], key)
    } finally { await t.end() }
  }
})

test('取消鈕寫「取消」，關掉後焦點回到被按的「＋」', async () => {
  const t = await setup('stack')
  try {
    const plus = claudeAdd(t.m)
    plus.focus()
    await t.m.trigger(plus, 'click'); await settle(t.m)
    assert.equal(t.m.find('.m-ops-cancel', t.m.document.body).textContent, '取消')
    await t.m.trigger(t.m.find('.m-ops-cancel', t.m.document.body), 'click'); t.flush(); await settle(t.m)
    assert.ok(document.activeElement === claudeAdd(t.m))
  } finally { await t.end() }
})

test('所有可能是窄版的設定面板呼叫處都接了抽屜狀態；沒接的呼叫處不會是窄版', () => {
  const tags = ['ui/pages/list/list.html', 'ui/pages/panel/panel.html'].flatMap(f => [...read(f).matchAll(/<settings-panel\b[^>]*>/g)].map(m => ({ f, tag: m[0] })))
  assert.equal(tags.length, 3)
  for (const { f, tag } of tags) {
    const mayBeNarrow = /v-bind="narrowSet\.panel"|:layout=|\blayout=/.test(tag)
    assert.equal(/:add-pick="addPick"/.test(tag), mayBeNarrow, `${f} 的設定面板呼叫處：窄版要接 :add-pick，非窄版不要接`)
  }
  assert.ok(tags.some(t => /v-bind="narrowSet\.panel"/.test(t.tag) && /:add-pick="addPick"/.test(t.tag)))
})

test('窄版名單頁軌道有位移：抽屜掛到 body，不再靠頁內定位補丁；樣式沒有補丁、抽屜 class 還在', () => {
  const css = read('ui/parts/style-shell.css')
  assert.ok(!/\.nsw-pager \.nf-host:has\(\.asn-add-pick\)/.test(css), '不再有 nf-host 補丁')
  assert.ok(!/\.nsw-pager[^{]*\.m-ops:has\(> \.asn-add-pick\)/.test(css), '不再有 m-ops 補丁')
  assert.ok(css.includes('.nsw-pager{'), '前提：軌道樣式還在，上面的否定才有意義')
  assert.match(read('ui/parts/add-pick-drawer.mjs'), /<asn-dialog [^>]*class="asn-add-pick"/)
})

test('#5702 下拉關閉：抽屜收掉、返回記錄只退一次（不雙退）、不送出任何要求', async () => {
  const t = await setup('stack')
  try {
    const before = t.depth()
    await t.m.trigger(claudeAdd(t.m), 'click'); await settle(t.m)
    assert.equal(t.nav.sheet, 'add-pick')
    assert.equal(t.depth(), before + 1, '前提：開抽屜推了一筆記錄')
    await pullDown(t.m, { by: 260 }); await waitSettle()
    for (let i = 0; i < 3; i++) { t.flush(); await settle(t.m) }
    assertNoEl(t.m.document.body, '.m-ops', '下拉後抽屜收掉')
    assert.equal(t.addPick.st.vendor, '')
    assert.equal(t.nav.sheet, '')
    assert.equal(t.depth(), before, '記錄剛好退一筆，沒有多退')
    assert.equal(t.pending(), 0)
    assert.deepEqual(t.emitted('add'), []); assert.deepEqual(t.emitted('add-pc'), [])
  } finally { await t.end() }
})
