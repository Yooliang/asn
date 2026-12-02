// 設備列的指紋小圖示（#1499）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { skinCss } from './skin-css.mjs'
import { FP_KINDS, FP_MARK_TEXT, deskFpMark, phoneFpMark } from '../ui/lib/fp-mark.mjs'
import { hasIcon, iconShapes } from '../ui/lib/line-icons.mjs'
import { styleCss } from './helpers/ui-css.mjs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const rule = (css, sel) => (css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')) ?? [])[1] ?? ''

test('手機：核對過＝confirmed「已確認指紋」，還沒核對＝unconfirmed「尚未確認指紋」；沒有紀錄不畫', () => {
  assert.deepEqual(phoneFpMark({ confirmed: true }), { kind: 'confirmed', label: '已確認指紋' })
  assert.deepEqual(phoneFpMark({ confirmed: false }), { kind: 'unconfirmed', label: '尚未確認指紋' })
  assert.equal(phoneFpMark(null), null)
})

test('電腦：記住了＝remembered（不是 confirmed）、說明帶 8 碼；還沒記住＝unknown', () => {
  assert.deepEqual(deskFpMark({ fingerprint: 'x' }, '3fa2 c91b'), { kind: 'remembered', label: '已記住指紋 3fa2 c91b' })
  assert.deepEqual(deskFpMark({}, ''), { kind: 'remembered', label: '已記住指紋' })
  assert.deepEqual(deskFpMark(null, ''), { kind: 'unknown', label: FP_MARK_TEXT.deskOff })
  assert.equal(FP_MARK_TEXT.deskOff, '還沒記住指紋')
})

test('有顏色的彼此不同、灰色的一定帶記號：綠色只給確認過；沒確認、沒記住是灰＋「!」，確認過有勾', () => {
  assert.deepEqual(FP_KINDS, ['confirmed', 'unconfirmed', 'remembered', 'unknown'])
  const css = styleCss()
  // .fpm.unconfirmed,.fpm.unknown 合寫一條：兩個選擇器都找得到同一個顏色
  const color = k => {
    for (const [, sel, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (sel.split(',').map(x => x.trim()).includes(`.fpm.${k}`)) { const m = body.match(/(?:^|;)color:([^;]+)/); if (m) return m[1] }
    }
    return undefined
  }
  const GRAY = ['unconfirmed', 'unknown'], COLORED = ['confirmed', 'remembered']
  assert.equal(color('confirmed'), 'var(--online)')
  assert.equal(new Set(COLORED.map(color)).size, COLORED.length, '有顏色的彼此不同')
  assert.ok(GRAY.every(k => color(k) === color('unknown')), '沒確認、沒記住都是同一個灰（擁有者：沒通過就是灰色）')
  for (const k of GRAY) assert.ok(!COLORED.map(color).includes(color(k)), `${k} 是灰色，不跟有顏色的混`)
  assert.doesNotMatch(rule(css, '.fpm.unknown') + rule(css, '.fpm.unconfirmed'), /opacity/, '不做成反灰（看起來像沒作用）')
  // 形狀：記號跟著狀態走（不只靠顏色）
  const src = read('ui/lib/fp-mark.mjs')
  const badge = src.slice(src.indexOf('const BADGE'), src.indexOf('const LONG_MS'))
  assert.match(badge, /confirmed: \[\['path', \{ d: 'M3\.2 6\.2l1\.9 1\.9 3\.7-4' \}\]\]/, '確認過：勾')
  for (const k of ['unconfirmed', 'unknown']) assert.match(badge, new RegExp(`${k}: \\[\\['path', \\{ d: 'M6 2\\.8v3\\.6' \\}\\]`), `${k}：「!」`)
  assert.doesNotMatch(badge, /remembered/, '記住了不加記號')
})

test('指紋圖形放在線條圖示裡（同一份給現代外觀與復古 Aero）；Aero 不隱藏、有底圈；說明不會被切掉', () => {
  assert.ok(hasIcon('fingerprint'))
  assert.ok(iconShapes('fingerprint').every(([tag]) => tag === 'path'))
  const css = styleCss()
  assert.match(rule(css, '.fpm'), /border-radius:50%.*background:/, 'Aero：圓形淺色底')
  assert.doesNotMatch(rule(css, '.fpm'), /display:none/, 'Aero 也要看得到（不像 .lic 只給現代外觀）')
  assert.match(rule(css, '.fpm-tip'), /right:calc\(100% \+ 6px\);top:50%/, '說明放在圖示左邊')
  assert.match(skinCss('modern'), /:root\[data-skin="modern"\] \.fpm\{background:none;border:0/, '現代：線條版、不加底圈')
  const src = read('ui/lib/fp-mark.mjs')
  for (const k of ["role: 'img'", "'aria-label': props.label", 'title: props.label', 'onPointerdown', "class: 'fpm-tip'"]) assert.ok(src.includes(k), `少了 ${k}`)
})

test('接線：電腦版只有手機那幾列畫圖示；兩邊都註冊元件；沒有舊膠囊與狀態行的死碼', () => {
  const sp = read('ui/lib/settings-panel.mjs')
  // 設備列搬進 AsnDeviceRow（#1763 C7a）：殼只替手機（不含本機）算 deskFpMark，元件畫 <fp-mark>
  assert.match(sp, /const deskRowFp = d => \(d\.phone && !d\.self \? deskFpMark\(/)
  assert.match(read('ui/parts/device-list.mjs'), /<fp-mark v-if="fp" :kind="fp\.kind" :label="fp\.label">/)
  assert.match(sp, /components: \{[^}]*FpMark/)
  assert.doesNotMatch(sp, /class="dv-line"|dv-tag fp/, '列上不放狀態那一行與指紋膠囊')
  assert.match(read('ui/m.js'), /app\.component\('fp-mark', FpMark\)/)
  assert.doesNotMatch(read('ui/m.html'), /:on="|tagConfirmed|tagUnconfirmed/)
  assert.doesNotMatch(styleCss() + read('ui/mobile.css'), /\.dv-line\{|\.m-dv-line\{|\.dv-tag\.fp\{/)
})

// #2158 改：#1499 的「沒回報」標籤拿掉（在線又沒回報會讓人誤會）；列上只剩連續讀不到時的「讀不到帳號資料」警告標籤（沿用 warn 樣式）
test('列上不再有「沒回報」標籤與提示；只有連續讀不到時才有警告標籤（#2158）', async () => {
  // 設備列搬進 AsnDeviceRow（#1763 C7a）：兩個版面的標籤都在元件裡；殼（m.html、settings-panel）不再有
  for (const [f, cls] of [['ui/parts/device-list.mjs', 'm-dv-tag warn noreport'], ['ui/parts/device-list.mjs', 'dv-tag warn noreport']]) {
    const src = read(f)
    assert.ok(src.includes(`<span class="${cls}" v-if="d.reportTag">{{ d.reportTag }}</span>`), f)
    assert.doesNotMatch(src, /noReportTag|noReportTip|d\.noReport\b/, f)
  }
  assert.doesNotMatch(read('ui/lib/device-order.mjs'), /沒回報|還沒收到這台的回報/)
  assert.match(styleCss(), /\.dv-tag\.warn\{background:#fff3d6/)
})
