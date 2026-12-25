import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const NodeEvent = globalThis.Event
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const VueLib = probe.Vue
globalThis.Vue = VueLib
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { DROP_TEXT, createFileDrop, createPaneDrop, dragHasFiles } = await import('../../ui/lib/chat/file-drop.mjs')
const { useFileDrop } = await import('../../ui/pages/list/use-file-drop.mjs')
const { AsnDropHint } = await import('../../ui/parts/drop-hint.mjs')
probe.unmount()

const PID = 'p_' + 'a'.repeat(20)
const LOCAL = { id: 'M1/' + PID, node: 'M1', device: '這台電腦', agent: 'demo', nick: 'demo', engine: 'claude', status: 'idle', partnerId: PID }
const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const text = (name, body = 'x') => new File([body], name, { type: 'text/plain' })
const FILES = { types: ['Files'] }
const TAB = { types: ['text/plain'] }

const fire = (target, type, dt, extra = {}) => {
  const e = new NodeEvent(type, { cancelable: true })
  e.dataTransfer = dt
  Object.assign(e, extra)
  target.dispatchEvent(e)
  return e
}

test('#6041 只有拖的是檔案才算：型別清單裡有 Files；分頁、設備排序用的文字型別不算', () => {
  assert.equal(dragHasFiles({ types: ['Files'] }), true)
  assert.equal(dragHasFiles({ types: ['text/plain', 'Files'] }), true)
  assert.equal(dragHasFiles({ length: 1, 0: 'Files', types: { length: 1, 0: 'Files' } }), true, '類陣列的型別清單也認得')
  assert.equal(dragHasFiles({ types: ['text/plain', 'application/x-asn-tab'] }), false)
  assert.equal(dragHasFiles({ types: [] }), false)
  assert.equal(dragHasFiles(null), false)
})

test('#6041 拖著檔案進來：出現提示、擋掉瀏覽器預設；拖的是別種東西：不出現也不擋', () => {
  const target = new EventTarget()
  const ctl = createFileDrop({ target, resolve: () => ({ ok: true, text: 'T' }), onDrop: () => assert.fail('不該送') })
  const other = fire(target, 'dragenter', TAB)
  assert.equal(ctl.state.over, false)
  assert.equal(other.defaultPrevented, false, '畫面內的拖曳不能被攔掉')
  assert.equal(fire(target, 'dragover', TAB).defaultPrevented, false)
  assert.equal(fire(target, 'drop', TAB).defaultPrevented, false)
  const e = fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.over, true)
  assert.equal(ctl.state.text, 'T')
  assert.equal(e.defaultPrevented, true)
  ctl.stop()
})

test('#6041 放開提示跟著拖放進出：離開視窗就收，視窗內子元素的進出不閃', () => {
  const target = new EventTarget()
  const ctl = createFileDrop({ target, resolve: () => ({ ok: true, text: 'T' }), onDrop: () => {} })
  fire(target, 'dragenter', FILES)
  fire(target, 'dragenter', FILES)
  fire(target, 'dragleave', FILES, { relatedTarget: {} })
  assert.equal(ctl.state.over, true, '只是進了子元素，提示還在')
  fire(target, 'dragleave', FILES, { relatedTarget: null })
  assert.equal(ctl.state.over, false, '離開視窗就收起來')
  fire(target, 'dragenter', FILES)
  fire(target, 'dragleave', FILES, { relatedTarget: {} })
  assert.equal(ctl.state.over, false, '進出次數對上也收起來')
  ctl.stop()
})

test('#6041 不能傳時：提示講原因，游標效果不給 none（給了瀏覽器就不送 drop，放開後講不出為什麼沒傳）', () => {
  const target = new EventTarget()
  let ok = true
  const ctl = createFileDrop({ target, resolve: () => (ok ? { ok, text: '行' } : { ok, text: '不行' }), onDrop: () => {} })
  const dt = { ...FILES, dropEffect: '' }
  fire(target, 'dragenter', dt)
  fire(target, 'dragover', dt)
  assert.equal(dt.dropEffect, 'copy')
  ok = false
  fire(target, 'dragover', dt)
  assert.equal(dt.dropEffect, 'copy')
  assert.equal(ctl.state.ok, false)
  assert.equal(ctl.state.text, '不行')
  ctl.stop()
})

