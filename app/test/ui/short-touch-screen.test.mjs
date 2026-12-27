import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/style-shell.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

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

test('#7527 手機橫拿還沒開鍵盤（高 301 到 430、兩欄）：先收工具列和底部那條，一欄與滑鼠不動', () => {
  const at = css.indexOf('@media (max-height:430px){')
  assert.ok(at > -1, '要有高 430 以內這一段')
  const rules = css.slice(at, css.indexOf('\n}\n', at)).split('\n').slice(1).filter(l => l.trim())
  assert.ok(rules.length >= 1)
  const sels = rules.flatMap(l => l.slice(0, l.indexOf('{')).split(/,(?![^(]*\))/))
  for (const sel of sels) assert.ok(/^:root\[data-input="touch"\] (#app\.win )?\.shell\.merged:not\(\.narrow-frame\) > \.chat-area /.test(sel.trim()), sel)
  assert.ok(sels[0].includes('.toolbar') && sels[0].includes('.typing'), '一般兩欄就要同時收工具列和底部那條')
  const allowed = new Set(['win', 'shell', 'merged', 'narrow-frame', 'chat-area', 'compose-main', 'toolbar', 'typing', 'mc-open'])
  for (const rule of rules.filter(l => l.includes('display:none'))) for (const m of rule.matchAll(/\.([a-z][a-z-]*)/g)) assert.ok(allowed.has(m[1]), m[1])
  for (const sel of sels) assert.ok(!sel.includes('.toolbar') || sel.includes('.toolbar:not(.mc-open)'), '清新外觀按 + 浮出的工具列不能藏：' + sel)
})
