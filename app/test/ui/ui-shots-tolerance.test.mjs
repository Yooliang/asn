import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { MOBILE_MAX_DELTA, MOBILE_MAX_DIFF_PIXELS, MOBILE_TOLERANCE, compareImages, formatReport, parseShotArgs, rowStatus, strictFailed } from '../smoke/shots/ui-shots-lib.mjs'
import { diffStats, exceedsTolerance, formatRepeatReport, summarizeRounds } from '../smoke/shots/ui-shots-repeat.mjs'

const W = 412
const H = 800
const WF = fs.readFileSync(new URL('../../../.github/workflows/asn-ui-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const page = () => {
  const data = new Uint8Array(W * H * 4)
  for (let i = 0; i < W * H; i++) { data[i * 4] = 240; data[i * 4 + 1] = 240; data[i * 4 + 2] = 240; data[i * 4 + 3] = 255 }
  return { width: W, height: H, data }
}
const put = (img, x, y, rgb) => {
  const o = (y * img.width + x) * 4
  img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255
}
const fill = (img, x0, y0, w, h, rgb) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(img, x, y, rgb) }
const textAt = (img, x0, y0) => { for (let k = 0; k < 20; k++) fill(img, x0 + k * 6, y0, 3, 12, [30, 30, 30]) }
const dots = (img, n, rgb) => { for (let i = 0; i < n; i++) put(img, 273 + (i % 5), 84 + Math.floor(i / 5), rgb) }
const rowOf = (a, b) => ({ name: 'm-x', page: 'm.html', width: W, skin: 'line', structDiff: 0, pixel: compareImages(a, b, { makeImage: false }) })
const verdict = (a, b) => rowStatus(rowOf(a, b), { tolerance: MOBILE_TOLERANCE })

test('常數：具名、數值與設計一致、凍結', () => {
  assert.equal(MOBILE_MAX_DIFF_PIXELS, 24)
  assert.equal(MOBILE_MAX_DELTA, 16)
  assert.deepEqual({ ...MOBILE_TOLERANCE }, { maxDiffPixels: 24, maxDelta: 16 })
  assert.ok(Object.isFrozen(MOBILE_TOLERANCE))
})

test('必須放行：實測的反鋸齒雜訊（9 像素色差 6、2 像素色差 4 與 5）', () => {
  const a = page(), b = page()
  dots(a, 9, [240, 240, 240]); dots(b, 9, [234, 240, 240])
  assert.equal(verdict(a, b), 'ok')
  const c = page(), d = page()
  put(c, 10, 10, [240, 240, 240]); put(d, 10, 10, [236, 240, 240])
  put(c, 11, 10, [240, 240, 240]); put(d, 11, 10, [240, 235, 240])
  assert.equal(verdict(c, d), 'ok')
})

test('邊界：24 個像素色差 6 放行，25 個不放行；色差 16 放行，17 不放行', () => {
  const a = page(), b = page()
  dots(b, 24, [234, 240, 240])
  assert.equal(verdict(a, b), 'ok')
  const c = page()
  dots(c, 25, [234, 240, 240])
  assert.equal(verdict(a, c), 'diff')
  const d = page(), e = page()
  dots(d, 1, [224, 240, 240]); dots(e, 1, [240, 240, 240])
  assert.equal(verdict(e, d), 'ok')
  const f = page()
  dots(f, 1, [223, 240, 240])
  assert.equal(verdict(e, f), 'diff')
})

test('必須抓到：文字平移 1 像素', () => {
  const a = page(), b = page()
  textAt(a, 20, 300); textAt(b, 21, 300)
  assert.equal(verdict(a, b), 'diff')
})

test('必須抓到：換一個圖示顏色', () => {
  const a = page(), b = page()
  fill(a, 30, 100, 16, 16, [200, 60, 60]); fill(b, 30, 100, 16, 16, [60, 160, 60])
  assert.equal(verdict(a, b), 'diff')
})

test('必須抓到：10×10 色塊色差 30、單一像素色差 30', () => {
  const a = page(), b = page()
  fill(a, 50, 50, 10, 10, [240, 240, 240]); fill(b, 50, 50, 10, 10, [210, 240, 240])
  assert.equal(verdict(a, b), 'diff')
  const c = page(), d = page()
  put(d, 5, 5, [210, 240, 240])
  assert.equal(verdict(c, d), 'diff')
})

test('必須抓到：大面積小色差（背景色整片差 6）與尺寸不同', () => {
  const a = page(), b = page()
  fill(b, 0, 0, W, 100, [234, 240, 240])
  assert.equal(verdict(a, b), 'diff')
  const small = { width: W, height: H - 1, data: new Uint8Array(W * (H - 1) * 4) }
  assert.equal(verdict(a, small), 'diff')
})