test('#6041 放開：把同一批檔案交出去、提示收起；停掉之後不再反應', () => {
  const target = new EventTarget()
  const got = []
  const ctl = createFileDrop({ target, resolve: () => ({ ok: true, text: 'T' }), onDrop: files => got.push(files) })
  const a = text('a.txt'), b = text('b.txt')
  fire(target, 'dragenter', FILES)
  const e = fire(target, 'drop', { ...FILES, files: [a, b] })
  assert.equal(e.defaultPrevented, true)
  assert.equal(ctl.state.over, false)
  assert.equal(got.length, 1)
  assert.deepEqual(got[0], [a, b])
  ctl.stop()
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.over, false)
})

let cp = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }
const mountPane = (t, extra = {}) => {
  const calls = []
  const rh = rigHub()
  const termViewApi = { state: async () => ({ state: 'ok' }), available: async () => true, notices: async () => [], input: async () => ({}) }
  const m = mountComponent(Shell, V => V.reactive({ friend: LOCAL, log: [], selfNode: 'M1', noBar: false, termViewApi, eventHub: rh.hub, onAttach: (p, cap, done) => calls.push({ p, cap, done }), ...extra }))
  t.after(() => { for (const c of calls) c.done({ ok: true }); m.unmount() })
  return { m, calls }
}
const paneDrop = (t, { shown = () => LOCAL } = {}) => {
  const target = new EventTarget(), fails = []
  const ctl = createPaneDrop({ target, shown, paneOf: () => cp, fail: x => fails.push(x) })
  t.after(() => ctl.stop())
  return { target, ctl, fails }
}

test('#6041 對話開著、能傳：提示寫明送給誰，放開後走現有的送檔，輸入框的字當說明', async t => {
  const { m, calls } = mountPane(t)
  await settle(m)
  const { target, ctl, fails } = paneDrop(t)
  const box = m.find('.compose-row textarea')
  box.value = '看一下這份'
  await m.trigger(box, 'input')
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.ok, true)
  assert.equal(ctl.state.text, '放開，把檔案傳給「demo」')
  fire(target, 'drop', { ...FILES, files: [text('note.txt', 'hello')] })
  await waitFor(() => calls.length === 1, { what: '拖進來的檔案送進 attach' })
  assert.equal(calls[0].p.name, 'note.txt')
  assert.equal(calls[0].p.kind, 'file')
  assert.equal(calls[0].cap, '看一下這份', '輸入框裡的字當說明，跟選檔鈕一樣')
  assert.deepEqual(fails, [])
  calls[0].done({ ok: true })
})

test('#6041 前一批還在傳：提示講白話、放開不插隊；傳完又能拖', async t => {
  const { m, calls } = mountPane(t)
  await settle(m)
  const { target, ctl, fails } = paneDrop(t)
  fire(target, 'drop', { ...FILES, files: [text('one.txt')] })
  await waitFor(() => calls.length === 1)
  assert.equal(cp.dropWhy(), DROP_TEXT.busy)
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.ok, false)
  assert.equal(ctl.state.text, DROP_TEXT.busy)
  fire(target, 'drop', { ...FILES, files: [text('two.txt')] })
  await settle(m)
  assert.equal(calls.length, 1, '沒有插隊再送一份')
  assert.deepEqual(fails, [DROP_TEXT.busy], '講白話，不是靜默吞掉')
  calls[0].done({ ok: true })
  await waitFor(() => cp.dropWhy() === '', { what: '傳完之後又能拖' })
})

test('#6041 終端輸入模式：跟隱藏的傳檔鈕一樣不能傳，講白話原因', async t => {
  const { m, calls } = mountPane(t)
  await settle(m)
  cp.toggleTerm(); await settle(m)
  assert.equal(cp.termCompose, true)
  assert.equal(cp.dropWhy(), DROP_TEXT.term)
  const { target, ctl, fails } = paneDrop(t)
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.ok, false)
  assert.equal(ctl.state.text, DROP_TEXT.term)
  fire(target, 'drop', { ...FILES, files: [text('a.txt')] })
  await settle(m)
  assert.equal(calls.length, 0)
  assert.deepEqual(fails, [DROP_TEXT.term])
  cp.dropFiles([text('b.txt')])
  await settle(m)
  assert.equal(calls.length, 0, '聊天窗自己也擋：不靠外面的控制器先攔')
})

