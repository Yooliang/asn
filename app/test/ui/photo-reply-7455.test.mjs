import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { findQuoted, replyTarget } from '../../ui/lib/chat/reply-quote.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const id = n => `0f8fad5b-d9cb-469f-a165-7086772895${String(n).padStart(2, '0')}`
const pic = (n, name = '貓.webp') => ({ id: id(n), kind: 'image', name, mime: 'image/webp', bytes: 10, width: 80, height: 60 })
const doc = (n, name = '報告.pdf') => ({ id: id(n), kind: 'file', name, mime: 'application/pdf', bytes: 10 })
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const room = { id: 'room:1', node: '', nick: '測試群', status: 'online', room: true, group: true, mentionable: [{ label: '小明', kind: 'human' }] }

function pane(t, log, extra = {}) {
  const keep = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const opened = []
  const photoApi = { fetch: async x => { opened.push(x); return { data_url: 'data:image/webp;base64,AA==' } }, save: async () => '' }
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log, noBar: true, photoApi, ...extra })
  t.after(() => { m.unmount(); keep.unmount() })
  return Object.assign(m, { opened })
}
const narrow = (t, m) => {
  const area = m.document.createElement('section')
  area.className = 'chat-area m-body'
  const pane = m.find('.chatpane')
  pane.replaceWith(area)
  area.append(pane)
  t.after(() => area.replaceWith(pane))
  const at = (el, left, top, width, height) => { el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height }) }
  at(area, 0, 0, 390, 760)
  return at
}
const rightClick = (m, el) => m.trigger(el, 'contextmenu')
const keys = m => m.findAll('.msg-menu:not(.msg-menu-sub) .msg-menu-item').map(e => e.dataset.key)
async function longPress(m, el) {
  mock.timers.enable({ apis: ['setTimeout'] })
  el.dispatchEvent(new m.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 5, clientY: 5 }))
  mock.timers.tick(500)
  mock.timers.reset()
  el.dispatchEvent(new m.window.PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
  await m.nextTick()
}

test('#7455 群組附件上面不再多一行檔名；說明留著，人自己打的字不動', () => {
  const [one, many, said, typed] = roomLog([
    { seq: 1, from: 'x', body: '〔照片〕貓.webp', attachments: [pic(1)] },
    { seq: 2, from: 'x', body: '〔檔案〕a.pdf\n〔檔案〕b.pdf', attachments: [doc(2, 'a.pdf'), doc(3, 'b.pdf')] },
    { seq: 3, from: 'x', body: '〔照片〕貓.webp\n看這隻', attachments: [pic(4)] },
    { seq: 4, from: 'x', body: '〔照片〕是我打的字' },
  ], [], [], { photos: true })
  assert.deepEqual([one.text, many.text, said.text, typed.text], ['', '', '看這隻', '〔照片〕是我打的字'])
  assert.equal(many.photos.length, 2)
})

test('#7455 引用只有附件的訊息：摘要寫〔照片〕檔名，點引用找得回那一則', () => {
  const log = [{ k: 'them', who: '甲', text: '', photos: [pic(1)] }, { k: 'them', who: '甲', text: '', photos: [doc(2)] }, { k: 'me', text: '好' }]
  assert.equal(replyTarget(log[0], { friend }).excerpt, '〔照片〕貓.webp')
  assert.equal(replyTarget(log[1], { friend }).excerpt, '〔檔案〕報告.pdf')
  assert.equal(findQuoted(log, 2, { author: '甲', excerpt: '〔檔案〕報告.pdf' }), 1)
  assert.equal(replyTarget({ k: 'them', text: '' }, { friend }), null)
  assert.equal(replyTarget({ k: 'them', text: '看這隻', photos: [pic(1)] }, { friend }).excerpt, '看這隻')
})

for (const [name, who] of [['一對一', friend], ['群組', room]]) {
  test(`#7455 ${name}右鍵只有照片的訊息：選單只有用得到的項目，回覆帶出引用列`, async t => {
    const m = pane(t, [{ k: 'them', who: '小明', seq: 3, t: Date.now(), text: '', photos: [pic(1)] }], { friend: who })
    assertNoEl(m, '.msgs .m-body')
    await rightClick(m, m.find('.att-frame'))
    assert.deepEqual(keys(m), who.room ? ['reply', 'mention'] : ['reply'])
    await m.trigger(m.find('.msg-menu-item[data-key="reply"]'), 'click')
    assert.ok(m.find('.reply-bar').textContent.includes('〔照片〕貓.webp'))
  })
}

test('#7455 長按照片開選單，放開後那一下不會打開大圖', async t => {
  const m = pane(t, [{ k: 'them', t: Date.now(), text: '', photos: [pic(1)] }])
  await longPress(m, m.find('.att-frame'))
  assert.ok(m.find('.msg-lift').textContent.includes('貓.webp'))
  await m.trigger(m.find('.att-frame'), 'click')
  assertNoEl(m.document.body, '.pv-close')
})

test('#7455 檔案卡也叫得出選單；點一下照片照舊放大', async t => {
  const m = pane(t, [{ k: 'them', t: Date.now(), text: '', photos: [pic(1)] }, { k: 'them', t: Date.now(), text: '', photos: [doc(2)] }])
  await rightClick(m, m.find('.filecard'))
  assert.deepEqual(keys(m), ['reply'])
  await m.trigger(m.find('.att-frame'), 'click')
  assert.ok(m.document.querySelector('.pv-close'))
})

test('#7455 有字也有照片：從照片叫出來的選單照舊有複製', async t => {
  const m = pane(t, [{ k: 'them', t: Date.now(), text: '看這隻', photos: [pic(1)] }])
  await rightClick(m, m.find('.att-frame'))
  assert.deepEqual(keys(m), ['reply', 'copy', 'select', 'share'])
})

test('#7455 手機寬度外層對話區也掛著同名樣式：長按照片、檔案卡、文字泡泡，選單都對著那一塊的位置', async t => {
  const m = pane(t, [{ k: 'them', t: Date.now(), text: '', photos: [pic(1)] }, { k: 'them', t: Date.now(), text: '', photos: [doc(2)] }, { k: 'them', t: Date.now(), text: '看這隻' }])
  const at = narrow(t, m)
  for (const [el, top, size, words] of [[m.find('.att-frame'), 232, [123, 123], '貓.webp'], [m.find('.filecard'), 400, [240, 56], '報告.pdf'], [m.find('.msgs .m-body'), 500, [90, 34], '看這隻']]) {
    at(el, 61, top, ...size)
    await longPress(m, el)
    const lift = m.find('.msg-lift')
    assert.ok(lift.textContent.includes(words))
    assert.deepEqual([lift.style.left, lift.style.top, lift.style.width], ['61px', `${top}px`, `${size[0]}px`], words)
    await m.trigger(m.find('.msg-menu-layer'), 'click')
    assertNoEl(m, '.msg-menu')
  }
})

test('#7455 手機寬度長按訊息旁邊的空白：不叫出選單', async t => {
  const m = pane(t, [{ k: 'them', t: Date.now(), text: '看這隻' }, { k: 'them', t: Date.now(), text: '', photos: [pic(1)] }])
  narrow(t, m)
  for (const row of m.findAll('.msgs .msg')) {
    await longPress(m, row)
    assertNoEl(m, '.msg-menu')
    await rightClick(m, row)
    assertNoEl(m, '.msg-menu')
  }
})