test('結構差異照樣不放行，沒有容差旗標時沿用舊規則', () => {
  const a = page(), b = page()
  const r = { ...rowOf(a, b), structDiff: 1 }
  assert.equal(rowStatus(r, { tolerance: MOBILE_TOLERANCE }), 'diff')
  const c = page()
  dots(c, 9, [234, 240, 240])
  const old = rowOf(a, c)
  assert.equal(rowStatus(old, { pixelTolerance: 0 }), 'diff')
  assert.equal(rowStatus(old, { pixelTolerance: 0, tolerance: MOBILE_TOLERANCE }), 'ok')
})

test('strictFailed 與報告：容差內放行並註明，超過就失敗', () => {
  const a = page(), b = page(), c = page()
  dots(b, 9, [234, 240, 240])
  dots(c, 25, [234, 240, 240])
  const opts = { tolerance: MOBILE_TOLERANCE }
  assert.equal(strictFailed({ rows: [rowOf(a, b)], cjk: { ok: true }, opts }), false)
  assert.equal(strictFailed({ rows: [rowOf(a, c)], cjk: { ok: true }, opts }), true)
  assert.equal(strictFailed({ rows: [rowOf(a, b)], cjk: { ok: true }, opts: { pixelTolerance: 0 } }), true)
  const md = formatReport({ rows: [rowOf(a, b)], meta: {}, opts })
  assert.match(md, /不同像素 ≤ 24 個、且單點色差 ≤ 16/)
  assert.match(md, /通過（容差內有 9 個差異像素，最大色差 6）/)
})

test('旗標：--mobile-tolerance 才啟用，預設不啟用', () => {
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b']).tolerance, null)
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b', '--mobile-tolerance']).tolerance, MOBILE_TOLERANCE)
})

test('workflow：手機組用常數旗標，不再寫死容許值數字', () => {
  const cmd = WF.split('\n').find(l => /ui-shots\.mjs/.test(l) && /--max-width 500 /.test(l))
  assert.ok(cmd)
  assert.match(cmd, /--strict --mobile-tolerance$/)
  assert.equal(/--pixel-tolerance|--color-tolerance/.test(cmd), false)
})

test('連跑：以同一組常數判定超過容差輪數與容差內輪數', () => {
  const mk = (n, d) => ({ count: n, sizeMismatch: '', maxDelta: d, minX: 1, maxX: 2, minY: 1, maxY: 2 })
  const ok = mk(0, 0)
  assert.equal(exceedsTolerance(mk(9, 6), MOBILE_TOLERANCE), false)
  assert.equal(exceedsTolerance(mk(25, 6), MOBILE_TOLERANCE), true)
  assert.equal(exceedsTolerance(mk(2, 40), MOBILE_TOLERANCE), true)
  assert.equal(exceedsTolerance({ count: -1, sizeMismatch: '1x1 對 2x2', maxDelta: 255 }, MOBILE_TOLERANCE), true)
  const entries = [{ label: 'a', stats: ok }, { label: 'b', stats: mk(9, 6) }, { label: 'c', stats: mk(30, 6) }, { label: 'd', stats: mk(3, 50) }]
  const sm = summarizeRounds(entries, MOBILE_TOLERANCE)
  assert.deepEqual([sm.diffRounds, sm.overRounds, sm.withinRounds], [3, 2, 1])
  const md = formatRepeatReport({ name: 'm-x', probe: 'none', repeat: 4, sections: [{ title: '基準 vs 新版', entries }], tolerance: MOBILE_TOLERANCE })
  const lines = md.split('\n')
  assert.ok(lines.includes('量測結果｜情境 m-x｜本次輪數 4｜差異輪數 3'))
  assert.ok(lines.includes('容差判定｜情境 m-x｜容差 差異像素 ≤ 24 且單點色差 ≤ 16｜超過容差輪數 2｜容差內有差異輪數 1'))
  const zero = summarizeRounds(entries)
  assert.deepEqual([zero.diffRounds, zero.overRounds, zero.withinRounds], [3, 3, 0])
})

test('diffStats 的結果能直接餵給容差判定（與整張比對同一套語意）', () => {
  const a = page(), b = page()
  dots(b, 9, [234, 240, 240])
  const s = diffStats(a, b)
  assert.deepEqual([s.count, s.maxDelta], [9, 6])
  assert.equal(exceedsTolerance(s, MOBILE_TOLERANCE), false)
})
