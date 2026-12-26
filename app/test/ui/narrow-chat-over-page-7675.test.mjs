import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'

const DETAIL = { kind: 'acct', node: 'M1' }
const tick = () => new Promise(r => setImmediate(r))

function iphone() {
  const entries = [{ state: null, tapped: true }]
  let at = 0, tapping = false
  const queue = [], env = { column: 'list', width: 390, step: false, top: 'partners' }
  const st = narrowFourthState()
  let back, fourth
  const history = {
    get state() { return entries[at].state },
    pushState(state) { entries.splice(at + 1); entries.push({ state, tapped: tapping }); at++ },
    replaceState(state) { entries[at] = { ...entries[at], state } },
    go(n) { queue.push(() => { if (!entries[at + n]) return; at += n; back.onPop(entries[at].state); fourth.onPop(entries[at].state) }) },
    back() { history.go(-1) },
  }
  const isNarrow = () => env.width < 600
  const column = () => (isNarrow() ? env.column : '')
  back = createNarrowBack({
    history, isNarrow, column, hasChat: () => true, phone: () => true,
    showList: () => { env.column = 'list'; void Promise.resolve().then(() => back.whenSettled()).then(() => fourth.comeBack()) },
    showChat: () => { env.column = 'chat' },
    releaseFourth: () => fourth.release(), under: () => fourth.under(),
  })
  fourth = createNarrowFourth({ history, st, isNarrow, column, showList: () => { env.column = 'list' }, phone: () => true })
  fourth.useStepBack(() => { if (!env.step) return false; env.step = false; fourth.holdStep(false); return true })
  const others = { busy: () => back.busy() || fourth.busy(), whenSettled: () => Promise.all([back.whenSettled(), fourth.whenSettled()]) }
  back.useTabs({ top: () => env.top, goHome: () => { env.top = 'partners' }, others })
  const settle = async () => { for (let i = 0; i < 8; i++) { while (queue.length) queue.shift()(); await tick() } }
  const tap = async run => { tapping = true; try { run() } finally { tapping = false } await settle() }
  const press = async () => { let n = -1; while (at + n > 0 && !entries[at + n + 1].tapped) n--; history.go(n); await settle() }
  const enter = () => { if (!st.viewing) return back.enter(); fourth.leave({ run: back.enter, returning: true }) }
  const look = () => [env.column, st.viewing ? st.fourth.page.node || st.fourth.page.kind : '', at]
  const detail = async () => { await tap(() => fourth.open({ kind: 'acct', node: '' })); await tap(() => fourth.pushLayer(DETAIL)) }
  return { env, st, history, back, fourth, settle, tap, press, enter, look, detail, go: async n => { history.go(n); await settle() } }
}

test('#7675 設備詳情點夥伴開對話：返回到詳情，再返回到設備頁，再返回才回名單（iPhone 的返回會跳過不是點出來的記錄）', async () => {
  const t = iphone()
  await t.detail()
  for (let i = 0; i < 2; i++) {
    await t.tap(t.enter)
    assert.deepEqual(t.look(), ['chat', '', 3])
    await t.press()
    assert.deepEqual(t.look(), ['list', 'M1', 2])
  }
  await t.press()
  assert.deepEqual(t.look(), ['list', 'acct', 1])
  await t.press()
  assert.deepEqual([...t.look(), t.st.fourth], ['list', '', 0, null])
})

test('#7675 對話裡按畫面上的返回跟系統返回一樣；往前一頁再返回，層數不亂', async () => {
  const t = iphone()
  await t.detail()
  await t.tap(t.enter)
  await t.tap(t.back.back)
  assert.deepEqual(t.look(), ['list', 'M1', 2])
  await t.go(1)
  assert.deepEqual(t.look(), ['chat', '', 3])
  await t.press()
  assert.deepEqual([...t.look(), t.fourth.held()], ['list', 'M1', 2, 2])
})

