// 手機滑頁停下來後不留 will-change（#1565）：一直開著時，Chrome 會沿用轉場途中某一格的小數 x 位移畫內頁、滑完也不重畫，
// 字和直線偏半像素變糊（冒煙 m-launch-360／412 的截圖因此有兩、三種）。只在手指拖動和程式控制的轉場期間加，結束（transitionend 或逾時保險）就拿掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PAGER_SETTLE_MS } from '../../ui/lib/mobile/mobile.mjs'

const rd = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('CSS：.m-pager 平常沒有 will-change，只有拖動（dragging）與轉場中（moving）才有', () => {
  const css = rd('themes/base/mobile.css')
  const base = css.match(/\.m-pager\{display:flex[^}]*\}/)?.[0]
  assert.ok(base, '找到 .m-pager 的主規則')
  assert.doesNotMatch(base, /will-change/)
  assert.doesNotMatch(css.replace(/\.m-pager\.dragging,\.m-pager\.moving\{will-change:transform\}/, ''), /\.m-pager[^{]*\{[^}]*will-change/, '別的 .m-pager 規則也沒有')
})

test('逾時保險比轉場（0.28 秒）長，但不會久到停很久還開著', () => {
  const ms = Number(rd('themes/base/mobile.css').match(/\.m-pager\{[^}]*transition:transform \.(\d+)s/)?.[1]) * 10
  assert.equal(ms, 280)
  assert.ok(PAGER_SETTLE_MS > ms && PAGER_SETTLE_MS <= 1000, String(PAGER_SETTLE_MS))
})

test('接線：pager 掛 moving 與 transitionend；位移一變（不是手指拖動）就標 moving、排逾時；只認 pager 自己的 transform 轉場', () => {
  const html = rd('pages/list/list.html'), js = rd('pages/list/use-devices-voice.mjs')
  assert.match(html, /class="content nsw-pager" :class="\{ dragging: swipe\.dragging \|\| swipe\.snap, moving: swipe\.moving, armed: swipe\.mode !== '' \}"[^>]*@transitionend="pagerMoved"/)
  assert.match(js, /const pagerMoved = e => \{ if \(e\.target === e\.currentTarget && e\.propertyName === 'transform' && !swipe\.dragging\) swipeSettled\(\) \}/)
})

test('冒煙截圖前等滑頁停下來：沒有 pager 直接過；動畫跑完、will-change 拿掉才截；一直沒停算失敗', async () => {
  const { pagerSettleSource, PAGER_SETTLE_WAIT_MS } = await import('../smoke/smoke-lib.mjs')
  assert.ok(PAGER_SETTLE_WAIT_MS > PAGER_SETTLE_MS, '等的時間要比逾時保險長')
  const run = async (pager, raf = true) => {
    const g = globalThis
    const saved = { document: g.document, getComputedStyle: g.getComputedStyle, requestAnimationFrame: g.requestAnimationFrame }
    g.document = { querySelector: () => pager }
    g.getComputedStyle = el => ({ willChange: el.wc() })
    g.requestAnimationFrame = raf ? f => setTimeout(f, 0) : () => {}
    try { return await (0, eval)(pagerSettleSource()) } finally { Object.assign(g, saved) }
  }
  assert.deepEqual(await run(null), { ok: true, why: '' })
  let n = 0
  const settling = { getAnimations: () => (n++ < 3 ? [{}] : []), wc: () => (n < 5 ? 'transform' : 'auto') }
  assert.deepEqual(await run(settling), { ok: true, why: '' })
  assert.ok(n >= 5, '有等到停下來')
  const stuck = await run({ getAnimations: () => [], wc: () => 'transform' })
  assert.equal(stuck.ok, false)
  assert.match(stuck.why, /截圖前滑頁一直沒停下來：transform/)
})