test('#6041 「通知」對話沒有輸入列與選檔鈕：提示講白話原因、放開不送，聊天窗自己也擋', async t => {
  const NOTICE = { id: 'notice:me', node: 'notice', agent: '', nick: '通知', status: 'none', isNotice: true, known: true }
  const { m, calls } = mountPane(t, { friend: NOTICE })
  await settle(m)
  assert.equal(cp.dropWhy(), DROP_TEXT.notice)
  const { target, ctl, fails } = paneDrop(t, { shown: () => NOTICE })
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.ok, false)
  assert.equal(ctl.state.text, DROP_TEXT.notice)
  fire(target, 'drop', { ...FILES, files: [text('a.txt')] })
  await settle(m)
  assert.deepEqual(fails, [DROP_TEXT.notice])
  cp.dropFiles([text('b.txt')])
  await settle(m)
  assert.equal(calls.length, 0)
})

test('#6041 沒有開著的對話：提示與放開都講「先打開要傳給誰的對話」，不送', async t => {
  const { m, calls } = mountPane(t)
  await settle(m)
  const { target, ctl, fails } = paneDrop(t, { shown: () => null })
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.ok, false)
  assert.equal(ctl.state.text, DROP_TEXT.noChat)
  fire(target, 'drop', { ...FILES, files: [text('a.txt')] })
  await settle(m)
  assert.equal(calls.length, 0)
  assert.deepEqual(fails, [DROP_TEXT.noChat])
})

test('#6041 超過大小上限的檔案拖進來：跟用選檔鈕選進來顯示同一句白話（同一個檢查，沒另寫一份）', async t => {
  const big = () => new File([new Uint8Array(26 * 1024 * 1024)], 'big.pdf', { type: 'application/pdf' })
  const barOf = m => m.find('.bar-text')?.textContent.trim() ?? ''
  const viaDrop = mountPane(t)
  await settle(viaDrop.m)
  cp.dropFiles([big()])
  await waitFor(() => /MB/.test(barOf(viaDrop.m)), { what: '拖進來超過上限的白話說明' })
  const dropText = barOf(viaDrop.m)
  viaDrop.m.unmount()
  const viaPick = mountPane(t)
  await settle(viaPick.m)
  const input = viaPick.m.findAll('input[type=file]').find(i => i.hasAttribute('multiple') && /pdf/.test(i.getAttribute('accept') ?? ''))
  Object.defineProperty(input, 'files', { value: [big()], configurable: true })
  await viaPick.m.trigger(input, 'change')
  await waitFor(() => /MB/.test(barOf(viaPick.m)), { what: '選檔鈕超過上限的白話說明' })
  assert.equal(dropText, barOf(viaPick.m))
  assert.equal(viaDrop.calls.length + viaPick.calls.length, 0, '都沒送出去')
})

test('#6041 名單頁：只在看著對話時才能傳；停在別的頁、窄版只看名單時都講先打開對話', async t => {
  const { m } = mountPane(t)
  await settle(m)
  const tabs = [LOCAL]
  const view = { value: 'chat' }, paneOnly = { value: '' }, ui = { active: LOCAL.id }
  const target = new EventTarget(), fails = []
  const ctl = useFileDrop({ target, view, ui, paneOnly, tabs: () => tabs, paneOf: () => cp, fail: x => fails.push(x) })
  t.after(() => ctl.stop())
  fire(target, 'dragenter', FILES)
  assert.equal(ctl.state.text, '放開，把檔案傳給「demo」')
  view.value = 'settings'
  fire(target, 'dragover', FILES)
  assert.equal(ctl.state.text, DROP_TEXT.noChat)
  view.value = 'chat'; paneOnly.value = 'list'
  fire(target, 'dragover', FILES)
  assert.equal(ctl.state.text, DROP_TEXT.noChat)
  paneOnly.value = ''; ui.active = ''
  fire(target, 'dragover', FILES)
  assert.equal(ctl.state.ok, false)
})

test('#6041 放開提示元件：拖著時才出現，不能傳時換成禁止樣式', async t => {
  const st = VueLib.reactive({ over: false, ok: true, text: '放開，把檔案傳給「demo」' })
  const m = mountComponent(AsnDropHint, { st })
  t.after(() => m.unmount())
  assertNoEl(m, '.drop-hint', '沒在拖的時候')
  st.over = true
  await m.nextTick()
  assert.equal(m.find('.drop-hint .drop-text').textContent.trim(), '放開，把檔案傳給「demo」')
  assert.equal(m.find('.drop-hint').classList.contains('drop-no'), false)
  st.ok = false; st.text = DROP_TEXT.noChat
  await m.nextTick()
  assert.equal(m.find('.drop-hint').classList.contains('drop-no'), true)
})

