import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnDialog, focusHold } from '../../ui/lib/core/dialog.mjs'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'
import { IMG_C, backend, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'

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

test('#7205 蓋滿畫面的浮層：打開時焦點進去、Tab 在裡面轉，關掉回原本的地方；重畫不會再搶一次', async () => {
  let st
  const m = mountComponent({
    components: { AsnDialog },
    setup() { st = globalThis.Vue.reactive({ on: false, n: 0, dlg: false }); return { st, hold: focusHold() } },
    template: '<div><button class="photo">照片</button><div v-if="st.on" class="view" :ref="hold" tabindex="-1" :data-n="st.n"><button class="save">另存</button><button class="shut">關閉</button></div><asn-dialog v-if="st.dlg" title="確認"><button class="yes">好</button></asn-dialog></div>',
  })
  const at = () => m.document.activeElement.getAttribute('class')
  const tab = async (over = {}) => { await m.trigger(m.document.activeElement, 'keydown', { key: 'Tab', bubbles: true, cancelable: true, ...over }); return at() }
  try {
    m.find('.photo').focus()
    st.on = true
    await m.nextTick()
    assert.equal(at(), 'view')
    assert.equal(await tab({ shiftKey: true }), 'shut')
    assert.equal(await tab(), 'save')
    st.n = 1
    await m.nextTick()
    assert.equal(at(), 'save')
    st.dlg = true
    await m.nextTick()
    m.document.body.querySelector('.yes').focus()
    assert.equal(await tab(), 'dlg-x', '上面還有對話框時由對話框管')
    m.document.activeElement.blur()
    assert.equal(await tab(), 'dlg-x')
    st.dlg = false
    await m.nextTick()
    assert.equal(at(), 'save')
    st.on = false
    await m.nextTick()
    assert.equal(at(), 'photo')
    m.find('.photo').blur()
    let kept = null
    m.window.addEventListener('keydown', e => { kept = e.defaultPrevented }, { once: true })
    await tab()
    assert.equal(kept, false, '關掉後不再攔 Tab')
    m.find('.photo').focus()
    st.on = true
    await m.nextTick()
    m.find('.photo').focus()
    m.find('.photo').blur()
    st.on = false
    await m.nextTick()
    assert.equal(m.document.activeElement.tagName, 'BODY', '焦點已經不在浮層裡就不搬')
  } finally { m.unmount() }
})

test('#7205 看大圖與標註圖片都接上', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/lib/${f}`, import.meta.url), 'utf8')
  assert.match(read('chat/chatpane/template.mjs'), /<div class="photo-viewer" :ref="holdViewer" tabindex="-1"/)
  assert.match(read('chat/chatpane/pane-photo.mjs'), /const holdViewer = focusHold\(\)/)
  assert.match(read('photo/annotator.mjs'), /<div class="annot" :ref="hold" tabindex="-1"/)
  assert.match(read('photo/annotator.mjs'), /return \{ hold: focusHold\(\),/)
})

test('#7205 看大圖按 Esc 會關、焦點回那張照片；只關這一層，不會連正在錄的語音一起取消', async () => {
  let cancelled = 0
  const voice = { ...createVoiceUi({ createMic: () => ({}) }), cancelMic: () => { cancelled++ } }
  voice.state.mic.phase = 'recording'
  const m = await mountPane(backend(), [IMG_C], { extra: () => ({ active: true, voice }) })
  try {
    const photo = m.find(`[data-att="${IMG_C.id}"]`)
    photo.focus()
    await m.trigger(photo, 'click')
    await settle(m)
    assert.ok(viewer(m), '看大圖要打開')
    assert.ok(viewer(m).contains(m.document.activeElement), '焦點要進看大圖')
    await m.trigger(m.document.activeElement, 'keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await settle(m)
    assert.ok(!viewer(m), 'Esc 要關掉看大圖')
    assert.ok(m.document.activeElement === photo, '焦點要回到那張照片')
    assert.equal(cancelled, 0, '同一下 Esc 不能再往下取消語音')
  } finally { m.unmount() }
})
