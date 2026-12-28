import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PAGER_SETTLE_MS } from '../../ui/lib/mobile/mobile.mjs'

const rd = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('CSS：清單頁滑頁平常沒有 will-change，只有按下（armed）、拖動（dragging）與轉場中（moving）才有', () => {
  const css = rd('parts/style-shell.css')
  const rest = css.replace(/\.shell\.narrow-frame \.nsw-pager\.armed,\.shell\.narrow-frame \.nsw-pager\.dragging,\.shell\.narrow-frame \.nsw-pager\.moving\{will-change:transform\}/, '')
  assert.notEqual(rest, css, '找到開 will-change 的那一條')
  assert.doesNotMatch(rest, /\.nsw-pager[^{}]*\{[^}]*will-change/, '別的 .nsw-pager 規則沒有')
})

test('逾時保險比轉場（0.28 秒）長，但不會久到停很久還開著', () => {
  const ms = Number(rd('parts/style-shell.css').match(/\.nsw-pager\{[^}]*transition:transform \.(\d+)s/)?.[1]) * 10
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
    g.document = { querySelectorAll: () => (pager ? [pager] : []) }
    g.getComputedStyle = el => ({ willChange: el.wc() })
    g.requestAnimationFrame = raf ? f => setTimeout(f, 0) : () => {}
    try { return await (0, eval)(pagerSettleSource()) } finally { Object.assign(g, saved) }
  }
  assert.deepEqual(await run(null), { ok: true, why: '' })
  let n = 0
  const settling = { classList: { contains: () => false }, getAnimations: () => (n++ < 3 ? [{}] : []), wc: () => (n < 5 ? 'transform' : 'auto') }
  assert.deepEqual(await run(settling), { ok: true, why: '' })
  assert.ok(n >= 5, '有等到停下來')
  const stuck = await run({ classList: { contains: () => false }, getAnimations: () => [], wc: () => 'transform' })
  assert.equal(stuck.ok, false)
  assert.match(stuck.why, /截圖前滑頁一直沒停下來：transform/)
})

test('#4306 清單頁窄版的 .nsw-pager 也要等停下來才截圖（減少動態時沒有轉場，靠 0.5 秒逾時保險才拿掉 moving）', async () => {
  const { pagerSettleSource, PAGER_SELECTOR } = await import('../smoke/smoke-lib.mjs')
  assert.deepEqual(PAGER_SELECTOR.split(',').map(s => s.trim()).sort(), ['.nsw-pager'])
  const css = rd('parts/style-shell.css')
  assert.match(css, /\.shell\.narrow-frame \.nsw-pager\.dragging,\.shell\.narrow-frame \.nsw-pager\.moving\{will-change:transform\}/, '清單頁的滑頁一樣用 will-change 標示轉場中')
  const g = globalThis
  const saved = { document: g.document, getComputedStyle: g.getComputedStyle, requestAnimationFrame: g.requestAnimationFrame }
  let n = 0
  const nsw = { className: 'content nsw-pager moving', classList: { contains: c => nsw.className.split(' ').includes(c) }, getAnimations: () => [], wc: () => (n++ < 4 ? 'transform' : 'auto') }
  g.document = { querySelector: () => null, querySelectorAll: sel => (sel.split(',').map(s => s.trim()).includes('.nsw-pager') ? [nsw] : []) }
  g.getComputedStyle = el => ({ willChange: el.wc() })
  g.requestAnimationFrame = f => setTimeout(f, 0)
  try {
    assert.deepEqual(await (0, eval)(pagerSettleSource()), { ok: true, why: '' })
    assert.ok(n >= 5, '有等到清單頁的滑頁拿掉 will-change')
    nsw.wc = () => 'transform'
    const stuck = await (0, eval)(pagerSettleSource())
    assert.equal(stuck.ok, false)
    assert.match(stuck.why, /截圖前滑頁一直沒停下來：transform、動畫 0 個（content nsw-pager moving）/)
    nsw.className = 'content nsw-pager dragging'
    const t0 = Date.now()
    assert.deepEqual(await (0, eval)(pagerSettleSource()), { ok: true, why: '' }, '手指按住拖到一半（list-390-swipe-*）是情境要拍的畫面，不等')
    assert.ok(Date.now() - t0 < 1000, '拖動中不該等到逾時')
  } finally { Object.assign(g, saved) }
})

test('#4306 通知頁探針換到「夥伴」後，等到通知頁收起（最長超過滑頁逾時保險），不是固定只睡 0.4 秒', async () => {
  const { dnoticeProbeSource } = await import('../smoke/probes/dnotice.mjs')
  const src = dnoticeProbeSource({ dnotice: 'narrow' })
  const from = src.indexOf(`document.querySelector('.m-tabs button[data-tab="list"]').click()`)
  const to = src.indexOf('換到「夥伴」後通知頁應收起')
  assert.ok(from > 0 && to > from, '找得到換到「夥伴」與收起檢查')
  const seg = src.slice(from, to)
  const m = seg.match(/for \(let i = 0; i < (\d+) && \(page\(\) \|\| !listShown\(list\)\); i\+\+\) await sleep\((\d+)\);/)
  assert.ok(m, `要輪詢到通知頁收起：${seg}`)
  assert.ok(Number(m[1]) * Number(m[2]) > PAGER_SETTLE_MS * 2, `最長等 ${Number(m[1]) * Number(m[2])} 毫秒，要超過滑頁逾時保險 ${PAGER_SETTLE_MS} 毫秒的兩倍`)
})

test('#7951 設定窄版檢查：每一次按完，都等滑頁停下來才量有沒有跑出視窗', async () => {
  const { SET_NARROW_JS, SET_NARROW_REOPEN_JS } = await import('../smoke/smoke-set-narrow.mjs')
  const src = SET_NARROW_JS.replace(SET_NARROW_REOPEN_JS, '')
  const waits = src.match(/await sleep\(\d+\);( await pagerStill\(\);)?/g)
  assert.ok(waits.length >= 6)
  assert.deepEqual(waits.filter(w => !w.includes('pagerStill')), [])
  assert.match(src, /await pagerStill\(\);\s+const c1 = cut\(/)
})
