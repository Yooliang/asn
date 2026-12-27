import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/style-shell.css', import.meta.url), 'utf8')

test('#7527 手機橫拿開鍵盤（高 300 以內）：讓出對話，輸入框與送出鈕留著，只影響觸控', () => {
  const at = css.indexOf('@media (max-height:300px){')
  assert.ok(at > -1)
  const rules = css.slice(at, css.indexOf('\n}\n', at)).split('\n').slice(1).filter(l => l.trim())
  assert.ok(rules.length >= 5)
  for (const sel of rules.flatMap(l => l.slice(0, l.indexOf('{')).split(/,(?![^(]*\))/))) assert.ok(/^:root\[data-input="touch"\] (#app\.win )?\.shell\./.test(sel.trim()), sel)
  const hidden = rules.filter(l => l.includes('display:none')).join('\n')
  for (const k of ['.toolbar', '.typing', '.tabbar', '.actionbar', '.ad-wrap']) assert.ok(hidden.includes(k), k)
  assert.ok(!/\.composer(?! textarea\{height)|\.composer-send|\.msgs/.test(rules.join('\n')), '輸入框、送出鈕、訊息都不能藏')
})
