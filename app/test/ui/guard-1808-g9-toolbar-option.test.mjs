import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { lookOptions } from '../../ui/lib/settings/settings-cats.mjs'
import { paneClasses } from '../../ui/lib/roster/merge.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rules = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .flatMap(m => m[1].split(',').map(sel => ({ sel: sel.trim(), body: m[2] })))
const specificity = sel => [
  (sel.match(/#[\w-]+/g) ?? []).length,
  (sel.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length,
  (sel.replace(/[#.:][\w-]+(\([^)]*\))?|\[[^\]]+\]/g, ' ').match(/[a-zA-Z][\w-]*/g) ?? []).length,
]
const cmpSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const flexRules = css => rules(css).filter(r => /flex-direction\s*:/.test(r.body) && r.sel.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').split(/[>+~\s]+/).at(-1).includes('.compose-main'))
const reverseRules = css => flexRules(css).filter(r => /flex-direction\s*:\s*column-reverse/.test(r.body))

test('#1790 第 9 組：工具列位置看得到的外觀（Aero、LINE）都顯示，現代藏起來', () => {
  assert.ok(lookOptions('aero').includes('toolbar'), 'Aero 要顯示工具列位置')
  assert.ok(lookOptions('line').includes('toolbar'), 'LINE 要顯示工具列位置')
  assert.ok(!lookOptions('modern').includes('toolbar'), '現代沒有獨立工具列，選項要藏起來而不是選了沒作用')
})

test('#1790 第 9 組：選「輸入框下方」真的給出 tb-bottom，選上方不給', () => {
  assert.ok(paneClasses({ toolbar: 'bottom' }).includes('tb-bottom'))
  assert.ok(!paneClasses({ toolbar: 'top' }).includes('tb-bottom'))
})

test('#1790 第 9 組：Aero 的 tb-bottom 有 column-reverse，且沒有權重更高的規則把它蓋掉', () => {
  const css = read('ui/parts/style-shell.css')
  const rev = reverseRules(css).filter(r => r.sel.includes('.tb-bottom'))
  assert.ok(rev.length >= 1, 'style-shell.css 要有 .tb-bottom 的 column-reverse')
  const best = rev.map(r => specificity(r.sel)).sort(cmpSpec).at(-1)
  const blockers = flexRules(css).filter(r => !r.sel.includes('.tb-bottom') && !/column-reverse/.test(r.body) && cmpSpec(specificity(r.sel), best) > 0)
  assert.deepEqual(blockers.map(r => r.sel), [], '有權重更高的 .compose-main 規則會蓋掉 tb-bottom，選項會變成沒作用')
})

test('#1790 第 9 組：LINE 的 tb-bottom 權重勝過固定工具列在上的規則', () => {
  const css = read('ui/themes/line/line.css')
  const rev = reverseRules(css).filter(r => r.sel.includes('.tb-bottom') && r.sel.includes('.lc-row'))
  assert.ok(rev.length >= 1, 'line.css 要有 .tb-bottom 底下的 column-reverse（#1790 補的那條）')
  const best = rev.map(r => specificity(r.sel)).sort(cmpSpec).at(-1)
  const fixed = flexRules(css).filter(r => r.sel.includes('.lc-row') && !r.sel.includes('.tb-bottom'))
  assert.ok(fixed.length >= 1, 'line.css 要有固定工具列在上的 .lc-row 規則可比對')
  for (const r of fixed) assert.ok(cmpSpec(best, specificity(r.sel)) > 0, `.tb-bottom 版要比「${r.sel}」重，否則選了下方沒作用`)
})
