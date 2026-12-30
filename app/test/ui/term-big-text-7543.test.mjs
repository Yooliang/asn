import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { openAtTextScale, textScale } from '../../ui/lib/term/term-text-scale.mjs'
import { openTerm } from '../../ui/lib/term/term-remote.mjs'

const PER_CHAR = 0.6
class FakeCanvas {
  getContext() {
    const ctx = { font: '10px x' }
    ctx.measureText = s => { const px = parseFloat(ctx.font); return { width: s.length * px * PER_CHAR, fontBoundingBoxAscent: px, fontBoundingBoxDescent: px * 0.2 } }
    return ctx
  }
}
const fakeDoc = systemText => {
  const body = { kids: [], append(e) { this.kids.push(e) } }
  return {
    body,
    createElement: () => ({
      style: {},
      get offsetWidth() { return this.textContent.length * parseFloat(this.style.fontSize) * PER_CHAR * systemText },
      remove() { body.kids.splice(body.kids.indexOf(this), 1) },
    }),
  }
}
const measuringTerm = () => ({
  open() {
    const ctx = new globalThis.OffscreenCanvas(100, 100).getContext('2d')
    ctx.font = '13px x'
    const m = ctx.measureText('W')
    this.cell = [m.width, m.fontBoundingBoxAscent + m.fontBoundingBoxDescent]
  },
})
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${a} 應該是 ${b}`))

async function withPage(systemText, run) {
  const keep = { document: globalThis.document, OffscreenCanvas: globalThis.OffscreenCanvas }
  Object.assign(globalThis, { document: fakeDoc(systemText), OffscreenCanvas: FakeCanvas })
  try { return await run() } finally {
    for (const k in keep) if (keep[k] === undefined) delete globalThis[k]; else globalThis[k] = keep[k]
  }
}

test('#7543 量得出系統把字放大幾倍，量完不留東西在頁面上', () => {
  for (const k of [1, 1.3, 1.5, 2, 0.85]) {
    const doc = fakeDoc(k)
    assert.equal(Math.round(textScale({ doc, Canvas: FakeCanvas }) * 100) / 100, k)
    assert.equal(doc.body.kids.length, 0)
  }
  assert.equal(textScale({ doc: fakeDoc(1.01), Canvas: FakeCanvas }), 1, '量測的小誤差不當成放大')
  assert.equal(textScale({ doc: fakeDoc(0), Canvas: FakeCanvas }), 1, '頁面沒有版面、量到 0：照原本的大小')
  assert.equal(textScale({ doc: fakeDoc(1.5), Canvas: null }), 1, '沒有離屏畫布時終端本來就照畫面上的字量')
})

test('#7543 看別台終端：字放大幾倍，格子就跟著放大幾倍', async () => {
  for (const k of [1, 1.3, 2]) await withPage(k, async () => {
    const Terminal = function () { return Object.assign(measuringTerm(), { attachCustomWheelEventHandler() {}, attachCustomKeyEventHandler() {}, onSelectionChange() {} }) }
    const term = await openTerm(Terminal, {}, { value: { isConnected: true, addEventListener() {} } }, async () => {}, () => true, () => {})
    near(term.cell, [13 * PER_CHAR * k, 13 * 1.2 * k])
    assert.equal(globalThis.OffscreenCanvas, FakeCanvas, '開完要還原，別的功能照用原本的畫布')
  })
})

test('#7543 終端開不起來時也還原畫布', async () => {
  await withPage(1.5, () => {
    assert.throws(() => openAtTextScale({ open() { throw new Error('壞了') } }, {}), /壞了/)
    assert.equal(globalThis.OffscreenCanvas, FakeCanvas)
  })
})

const ui = new URL('../../ui/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, ui), 'utf8')

test('#7543 每個開 xterm 的地方都走 openAtTextScale，沒有自己呼叫 open 的', () => {
  const files = fs.readdirSync(ui, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.mjs') && !f.startsWith('vendor/'))
  const makers = files.filter(f => /\bnew Terminal\(/.test(read(f)))
  assert.deepEqual(makers.sort(), ['lib/term/term-remote.mjs', 'lib/term/term-view.mjs'])
  for (const f of makers) {
    const name = /const (\w+) = new Terminal\(/.exec(read(f))?.[1]
    assert.ok(name && read(f).includes(`openAtTextScale(${name}, `), f)
    assert.doesNotMatch(read(f), new RegExp(`\\b${name}\\.open\\(`), f)
  }
})

const css = read('parts/style-settings.css').split('\n')
const ruleOf = sel => css.find(l => l.startsWith(`${sel}{`)) ?? ''
const SP = { '--sp-1': 4, '--sp-2': 8, '--sp-3': 12, '--sp-4': 16, '--sp-5': 24 }
const px = (expr, vars) => Function(`return ${expr.replaceAll('calc', '').replace(/var\((--[\w-]+)(?:,\d+)?\)/g, (_, k) => `(${vars[k]})`)}`)()
const HELP_W = 18

function lookRow(chars, fs2, systemText) {
  const vars = { ...SP, '--fs-2': fs2, '--look-chars': chars }
  const cols = /grid-template-columns:max-content minmax\((calc\(.+\)),max-content\) minmax\(0,1fr\)\}/.exec(ruleOf('.asn-look-opt'))?.[1]
  const margin = /margin:0 (calc\(.+\)) 0 (calc\(.+\))\}/.exec(ruleOf('.asn-look-opt .asn-help'))
  assert.ok(cols && margin, '讀不到外觀頁那一列的欄寬與「？」的位置')
  const label = chars * fs2 * systemText, gap = SP['--sp-3']
  const right = px(margin[1], vars), left = px(margin[2], vars)
  const helpAt = label + gap + left
  return { label, helpAt, optionsAt: label + gap + Math.max(px(cols, vars), HELP_W + left + right) + gap }
}

test('#7543 外觀頁：系統字體一般大小時「？」與選項的位置跟原本一樣', () => {
  for (const fs2 of [12, 14]) for (const chars of [3, 4, 5]) {
    const row = lookRow(chars, fs2, 1)
    assert.equal(row.helpAt, chars * fs2 + SP['--sp-1'])
    assert.equal(row.optionsAt, SP['--sp-5'] * 4 - SP['--sp-2'] + SP['--sp-3'])
  }
})

test('#7543 外觀頁：字放大後「？」還在字的右邊，選項也不蓋到「？」', () => {
  for (const k of [1.3, 1.5, 2]) for (const fs2 of [12, 14]) for (const chars of [3, 4, 5]) {
    const row = lookRow(chars, fs2, k)
    assert.ok(row.helpAt > row.label, `${k} 倍、${chars} 個字`)
    assert.ok(row.optionsAt >= row.helpAt + HELP_W, `${k} 倍、${chars} 個字`)
  }
})
