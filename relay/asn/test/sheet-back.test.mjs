// 手機底部浮層的返回鍵（#1763 D1，lib/sheet-back.mjs）：假的 history（推／退記錄，退要等 popstate 才生效）、假的 watch、真的 reactive。
import test from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { bindSheetBack } from '../ui/lib/sheet-back.mjs'

/** 一個小小的手機：nav.sheet 跟著「記錄堆疊最上面那一筆」走；back() 先記下，等 popstate() 才真的退 */
function phone() {
  const nav = Vue.reactive({ tab: 'chats', sheet: '' })
  const stack = [{ tab: 'chats', sheet: '' }]
  const log = { back: 0, dismiss: 0, go: [] }
  let pendingBack = 0
  const apply = () => Object.assign(nav, { sheet: stack.at(-1).sheet })
  const history = { back: () => { log.back++; pendingBack++ } }
  const go = n => { log.go.push(n); stack.push(n); apply() }
  const popstate = () => { while (pendingBack > 0) { pendingBack--; stack.pop() } apply() }
  const sheet = Vue.reactive({ open: false })
  const flush = () => Vue.nextTick()
  const bound = bindSheetBack({ watch: Vue.watch, nav, go, history, name: 'relogin', isOpen: () => sheet.open, onBack: () => { log.dismiss++; sheet.open = false } })
  const open = async () => { sheet.open = true; const r = bound.open(); await flush(); return r }
  return { nav, stack, log, sheet, bound, open, popstate, flush }
}

test('開啟：推一筆記錄，nav.sheet 變成浮層名字', async () => {
  const p = phone()
  assert.equal(await p.open(), true)
  assert.equal(p.nav.sheet, 'relogin')
  assert.deepEqual(p.log.go, [{ tab: 'chats', sheet: 'relogin' }])
  assert.equal(p.stack.length, 2)
})

test('按返回鍵（記錄被退掉）：通知呼叫端收尾、不再多退一次', async () => {
  const p = phone(); await p.open()
  p.stack.pop(); Object.assign(p.nav, { sheet: '' })   // 系統返回鍵：瀏覽器自己退了一筆
  await p.flush()
  assert.equal(p.log.dismiss, 1)
  assert.equal(p.sheet.open, false)
  assert.equal(p.log.back, 0, '記錄是別人退的，這邊不能再退')
})

test('程式把浮層關了（例如登入完成）：退回那一筆記錄', async () => {
  const p = phone(); await p.open()
  p.sheet.open = false; await p.flush()
  assert.equal(p.log.back, 1)
  p.popstate(); await p.flush()
  assert.equal(p.nav.sheet, '')
  assert.equal(p.stack.length, 1)
  assert.equal(p.log.dismiss, 1, '記錄退掉後照樣通知收尾（跟原本抽屜一樣）')
})

test('已經有別的 nav.sheet：不推、回 false', async () => {
  const p = phone(); p.nav.sheet = 'ops'
  assert.equal(p.bound.open(), false)
  assert.deepEqual(p.log.go, [])
})

test('連按兩次（關了又被關）不會重複退，免得連底下那一頁一起退掉', async () => {
  const p = phone(); await p.open()
  p.sheet.open = false; await p.flush()
  p.sheet.open = true; await p.flush(); p.sheet.open = false; await p.flush()   // 退記錄的 popstate 還沒回來（nav.sheet 還是浮層）就又開又關一次
  assert.equal(p.log.back, 1)
  p.popstate(); await p.flush()
  assert.equal(p.stack.length, 1)
  // 下一輪照常能開、能退
  assert.equal(await p.open(), true)
  p.sheet.open = false; await p.flush()
  assert.equal(p.log.back, 2)
})

test('別的浮層換上來（nav.sheet 變成別的）：也通知收尾，跟原本抽屜一樣', async () => {
  const p = phone(); await p.open()
  p.nav.sheet = 'ops'; await p.flush()
  assert.equal(p.log.dismiss, 1)
})
