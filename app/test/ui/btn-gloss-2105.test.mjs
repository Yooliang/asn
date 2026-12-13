import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const kit = read('../../ui/themes/base/kit.css')
const block = head => {
  const at = kit.indexOf(head)
  assert.ok(at >= 0, `kit.css 少了 ${head}`)
  return kit.slice(at + head.length, kit.indexOf('}', at))
}
const vars = text => Object.fromEntries([...text.matchAll(/(--btn-[a-z-]+):([^;]+);/g)].map(m => [m[1], m[2].trim()]))

test('#2105 2c 現代與 LINE 的按鈕外觀變數指回原本的平面值', () => {
  assert.deepEqual(vars(block(':root[data-skin="modern"],:root[data-skin="line"]{')), {
    '--btn-line': 'var(--line)', '--btn-fg': 'var(--fg)', '--btn-bg': 'var(--panel)', '--btn-bg-hover': 'var(--panel)',
    '--btn-primary-line': 'var(--accent)', '--btn-primary-bg': 'var(--accent)', '--btn-primary-bg-hover': 'var(--accent)',
    '--btn-danger-bg': 'var(--panel)', '--btn-danger-bg-hover': 'var(--panel)', '--btn-danger-line-hover': 'var(--accent)',
  })
})

test('#2105 2c Aero 的一般、主要、危險與停住時都是玻璃漸層，按鈕樣式走這些變數', () => {
  const aero = vars(block(':root{'))
  for (const name of ['--btn-bg', '--btn-bg-hover', '--btn-primary-bg', '--btn-primary-bg-hover', '--btn-danger-bg', '--btn-danger-bg-hover']) {
    assert.match(aero[name] ?? '', /^linear-gradient\(/, `${name} 要是漸層`)
    assert.ok(kit.includes(`background:var(${name})`), `沒有規則用 ${name}`)
  }
})

test('#2105 2c 帳號卡不再自己寫一份漸層', () => {
  assert.doesNotMatch(read('../../ui/parts/account-card.css'), /\.asn-btn[^{}]*\{[^}]*linear-gradient/)
})
