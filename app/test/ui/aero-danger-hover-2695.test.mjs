import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { styleCss } from '../helpers/ui-css.mjs'

const COMPOUND = /^(?:\.[\w-]+|:hover|:not\(:disabled\))+$/

function rules(css) {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sels: sel.split(',').map(s => s.trim()), body }))
}

function borderColor(css, classes, { hover = false, disabled = false } = {}) {
  let best = null
  rules(css).forEach(({ sels, body }, order) => {
    const m = /(?:^|;)\s*border-color\s*:\s*([^;]+)/.exec(body)
    if (!m) return
    for (const sel of sels) {
      if (!COMPOUND.test(sel)) continue
      const parts = sel.match(/\.[\w-]+|:hover|:not\(:disabled\)/g)
      const ok = parts.every(p => p === ':hover' ? hover : p === ':not(:disabled)' ? !disabled : classes.includes(p.slice(1)))
      if (!ok) continue
      const spec = parts.length
      if (!best || spec > best.spec || (spec === best.spec && order >= best.order)) best = { spec, order, value: m[1].trim() }
    }
  })
  return best?.value
}

const DANGER_OPT = ['aero-btn', 'permission-opt', 'danger']

test('#2695 拆出 aero.css 後，危險權限選項滑過時邊框照舊變深紅，不被載入順序翻掉', () => {
  const css = styleCss()
  assert.equal(borderColor(css, DANGER_OPT, { hover: true }), '#8c1d16', '滑過：跟拆檔前一樣是深紅')
  assert.equal(borderColor(css, DANGER_OPT), 'var(--close)', '沒滑過：照舊是關閉紅')
  assert.equal(borderColor(css, ['aero-btn', 'danger'], { hover: true }), '#8c1d16', '一般危險按鈕滑過也是深紅')
})

const css = file => fs.readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8')
const PARTS = ['parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css']
const PAINT = /^(?:color|background(?:-[\w-]+)?|box-shadow|text-shadow|filter|backdrop-filter|-webkit-backdrop-filter|fill|stroke|caret-color|accent-color|outline-color|border(?:-(?:top|right|bottom|left))?-color|text-decoration-color|scrollbar-color|-webkit-text-fill-color|-webkit-tap-highlight-color)$/
const COLOR_IN_SHORTHAND = /^(?:border(?:-(?:top|right|bottom|left))?|outline|column-rule)$/
const HINT_KIND = /(?:^|-)(?:note|hint|err|error|warn|warning|why|tip|notice|banner|toast)s?(?:$|-)|^(?:dlg|m-banner|sys|typing|unread)(?:$|-)/

function plainRules(css) {
  let flat = css.replace(/\/\*[\s\S]*?\*\//g, '')
  flat = flat.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  flat = flat.replace(/@media\s*\(forced-colors:\s*active\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  flat = flat.replace(/@(?:media|container|supports)[^{]*\{/g, '')
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }))
}

test('#2695 第 1 片：三份 parts 樣式只留版面，Aero 的顏色、背景、陰影都在 aero.css', () => {
  for (const file of PARTS) {
    const left = []
    for (const { sel, body } of plainRules(css(file))) {
      const classes = sel.match(/\.[\w-]+/g)?.map(c => c.slice(1)) ?? []
      if (classes.some(c => HINT_KIND.test(c))) continue
      for (const decl of body.split(';')) {
        const i = decl.indexOf(':')
        if (i < 0) continue
        const prop = decl.slice(0, i).trim().toLowerCase()
        const value = decl.slice(i + 1).trim()
        if (PAINT.test(prop) || (COLOR_IN_SHORTHAND.test(prop) && /#|rgb|hsl|var\(--|\b(?:white|black|transparent|currentcolor)\b/i.test(value))) left.push(`${sel}{${prop}:${value}}`)
      }
    }
    assert.deepEqual(left.slice(0, 5), [], `${file} 還有配色宣告（提示類規則照 #2425 留在原處，不算）`)
  }
})

test('#2695 第 1 片：從三份 parts 搬走的配色，aero.css 真的接住了', () => {
  const aero = plainRules(css('themes/base/shared-look.css') + '\n' + css('themes/aero/aero.css'))
  const body = sel => aero.filter(r => r.sel === sel).map(r => r.body).join(';')
  assert.match(body('.photo'), /border-color:#9bb8d6/, 'style-chat-media：照片縮圖的框色')
  assert.match(body('.photo'), /background:#f4f8fc/, 'style-chat-media：照片縮圖的底色')
  assert.match(body('.att-pill.alt'), /background:var\(--accent\);color:#fff/, 'style-chat-media：附件鈕的強調色')
  assert.match(body('.login-pane'), /url\(\.\.\/\.\.\/img\/login-bg-desktop\.webp\)/, 'style-shell：登入頁背景圖，路徑從 themes/aero/ 算起')
  assert.match(body('.win'), /url\(\.\.\/\.\.\/img\/bg-app\.webp\)/, 'style-settings：視窗背景圖')
  assert.match(body('.look-win.is-custom .look-win-bar'), /background:linear-gradient\(#cfe3f8,#a9c8ea\);color:#1d3a5c;border-bottom-color:#8ea9c8/, 'style-settings：自訂視窗小圖的標題列')
  assert.doesNotMatch(css('themes/aero/aero.css'), /url\(\.\.\/img\//, 'aero.css 在 themes/aero/ 底下，不能寫 ../img/')
  assert.doesNotMatch(css('themes/base/shared-look.css'), /url\(\.\.\/img\//, 'shared-look.css 在 themes/base/ 底下，不能寫 ../img/')
})
