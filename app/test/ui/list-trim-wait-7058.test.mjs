import test from 'node:test'
import assert from 'node:assert/strict'
import { Window } from 'happy-dom'
import { listTrimProbeSource } from '../smoke/probes/listTrim.mjs'

const runProbe = async listDelayMs => {
  const window = new Window({ width: 420, height: 720 })
  const { document } = window
  window.Element.prototype.getClientRects = () => [{}]
  document.body.innerHTML = `
    <div class="top-tabs"><button class="ttab"><span>夥伴</span></button><button class="ttab"><span>對話</span></button></div>
    <div class="content"><div class="search-box"><input aria-label="搜尋聯絡人"></div></div>`
  const clicks = []
  const input = json => {
    clicks.push(JSON.parse(json))
    if (listDelayMs === null) return
    setTimeout(() => {
      const list = document.createElement('div')
      list.className = 'chat-list'
      document.body.append(list)
    }, listDelayMs)
  }
  const source = listTrimProbeSource({ listTrim: 'line' })
  const run = new Function('document', 'window', 'getComputedStyle', 'globalThis', 'Event', `return ${source}`)
  const result = await run(document, window, window.getComputedStyle.bind(window), { __smokeInput: input }, window.Event)
  await window.happyDOM.close()
  return { result, clicks }
}

test('_7058_名單精簡探測_按對話後清單晚一點才出來也等得到', async () => {
  const { result, clicks } = await runProbe(900)
  assert.equal(clicks.length, 1)
  assert.deepEqual(result, { ok: false, why: '找不到「＋」' }, '等到清單之後，要繼續往下檢查「＋」')
})

test('_7058_名單精簡探測_清單一直沒出來照樣報錯', async () => {
  const { result } = await runProbe(null)
  assert.deepEqual(result, { ok: false, why: '對話分頁沒有顯示' })
})
