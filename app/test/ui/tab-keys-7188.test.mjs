import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createTabKeys } from '../../ui/lib/roster/tab-keys.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const html = read('pages/list/list.html')
const row = html.split('\n').find(l => l.includes('class="ctab" :data-tab="t.id"'))
const cross = html.split('\n').find(l => l.includes('class="ctab-x"'))

let st
const Tabs = {
  setup() {
    st = globalThis.Vue.reactive({ ids: ['A', 'B', 'C', 'D'], on: 'B', opened: [], shut: [] })
    const keys = createTabKeys({
      ids: () => st.ids, active: () => st.on, canClose: id => id !== 'A',
      open: id => { st.on = id; st.opened.push(id) },
      close: id => { st.ids = st.ids.filter(x => x !== id); st.shut.push(id); if (st.on === id) st.on = st.ids[0] },
    })
    return { st, keys }
  },
  template: '<div><div v-for="id in st.ids" :key="id" class="ctab" :data-tab="id" v-bind="keys.bind(id)"><button class="ctab-x" :tabindex="keys.indexOf(id)">✕</button></div></div>',
}
const mounted = async run => {
  const m = mountComponent(Tabs)
  const tab = id => m.find(`[data-tab="${id}"]`)
  const at = () => m.document.activeElement?.dataset?.tab ?? ''
  const press = async (key, over = {}) => { await m.trigger(m.document.activeElement, 'keydown', { key, cancelable: true, ...over }); await m.nextTick() }
  const stops = () => m.findAll('.ctab').filter(e => e.getAttribute('tabindex') === '0').map(e => e.dataset.tab)
  const crosses = () => m.findAll('.ctab-x').filter(e => e.getAttribute('tabindex') === '0').map(e => e.parentElement.dataset.tab)
  try { await run({ m, tab, at, press, stops, crosses, opened: () => st.opened, shut: () => st.shut }) } finally { m.unmount() }
}

test('#7188 對話分頁只有一站可以 Tab 到：預設是開著的那個，「✕」跟著它', () => mounted(async ({ stops, crosses }) => {
  assert.deepEqual([stops(), crosses()], [['B'], ['B']])
}))

test('#7188 左右方向鍵、Home、End 只移動焦點，到頭尾就停；按 Enter 或空白鍵才打開', () => mounted(async ({ m, tab, at, press, stops, opened }) => {
  tab('B').focus()
  const seen = []
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowLeft', 'End']) { await press(k); seen.push(at()) }
  assert.deepEqual(seen, ['C', 'D', 'D', 'C', 'A', 'A', 'D'])
  assert.deepEqual([stops(), opened()], [['D'], []])
  await press('Enter')
  await press('Home')
  await press(' ')
  assert.deepEqual(opened(), ['D', 'A'])
  tab('C').focus()
  await m.nextTick()
  tab('C').blur()
  await m.nextTick()
  assert.deepEqual(stops(), ['A'], '離開分頁列後，下次 Tab 回到開著的那個')
}))

test('#7188 Delete 關掉停著的分頁，焦點到旁邊那個；釘選的不關', () => mounted(async ({ tab, at, press, shut }) => {
  tab('A').focus()
  await press('Delete')
  assert.deepEqual([shut(), at()], [[], 'A'])
  tab('C').focus()
  await press('Delete')
  assert.deepEqual([shut(), at()], [['C'], 'D'])
  await press('Delete')
  assert.deepEqual([shut(), at()], [['C', 'D'], 'B'])
}))

test('#7188 停在「✕」時按鍵不歸分頁管；帶 Alt、Ctrl、Shift 的組合鍵不搶', () => mounted(async ({ m, tab, at, press, opened, shut }) => {
  const x = tab('B').querySelector('.ctab-x')
  x.focus()
  for (const k of ['Enter', 'Delete', 'ArrowRight']) await press(k)
  assert.equal(m.document.activeElement, x)
  tab('B').focus()
  for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) for (const k of ['ArrowRight', 'Enter', 'Delete']) await press(k, { [mod]: true })
  assert.deepEqual([at(), opened(), shut()], ['B', [], []])
}))

test('#7188 清單頁的對話分頁真的接上：長按、拖曳與鍵盤同一組綁定，開與關走原本那兩支', () => {
  assert.ok(row.includes('v-bind="chatTabPressOf(t.id)"'))
  assert.ok(cross.includes(':tabindex="chatTabCloseIndex(t.id)"'))
  const page = read('pages/list/use-devices-voice.mjs')
  assert.match(page, /const chatTabPressOf = id => \(\{ \.\.\.rowPressBind\(headTabPress, \{ tab: id \}\), \.\.\.tabKeys\.bind\(id\) \}\)/)
  assert.match(page, /createTabKeys\(\{[^\n]*open: id => activateTab\(id\), close: id => closeOneChatTab\(id\), canClose: id => !isChatTabPinned\(id\) \}\)/)
  assert.ok(read('parts/style-shell.css').includes('.ctab:focus-visible{outline-offset:-2px}'), '分頁列會裁掉外圍，焦點框要畫在裡面')
})
