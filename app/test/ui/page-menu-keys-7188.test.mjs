import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createPageMenuKeys } from '../../ui/lib/roster/page-menu-keys.mjs'
import { createRowPress, rowPressBind } from '../../ui/lib/roster/row-press.mjs'
import { createTabKeys } from '../../ui/lib/roster/tab-keys.mjs'

let st
const opened = []
const Page = {
  setup() {
    const { onBeforeUnmount, reactive, ref } = globalThis.Vue
    st = reactive({ row: '', sub: false })
    opened.length = 0
    const subBtn = ref(null)
    const press = createRowPress({ onLong: (id, at) => { opened.push([id, at]); st.row = id } })
    const keys = createTabKeys({ ids: () => ['t1', 't2'], active: () => 't1', open: id => opened.push(['tab', id]), close: () => {}, canClose: () => true })
    const shut = () => { st.row = ''; st.sub = false }
    const onKeydown = createPageMenuKeys([
      { at: '.av-menu.sub', open: () => Boolean(st.row) && st.sub, opener: () => subBtn.value, shut: () => { st.sub = false } },
      { at: '.av-menu.main', open: () => st.row, shut },
    ], at => document.querySelector(at))
    const onEsc = e => { if (e.key === 'Escape') { if (st.sub) st.sub = false; else shut() } }
    document.addEventListener('keydown', onKeydown)
    document.addEventListener('keydown', onEsc)
    onBeforeUnmount(() => { document.removeEventListener('keydown', onKeydown); document.removeEventListener('keydown', onEsc) })
    return { st, subBtn, shut, rowOf: id => rowPressBind(press, id), tabOf: id => keys.over(id, rowPressBind(press, id)) }
  },
  template: `<div><button class="plain">別處</button>
    <ul><li v-for="id in ['r1', 'r2']" :key="id" v-bind="rowOf(id)"><button :class="id">{{ id }}</button></li></ul>
    <div class="tabs"><div v-for="id in ['t1', 't2']" :key="id" :class="id" :data-tab="id" v-bind="tabOf(id)">{{ id }}</div></div>
    <ul class="av-menu main" role="menu" v-if="st.row"><li><button role="menuitem" aria-disabled="true">釘選</button></li><li><button role="menuitem" @click="shut">開啟</button></li><li><button role="menuitem" ref="subBtn" @keydown.right="st.sub = true">模型</button></li></ul>
    <ul class="av-menu sub" role="menu" v-if="st.row && st.sub"><li><button role="menuitemradio">甲</button></li><li><button role="menuitemradio">乙</button></li></ul>
  </div>`,
}
const page = async run => {
  const m = mountComponent(Page)
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  const at = () => m.document.activeElement?.textContent?.trim()
  const press = async (key, over = {}) => { await m.trigger(m.document.activeElement, 'keydown', { key, bubbles: true, cancelable: true, ...over }); await settle(); return at() }
  try { await run({ m, at, press, settle }) } finally { m.unmount() }
}

test('#7188 名單列按選單鍵或 Shift＋F10：選單開在那一列下面，焦點到第一個能選的；上下移動；Esc 回那一列', () => page(async ({ m, press }) => {
  for (const [key, over] of [['ContextMenu', {}], ['F10', { shiftKey: true }]]) {
    m.find('.r2').focus()
    assert.equal(await press(key, over), '開啟')
    assert.deepEqual(opened.at(-1), ['r2', { clientX: 0, clientY: 0 }])
    assert.equal(await press('ArrowDown'), '模型')
    assert.equal(await press('ArrowDown'), '釘選')
    assert.equal(await press('Escape'), 'r2')
    assert.equal(st.row, '')
  }
  m.find('.r1').focus()
  assert.equal(await press('F10'), 'r1', '單按 F10 不是選單鍵')
  assert.equal(await press('ContextMenu', { isComposing: true }), 'r1')
}))

test('#7188 選了一項、或按 Tab 離開：選單收起，焦點回原本那一列', () => page(async ({ m, at, press, settle }) => {
  m.find('.r1').focus()
  await press('ContextMenu')
  await m.trigger(m.document.activeElement, 'click')
  await settle()
  assert.deepEqual([st.row, at()], ['', 'r1'])
  await press('ContextMenu')
  assert.deepEqual([await press('Tab'), st.row], ['r1', ''])
}))

test('#7188 二級選單：右方向鍵打開並進去，左方向鍵與 Esc 退回那一項', () => page(async ({ m, press }) => {
  m.find('.r1').focus()
  await press('ContextMenu')
  await press('End')
  for (const back of ['ArrowLeft', 'Escape']) {
    assert.equal(await press('ArrowRight'), '甲')
    assert.equal(await press('ArrowDown'), '乙')
    assert.equal(await press(back), '模型')
    assert.deepEqual([st.row, st.sub], ['r1', false])
  }
}))

test('#7188 用滑鼠右鍵打開不搶焦點；停在沒有選單的地方按選單鍵也不進去', () => page(async ({ m, at, press, settle }) => {
  m.find('.r1').focus()
  await m.trigger(m.find('.r2'), 'contextmenu', { bubbles: true, cancelable: true, button: 2 })
  await settle()
  assert.deepEqual([st.row, at()], ['r2', 'r1'])
  m.find('.plain').focus()
  assert.equal(await press('ContextMenu'), '別處')
}))

test('#7188 對話分頁兩組按鍵都有效：選單鍵開選單，Enter 打開分頁、方向鍵移動', () => page(async ({ m, press }) => {
  m.find('.t1').focus()
  assert.equal(await press('ArrowRight'), 't2')
  await press('Enter')
  assert.deepEqual(opened.at(-1), ['tab', 't2'])
  assert.equal(await press('ContextMenu'), '開啟')
  assert.equal(st.row, 't2')
  assert.equal(await press('Escape'), 't2')
}))

test('#7188 清單頁每一種右鍵選單都登記了，二級選單排在它的主選單前面', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  const src = read('use-devices-voice.mjs')
  const block = src.slice(src.indexOf('createPageMenuKeys(['), src.indexOf('    ], at =>', src.indexOf('createPageMenuKeys([')))
  const at = [...block.matchAll(/at: '([^']+)'/g)].map(x => x[1])
  assert.deepEqual(at, ['.av-menu.buddy-subpop', '.av-menu.room-menu', '.av-menu.buddy-menu', '.av-menu.ctab-menu', '.av-menu.device-menu', '.me-av .av-menu'])
  assert.ok(src.includes("document.addEventListener('keydown', pageMenus)"))
  const drawn = [...read('list.html').matchAll(/<ul class="(av-menu[^"]*)"/g)].map(x => x[1])
  assert.deepEqual(drawn.sort(), ['av-menu', 'av-menu buddy-menu', 'av-menu buddy-menu buddy-subpop', 'av-menu buddy-menu room-menu', 'av-menu ctab-menu', 'av-menu device-menu', 'av-menu launch-picker'].sort())
})
