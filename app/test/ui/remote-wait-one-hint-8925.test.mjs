import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { INPUT_TEXT } from '../../ui/lib/term/term-remote-input.mjs'
import { remoteBarState } from '../../ui/lib/term/term-remote.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#8925 看別台終端等那台接上時，「正在連到那台電腦」只在底下狀態列出現一條', () => {
  const input = read('ui/lib/term/term-remote-input.mjs')
  const template = input.slice(input.indexOf('template: `'))
  assert.ok(!template.includes('term-wait-cover') && !template.includes('term-wait-note'), '終端上方不再疊一條等待提示')
  assert.equal(INPUT_TEXT.waitReply, undefined, '上方那句字已拿掉，不留成第二個說法')
  assert.ok(!styleCss().includes('term-wait-note'), '上方那條的樣式也拿掉')
  const said = input.split('正在連到那台電腦').length - 1
  assert.equal(said, 1, '整個元件只寫一句連線提示')
  for (const phase of ['starting', 'waiting']) {
    assert.deepEqual(remoteBarState({ phase, soon: false, note: '', warn: '', main: { waiting: INPUT_TEXT.waiting } }), { text: '正在連到那台電腦……', level: 'ask' }, `${phase} 時狀態列給這一句`)
  }
})
