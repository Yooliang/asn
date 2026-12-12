import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const css = f => fs.readFileSync(new URL(`../../ui/themes/${f}`, import.meta.url), 'utf8')
const rule = (text, selector) => text.split('\n').find(l => l.startsWith(selector + '{'))

test('對話串的系統小字：長路徑要能換行（兩套外觀都有 overflow-wrap:anywhere）', () => {
  const base = rule(css('base/style.css'), '.sys')
  const line = rule(css('line/line.css'), ':root[data-skin="line"] .sys')
  assert.ok(base, '找得到電腦預設外觀的 .sys 規則')
  assert.ok(line, '找得到 LINE 外觀的 .sys 規則')
  assert.match(base, /overflow-wrap:anywhere/)
  assert.match(line, /overflow-wrap:anywhere/)
})
