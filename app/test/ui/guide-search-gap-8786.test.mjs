import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const rule = (css, selector) => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(css)
  assert.ok(m, `找不到 ${selector} 規則`)
  return m[1]
}
const decl = (body, prop) => new RegExp(`(?:^|;)${prop}:([^;}]*)`).exec(body)?.[1].trim()

test('#8786 使用指引搜尋框黏住時抵掉捲動容器上方留白，條目不從縫裡露出', () => {
  const shell = read('ui/parts/style-shell.css')
  const base = read('ui/themes/base/style.css')
  const mobile = read('ui/themes/base/mobile.css')
  const kit = read('ui/themes/base/kit.css')
  const px = token => {
    const m = new RegExp(`${token.replace('-', '\\-')}:\\s*(\\d+)px`).exec(kit)
    assert.ok(m, `找不到 ${token}`)
    return Number(m[1])
  }
  const topPadding = (css, selector) => {
    const padding = decl(rule(css, selector), 'padding')
    assert.ok(padding, `${selector} 應有 padding`)
    const first = padding.split(/\s+/)[0]
    const token = /var\((--sp-\d+)\)/.exec(first)?.[1]
    return token ? px(token) : Number.parseInt(first, 10)
  }
  assert.equal(decl(rule(shell, '.guide-search'), 'position'), 'sticky')
  assert.equal(topPadding(shell, '.guide-list'), topPadding(base, '.list'))
  assert.equal(decl(rule(shell, '.guide-list .guide-search'), 'top'), `-${topPadding(shell, '.guide-list')}px`, '寬版搜尋框要往上抵掉 .guide-list 的上方留白')
  assert.equal(decl(rule(shell, '.m-guide .guide-search'), 'top'), `-${topPadding(mobile, '.m-sheet-body')}px`, '窄版搜尋框要往上抵掉 .m-sheet-body 的上方留白')
})