test('#7675 從對話長按返回跳兩格、三格：停在那一頁', async () => {
  const t = iphone()
  await t.detail()
  await t.tap(t.enter)
  await t.go(-2)
  assert.deepEqual([...t.look(), t.fourth.held()], ['list', 'acct', 1, 1])
  await t.press()
  await t.detail()
  await t.tap(t.enter)
  await t.go(-3)
  assert.deepEqual(t.look(), ['list', '', 0])
})

test('#7675 對話裡改點別的大分頁：一次退到底，不留空的記錄', async () => {
  const t = iphone()
  await t.detail()
  await t.tap(t.enter)
  t.fourth.forget()
  await t.tap(t.back.back)
  assert.deepEqual([...t.look(), t.fourth.under()], ['list', '', 0, 0])
  await t.tap(t.enter)
  await t.tap(t.back.back)
  assert.deepEqual(t.look(), ['list', '', 0])
})

test('#7675 內頁是從夥伴分頁直接開的：對話裡改點通知，停在通知，返回才回夥伴', async () => {
  const t = iphone()
  await t.detail()
  await t.tap(t.enter)
  t.fourth.forget()
  t.env.top = 'notice'
  await t.tap(t.back.back)
  assert.deepEqual([...t.look(), t.env.top], ['list', '', 1, 'notice'])
  await t.press()
  assert.deepEqual([...t.look(), t.env.top], ['list', '', 0, 'partners'])
})

test('#7675 沒經過返回就回到名單：接回內頁，記錄還在就不重放', async () => {
  const t = iphone()
  await t.detail()
  t.fourth.leave({ run: () => { t.env.column = 'chat' }, returning: true })
  t.env.column = 'list'
  assert.equal(t.fourth.comeBack(), true)
  assert.deepEqual([...t.look(), t.fourth.held()], ['list', 'M1', 2, 2])
})

test('#7675 看對話太久或來了新通知，內頁已收掉：返回直接到名單，不用多按', async () => {
  for (const gone of [t => { t.st.fourth = null }, t => t.fourth.noticeArrived(), t => t.fourth.forget()]) {
    const t = iphone()
    await t.detail()
    await t.tap(t.enter)
    gone(t)
    await t.press()
    assert.deepEqual([...t.look(), t.fourth.busy()], ['list', '', 0, false])
  }
})

test('#7675 加設備那一頁開著時進對話：返回還在那一頁；對話中做完了就回到設備頁', async () => {
  for (const finished of [false, true]) {
    const t = iphone()
    await t.tap(() => t.fourth.open({ kind: 'acct', node: '' }))
    await t.tap(() => { t.env.step = true; t.fourth.holdStep(true) })
    await t.tap(t.enter)
    if (finished) { t.env.step = false; t.fourth.holdStep(false) }
    await t.press()
    assert.deepEqual([...t.look(), t.env.step], ['list', 'acct', finished ? 1 : 2, !finished])
    if (!finished) await t.press()
    assert.deepEqual([...t.look(), t.env.step], ['list', 'acct', 1, false])
    await t.press()
    assert.deepEqual(t.look(), ['list', '', 0])
  }
})

test('#7675 手機轉成寬版再轉回來：內頁的記錄收乾淨，對話返回仍接回內頁', async () => {
  const t = iphone()
  await t.detail()
  await t.tap(t.enter)
  t.env.width = 900
  t.back.relayout()
  await t.settle()
  assert.deepEqual([t.look()[2], t.fourth.under()], [0, 0])
  t.env.width = 390
  t.back.relayout()
  await t.settle()
  assert.deepEqual(t.look(), ['chat', '', 1])
  await t.go(-1)
  assert.deepEqual(t.look(), ['list', 'M1', 2])
})

test('#7675 對話底下已經有一筆對話記錄時，從內頁進對話照樣自己佔一筆', async () => {
  const t = iphone()
  await t.tap(t.enter)
  t.env.column = 'list'
  await t.tap(() => t.fourth.open({ kind: 'acct', node: '' }))
  await t.tap(t.enter)
  assert.deepEqual(t.look(), ['chat', '', 3])
  await t.press()
  assert.deepEqual(t.look(), ['list', 'acct', 2])
})
