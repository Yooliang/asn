import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DEFAULT_SIZE, normalizeSize } from '../../ui/lib/roster/merge.mjs'
import { DEFAULT_PANEL_SIZE, normalizePanelSize } from '../../ui/lib/settings/panels.mjs'
import { winSizeAt } from '../../ui/lib/core/win-size.mjs'
import { assertNoEl } from '../helpers/render.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'

const src = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('重開後的大小：介面放大時存的是視窗真的大小，重開幾次都不會越來越小', () => {
  for (const pct of [100, 110, 125, 150]) {
    let kept = { w: 1000, h: 750 }
    for (let i = 0; i < 5; i++) {
      const view = { w: Math.round(kept.w * 100 / pct), h: Math.round(kept.h * 100 / pct) }
      kept = normalizeSize(winSizeAt(view, pct), 'merged', kept)
    }
    assert.ok(Math.abs(kept.w - 1000) <= 1 && Math.abs(kept.h - 750) <= 1, `${pct}%：${JSON.stringify(kept)}`)
  }
})

test('量到的大小不能用（縮到最小時是 0）就留著上次的，不換回預設', () => {
  const last = { w: 960, h: 700 }
  assert.deepEqual(normalizeSize({ w: 0, h: 0 }, 'split', last), last)
  assert.deepEqual(normalizeSize(null, 'split'), DEFAULT_SIZE.split)
  assert.notEqual(normalizeSize(null, 'split'), DEFAULT_SIZE.split)
})

test('指引、設定視窗量到的大小不能用也留著上次的；從來沒記過才用預設', () => {
  const last = { w: 640, h: 720 }
  for (const bad of [{ w: 0, h: 0 }, { w: 'a', h: 600 }, { w: 640, h: 0 }, null]) {
    for (const pct of [100, 150]) assert.deepEqual(normalizePanelSize(bad && winSizeAt(bad, pct), last), last, `${pct}% ${JSON.stringify(bad)}`)
  }
  assert.notEqual(normalizePanelSize(null, last), last)
  assert.deepEqual(normalizePanelSize({ w: 0, h: 0 }), DEFAULT_PANEL_SIZE)
})

test('啟動時兩種視窗模式都套上次的大小；兩處記大小都先換算介面大小', () => {
  const open = src('pages/list/chat-open.mjs')
  assert.match(open, /^await windowApi\.mainLayout\(ui\.mode === 'merged', sizes\[ui\.mode\]\.w, sizes\[ui\.mode\]\.h, true\)$/m)
  assert.match(open, /const keepSize = mode => \{ sizes\[mode\] = normalizeSize\(winSizeAt\(winSize\(\), uiScale\.value\), mode, sizes\[mode\]\) \}/)
  assert.equal(open.match(/keepSize\(/g).length, 2)
  assert.match(src('../src-tauri/src/shell/wins.rs'), /let \(mw, mh\) = main_min\(merged, scale\.0\.load\(Ordering::Relaxed\)\)/)
  assert.match(src('pages/list/list.js'), /c\.op === 'panel-size'.*normalizePanelSize\(winSizeAt\(c, uiScale\.value\), sizes\[c\.kind\]\)/)
})

const onCompose = m => m.document.activeElement?.getAttribute('aria-label') === '輸入訊息'
const withPane = async (extra, run) => {
  const m = await mountPane(backend(), [], { log: [{ k: 'them', text: '你好', t: 1, id: 'm1' }], extra })
  try { await run(m) } finally { m.unmount() }
}

test('對話視窗先開好、夥伴資料晚一步才到：輸入框一出現游標就在裡面，之後不再搶', () => withPane(() => ({ friend: null }), async m => {
  assertNoEl(m, 'textarea[aria-label="輸入訊息"]', '夥伴還沒到')
  const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: `p_${'a'.repeat(20)}` }
  P.friend = friend
  await settle(m)
  assert.equal(onCompose(m), true)
  m.document.activeElement.blur()
  P.friend = null
  await settle(m)
  P.friend = friend
  await settle(m)
  assert.equal(onCompose(m), false)
}))

test('一開始就有夥伴資料的分頁照舊；沒在看的分頁不搶游標', async () => {
  await withPane(undefined, async m => assert.equal(onCompose(m), true))
  await withPane(() => ({ active: false }), async m => assert.equal(onCompose(m), false))
})
