import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnDialog } from '../../ui/lib/core/dialog.mjs'

const mount = (inner, extra = '') => mountComponent({
  components: { AsnDialog },
  template: `<div><button class="behind">關閉並結束</button><asn-dialog title="一" class="one">${inner}</asn-dialog>${extra}</div>`,
})
const run = async (inner, fn, extra) => {
  const m = mount(inner, extra)
  const el = s => m.document.body.querySelector(s)
  const at = () => { const e = m.document.activeElement; return e.getAttribute('class') ?? e.tagName }
  const tab = async (from, over = {}) => {
    if (from) el(from).focus()
    let kept = false
    const seen = e => { kept = e.defaultPrevented }
    m.window.addEventListener('keydown', seen)
    await m.trigger(m.document.activeElement, 'keydown', { key: 'Tab', bubbles: true, cancelable: true, ...over })
    m.window.removeEventListener('keydown', seen)
    return [kept, at()]
  }
  const back = (from, over = {}) => tab(from, { shiftKey: true, ...over })
  try { await fn({ m, el, at, tab, back }) } finally { m.unmount() }
}
const TWO = '<input class="a"><button class="b">乙</button>'

test('#7205 Tab 走到最後一個就回到第一個，Shift＋Tab 反過來；中間的照瀏覽器原本走', () => run(TWO, async ({ tab, back }) => {
  assert.deepEqual(await tab('.b'), [true, 'dlg-x'])
  assert.deepEqual(await back('.dlg-x'), [true, 'b'])
  assert.deepEqual(await tab('.a'), [false, 'a'])
  assert.deepEqual(await back('.a'), [false, 'a'])
  assert.deepEqual(await back('.dlg-x', { key: 'Unidentified', code: 'Tab' }), [true, 'b'], 'Linux 的 Shift＋Tab 送出來的 key 不是 Tab')
}))

test('#7205 剛打開、焦點還在框上：Tab 照原本往下，Shift＋Tab 到最後一個；焦點掉到頁面上也拉回框裡', () => run(TWO, async ({ m, el, at, tab, back }) => {
  assert.ok(m.document.activeElement === el('.one'))
  assert.deepEqual(await tab(), [false, 'dlg one'])
  assert.deepEqual(await back(), [true, 'b'])
  m.document.activeElement.blur()
  assert.equal(at(), 'BODY')
  assert.deepEqual(await tab(), [true, 'dlg-x'])
}))

test('#7205 反灰、藏起來、tabindex 是 -1 的不算最後一個', () => run(`${TWO}<button class="c" disabled>丙</button><div style="display:none"><button class="e">戊</button></div><button class="f" tabindex="-1">己</button>`, async ({ tab, back }) => {
  assert.deepEqual(await tab('.b'), [true, 'dlg-x'])
  assert.deepEqual(await back('.dlg-x'), [true, 'b'])
}))

test('#7205 單選鈕一組只停一站：選了哪個就是哪個，都沒選停第一個', () => run('<input class="r1" type="radio" name="g"><input class="r2" type="radio" name="g"><input class="r3" type="radio" name="g">', async ({ el, back, tab }) => {
  assert.deepEqual(await back('.dlg-x'), [true, 'r1'])
  el('.r2').checked = true
  assert.deepEqual(await back('.dlg-x'), [true, 'r2'])
  assert.deepEqual(await tab('.r2'), [true, 'dlg-x'])
}))

test('#7205 兩個疊著只管最上面那個；焦點在框外別的浮層時不搶', () => run(TWO, async ({ tab }) => {
  assert.deepEqual(await tab('.two .z'), [true, 'dlg-x'])
  assert.deepEqual(await tab('.b'), [false, 'b'])
  assert.deepEqual(await tab('.behind'), [false, 'behind'])
}, '<asn-dialog title="二" class="two"><button class="z">末</button></asn-dialog>'))

test('#7205 底部抽屜沒有 ✕，一樣在抽屜裡轉；裡面什麼都不能按就停在抽屜本身', async () => {
  for (const [inner, want] of [[() => globalThis.Vue.h('button', { class: 'only' }, '好'), 'only'], [() => globalThis.Vue.h('p', '處理中'), 'm-ops-panel']]) {
    const m = mountComponent(AsnDialog, { title: '抽屜', layout: 'stack' }, { slots: { default: inner } })
    try {
      const first = m.document.body.querySelector('.only') ?? m.document.activeElement
      first.focus()
      if (want === 'm-ops-panel') first.blur()
      await m.trigger(m.document.activeElement, 'keydown', { key: 'Tab', bubbles: true, cancelable: true })
      assert.equal(m.document.activeElement.getAttribute('class'), want)
    } finally { m.unmount() }
  }
})
