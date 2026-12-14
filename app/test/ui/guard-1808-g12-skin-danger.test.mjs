import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skinCss } from '../skin-css.mjs'
const bodies = (css, skin, sel) => [...css.matchAll(new RegExp(`:root\\[data-skin="${skin}"\\] ${sel.replaceAll('.', '\\.')}(?=[,{])[^}]*?\\{([^}]*)\\}`, 'g'))].map(m => m[1])
for (const skin of ['modern', 'line']) {
  test(`#1808 第 12 組：${skin} 外觀危險動作保持紅色，一般按鈕換色不能蓋掉`, () => {
    const css = skinCss(skin).replace(/\/\*[\s\S]*?\*\//g, '')
    for (const sel of ['.aero-btn.danger', '.gs-btn.danger']) {
      const rules = bodies(css, skin, sel)
      assert.ok(rules.length > 0, `${skin} 缺 ${sel} 規則`)
      for (const body of rules) {
        assert.match(body, /color:#b3261e/, `${skin} ${sel} 每條文字都要是危險紅：${body}`)
        assert.match(body, /border-color:#c4463d/, `${skin} ${sel} 每條邊框都要是危險紅：${body}`)
      }
    }
    for (const sel of ['.aero-btn.danger:hover', '.gs-btn.danger:hover']) {
      const rules = bodies(css, skin, sel)
      assert.ok(rules.length > 0, `${skin} 缺 ${sel} 規則`)
      for (const body of rules) assert.match(body, /border-color:#8c1d16/, `${skin} ${sel} 每條邊框都要是深危險紅：${body}`)
    }
    const mobile = bodies(css, skin, '.m-btn.m-danger')
    assert.ok(mobile.length > 0, `${skin} 缺手機危險鈕 .m-btn.m-danger`)
    for (const body of mobile) {
      assert.match(body, /color:#b3261e/, `${skin} .m-btn.m-danger 每條文字都要是危險紅：${body}`)
      assert.match(body, /border-color:#d79a95/, `${skin} .m-btn.m-danger 每條邊框都要是危險紅邊：${body}`)
    }
    const del = bodies(css, skin, '.m-btn.m-dv-danger')
    assert.ok(del.length > 0, `${skin} 缺手機刪除鈕 .m-btn.m-dv-danger`)
    for (const body of del) assert.match(body, /background:#b3261e/, `${skin} .m-btn.m-dv-danger 每條底色都要是危險紅：${body}`)
    const icon = bodies(css, skin, '.mi-ic.danger')
    assert.ok(icon.length > 0, `${skin} 缺 .mi-ic.danger 規則`)
    for (const body of icon) assert.match(body, /color:#b3261e/, `${skin} .mi-ic.danger 每條文字都要是危險紅：${body}`)
  })
  test(`#1808 第 12 組：${skin} 外觀手機浮層與提示不留 Aero 藍色漸層`, () => {
    const css = skinCss(skin).replace(/\/\*[\s\S]*?\*\//g, '')
    for (const sel of ['.m-banner', '.toast', '.sp']) {
      const rules = bodies(css, skin, sel)
      assert.ok(rules.length > 0, `${skin} 缺 ${sel} 規則`)
      for (const body of rules) {
        assert.doesNotMatch(body, /gradient/, `${skin} ${sel} 每條都不要有漸層底：${body}`)
        assert.match(body, /background:var\(--panel/, `${skin} ${sel} 每條底色都要取外觀變數：${body}`)
      }
    }
  })
}
