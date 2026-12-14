import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHistoryGate } from '../../ui/lib/core/history-gate.mjs'
import { createLeaveAsk, createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { HOME_TAB, initialNav, opsNav } from '../../ui/lib/mobile/mobile.mjs'
import { acctPage, launchPage } from '../../ui/lib/mobile/mobile-fourth.mjs'

function harness() {
  const entries = [initialNav()]
  let idx = 0
  const queue = []
  const history = {
    get state() { return entries[idx] },
    pushState(s) { entries.splice(idx + 1); entries.push(structuredClone(s)); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = structuredClone(s) },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const nav = initialNav(), st = { fourth: null }
  const r = createMobileNav({ history, nav, st })
  const flush = () => { while (queue.length) { const to = Math.max(0, idx + queue.shift()); if (to === idx) continue; idx = to; r.onPop(structuredClone(entries[idx])) } }
  return { r, nav, st, history, flush, asked: () => queue.length, at: () => idx }
}

test('#3041 backOnce 連按兩次只退一筆，退完才能再退', () => {
  const calls = []
  const gate = createHistoryGate({ back: () => calls.push('back'), go: () => {} })
  assert.equal(gate.backOnce(), true)
  assert.equal(gate.backOnce(), false)
  assert.deepEqual(calls, ['back'])
  assert.equal(gate.busy(), true)
  gate.take(); gate.settle()
  assert.equal(gate.backOnce(), true)
  assert.deepEqual(calls, ['back', 'back'])
})

test('#3041 選單連按：動作只做一次，只退選單那一筆', () => {
  const h = harness()
  h.r.go(opsNav())
  let toggles = 0
  const pickPin = () => { if (!h.r.backOnce()) return; toggles++ }
  pickPin(); pickPin()
  assert.equal(toggles, 1)
  assert.equal(h.asked(), 1)
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet, h.at(), h.r.busy()], [HOME_TAB, '', 0, false])
})

test('#3041 closePage 不帶分頁也記導覽中，連按只退一次', () => {
  const h = harness()
  h.r.goTab('list')
  assert.equal(h.r.openPage(acctPage()), true)
  h.r.closePage(); h.r.closePage()
  assert.equal(h.asked(), 1)
  assert.equal(h.r.busy(), true)
  h.flush()
  assert.deepEqual([h.nav.tab, h.st.fourth, h.r.busy()], ['list', null, false])
})

test('#3041 離開確認連答兩次只退一筆，後答不蓋掉先答', () => {
  const h = harness()
  const lst = { ask: null }
  let ran = 0
  const leave = createLeaveAsk({ nav: h.nav, st: lst, go: n => h.r.go(n), back: () => h.r.backOnce(), needs: () => true })
  assert.equal(leave.ask(null, () => { ran++ }), 'asked')
  leave.answer(true); leave.answer(false)
  assert.equal(h.asked(), 1)
  h.flush()
  leave.onSheet(h.nav.sheet)
  assert.equal(ran, 1)
})

test('#3041 多層內頁按 backOnce 返回，畫面回到上一層', () => {
  const h = harness()
  h.r.goTab('list')
  assert.equal(h.r.openPage(launchPage(1)), true)
  h.r.pushLayer(launchPage(2))
  h.r.pushLayer(launchPage(3))
  assert.equal(h.st.fourth.page.step, 3)
  assert.equal(h.r.backOnce(), true)
  h.flush()
  assert.deepEqual([h.st.fourth.page.step, h.r.busy()], [2, false])
  assert.equal(h.r.backOnce(), true)
  h.flush()
  assert.deepEqual([h.st.fourth.page.step, h.r.busy()], [1, false])
})

test('#3041 單上呼叫點都走 backOnce，不再自己 history.back', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const p of ['pages/m/use-ops-requests.mjs', 'pages/m/use-chats.mjs', 'pages/m/use-usage-sheet.mjs']) {
    assert.doesNotMatch(read(p), /history\.back\(\)/, p)
    assert.match(read(p), /fourthNav\.backOnce\(\)/, p)
  }
  assert.match(read('pages/m/use-peers-settings.mjs'), /back: \(\) => fourthNav\.backOnce\(\)/)
  assert.match(read('pages/m/use-ops-requests.mjs'), /if \(!fourthNav\.backOnce\(\)\) return\n      togglePinChat/)
  assert.match(read('pages/m/use-ops-requests.mjs'), /if \(fourthNav\.backOnce\(\)\) void setArchived/)
})