test('#6041 提示的樣式不擋操作；兩個頁面都掛了同一個提示元件與控制器', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-chat-media.css', import.meta.url), 'utf8')
  const rule = css.match(/^\.drop-hint\{([^}]*)\}/m)?.[1] ?? ''
  assert.match(rule, /position:fixed/)
  assert.match(rule, /pointer-events:none/, '提示蓋在整個視窗上，不能吃掉滑鼠事件')
  assert.match(rule, /z-index:var\(--z-mask\)/)
  const read = p => fs.readFileSync(new URL('../../ui/pages/' + p, import.meta.url), 'utf8')
  assert.match(read('list/list.html'), /<asn-drop-hint :st="fileDrop"><\/asn-drop-hint>/)
  assert.match(read('chat/chat.html'), /<asn-drop-hint :st="fileDrop"><\/asn-drop-hint>/)
  assert.match(read('list/list.js'), /app\.component\('AsnDropHint', AsnDropHint\)/)
  assert.match(read('chat/chat.js'), /app\.component\('AsnDropHint', AsnDropHint\)/)
  assert.match(read('list/list.js'), /useFileDrop\(\{ target: window,/)
  assert.match(read('chat/chat.js'), /createPaneDrop\(\{ target: window,/)
})

const hintShell = doc => {
  const box = doc.createElement('div')
  box.innerHTML = /<div id="app"[^>]*>([\s\S]*)<\/div>\s*<script src="\.\.\/\.\.\/vendor\//.exec(fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8'))[1]
  const hint = box.querySelector('asn-drop-hint'), shell = box.querySelector('.shell')
  const keep = new Set([shell, hint])
  for (let e = hint; e !== box; e = e.parentNode) keep.add(e)
  const trim = e => { for (const c of [...e.childNodes]) { if (keep.has(c)) trim(c); else c.remove() } }
  trim(box)
  return box.innerHTML
}

for (const skin of ['aero', 'modern', 'line']) {
  test(`#6041 名單頁真的樣板加真的樣式：窄版停在對話、停在名單、寬版，拖著檔案都看得到放開提示（${skin}）`, async t => {
    const { Vue: V, document: doc, window: win } = mountPane(t).m
    const css = doc.createElement('style')
    css.textContent = styleCss() + ['themes/modern/modern.css', 'themes/line/line.css'].map(f => fs.readFileSync(new URL('../../ui/' + f, import.meta.url), 'utf8')).join('\n')
    doc.head.appendChild(css)
    const oldSkin = doc.documentElement.dataset.skin ?? ''
    doc.documentElement.dataset.skin = skin
    t.after(() => { css.remove(); doc.documentElement.dataset.skin = oldSkin })
    const view = V.ref('chat'), paneOnly = V.ref(''), ui = V.reactive({ mode: 'merged', active: LOCAL.id }), target = new EventTarget()
    const ctl = useFileDrop({ target, view, ui, paneOnly, tabs: () => [LOCAL], paneOf: () => cp, fail: () => {} })
    const off = () => {}
    const m = mountComponent({
      components: { AsnDropHint }, template: hintShell(doc),
      setup: () => ({ fileDrop: ctl.state, ui, paneOnly, view, skin, narrow: { on: true, friend: LOCAL }, swipe: { dragging: false, moving: false }, chatPeek: false, chatPeekStyle: null, shellStyle: null, shellEl: null, swipeStart: off, swipeMove: off, swipeEnd: off }),
    })
    t.after(() => { ctl.stop(); m.unmount() })
    for (const [only, cls, say] of [['chat', '.only-chat', '放開，把檔案傳給「demo」'], ['list', '.only-list', DROP_TEXT.noChat], ['', '.merged:not(.narrow-frame)', '放開，把檔案傳給「demo」']]) {
      paneOnly.value = only
      fire(target, 'dragenter', FILES)
      await m.nextTick()
      assert.ok(m.find('.shell' + cls), `外框是 ${cls}`)
      const hint = m.find('.drop-hint')
      assert.equal(hint.textContent.trim(), say)
      const chain = []
      for (let e = hint; e !== m.container; e = e.parentNode) chain.push(win.getComputedStyle(e))
      assert.notEqual(chain.map(s => s.visibility).find(Boolean), 'hidden', `${cls} 提示被藏起來`)
      assert.ok(chain.every(s => s.display !== 'none'), `${cls} 提示外層不顯示`)
      fire(target, 'dragleave', FILES, { relatedTarget: null })
      await m.nextTick()
      assertNoEl(m, '.drop-hint', '拖出視窗後')
    }
  })
}
