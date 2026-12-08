// #3009 第 1、2 項：跳轉（設備詳情點夥伴、群組點成員）時多推的那一筆記錄，用不到了要退掉，返回鍵不能有一下沒反應。
// 導覽走真的 createMobileNav；假的瀏覽記錄照瀏覽器的行為：back／go 是非同步的、在最底層再退沒有事發生。
// 整條路（含真的瀏覽記錄、點橫幅與名單）在冒煙 m-dvbuddy 與 gjump-*-stale。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { HOME_TAB, initialNav, tabNav } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB, acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { jsSource } from '../helpers/js-module.mjs'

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
  const nav = { ...initialNav() }, st = { fourth: null }
  const box = { alive: true }
  const r = createMobileNav({ history, nav, st, jumpAlive: () => box.alive })
  const flush = () => { while (queue.length) { const to = Math.max(0, idx + queue.shift()); if (to === idx) continue; idx = to; r.onPop(structuredClone(entries[idx])) } }
  const press = () => { history.back(); flush() }   // 系統返回鍵
  // 跳轉做完的樣子：停在對話分頁，上面多推一筆帶記號的
  const jumped = () => history.pushState({ ...tabNav(HOME_TAB), jumpBack: true }, '')
  return { r, nav, st, history, box, flush, press, jumped, at: () => idx }
}

test('#3009 跳轉後去別的分頁、改開別的對話：回到對話分頁時多推的那一筆退掉', () => {
  const h = harness()
  h.jumped()
  h.r.goTab('list')
  h.box.alive = false   // 從名單點了人：這次跳轉不算數了
  h.r.openChat()
  h.flush()
  assert.deepEqual([h.nav.tab, h.at()], [HOME_TAB, 0], '停在最底層：再按一次返回就離開 App')
})

test('#3009 停在對話分頁直接換人（橫幅）：同樣退掉', () => {
  const h = harness()
  h.jumped()
  h.box.alive = false
  h.r.openChat()
  h.flush()
  assert.deepEqual([h.nav.tab, h.at()], [HOME_TAB, 0])
})

test('#3009 跳轉後開了別的內頁讓它作廢，再按「對話」分頁或系統返回回來：不留空按', () => {
  for (const leave of [h => h.r.goTab(HOME_TAB), h => h.press()]) {
    const h = harness()
    h.jumped()
    h.r.goTab('list')
    h.box.alive = false
    leave(h)
    h.flush()
    assert.deepEqual([h.nav.tab, h.at()], [HOME_TAB, 0])
  }
})

test('#3009 跳轉還算數就留著：切走再回對話分頁，返回照舊是回原處的那一步', () => {
  const h = harness()
  h.jumped()
  h.r.goTab('list')
  h.r.openChat()
  h.flush()
  assert.deepEqual([h.nav.tab, h.at(), h.history.state.jumpBack], [HOME_TAB, 1, true])
})

test('#3009 回內頁再點另一位：舊的那一筆先退掉，等導覽結束時已經在最底層', async () => {
  const h = harness()
  h.jumped()
  h.r.openPage(acctPage())
  assert.equal(h.nav.tab, PAGE_TAB)
  h.box.alive = false
  h.r.openChat()
  let where = null
  const settled = h.r.whenSettled().then(() => { where = [h.nav.tab, h.at()] })
  h.flush()
  await settled
  assert.deepEqual(where, [HOME_TAB, 0], '呼叫端接著要在這一筆上記標記、再推一筆')
})

test('#3009 接線：導覽問得到跳轉算不算數；群組跳轉推的那一筆也帶記號；通話中按返回補回的那一筆保留記號', () => {
  const js = jsSource('ui/pages/m/m.js')
  assert.match(js, /createMobileNav\(\{ history, nav, st: fourthSt, jumpAlive: \(\) => jumpAlive\(\) \}\)/)
  assert.match(js, /const jumpAlive = \(\) => Boolean\(memberJump\) && lastChat\.value === memberJump\.to/)
  const member = js.slice(js.indexOf('function openMember'), js.indexOf('function pickOffline'))
  assert.match(member, /history\.pushState\(\{ \.\.\.tabNav\(HOME_TAB\), jumpBack: true \}, ''\)/)
  assert.match(js, /void liveCall\?\.end\(\); history\.pushState\(e\.state\?\.jumpFrom && jumpAlive\(\) \? \{ \.\.\.fourthNav\.state\(\), jumpBack: true \} : fourthNav\.state\(\), ''\)/)
})
