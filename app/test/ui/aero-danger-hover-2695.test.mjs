import { test } from 'node:test'
import assert from 'node:assert/strict'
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
