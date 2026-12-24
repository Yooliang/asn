import test from 'node:test'
import assert from 'node:assert/strict'
import { Window } from 'happy-dom'
import { listTrimProbeSource } from '../smoke/probes/listTrim.mjs'

const PAGE = `<div class="top-tabs"><button class="ttab"><span>夥伴</span></button><button class="ttab"><span>對話</span></button></div>
<div class="content"><div class="search"><div class="search-box"><input aria-label="搜尋聯絡人"></div></div></div>`

async function run(listAfterMs) {
  const window = new Window()
  window.document.body.innerHTML = PAGE
  let now = 0, due = Infinity
  window.Element.prototype.getClientRects = () => [{}]
  const sleepNow = (fn, ms = 0) => queueMicrotask(() => {
    now += ms
    if (now >= due) { due = Infinity; window.document.body.insertAdjacentHTML('beforeend', '<div class="chat-list"></div>') }
    fn()
  })
  const clicked = () => { if (listAfterMs !== null && due === Infinity) due = now + listAfterMs }
  const source = listTrimProbeSource({ listTrim: 'line' })
  const probe = new Function('document', 'getComputedStyle', 'Event', 'setTimeout', 'globalThis', `return ${source}`)
  const got = await probe(window.document, window.getComputedStyle.bind(window), window.Event, sleepNow, { __smokeInput: clicked })
  return { ...got, now }
}

test('#7073 對話清單晚 0.9 秒才畫好：探測繼續往下檢查，不報沒有顯示', async () => {
  for (const ms of [0, 900, 4000]) assert.equal((await run(ms)).why, '找不到「＋」', `晚 ${ms} 毫秒`)
})

test('#7073 清單一直沒出來：等 5 秒後照樣報沒有顯示', async () => {
  const got = await run(null)
  assert.deepEqual([got.ok, got.why], [false, '對話分頁沒有顯示'])
  assert.ok(got.now >= 5000 && got.now <= 6000, `等了 ${got.now} 毫秒`)
})
