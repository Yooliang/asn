// 在別台電腦上夥伴的畫面打字（0.2.10）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { INPUT_TEXT, inputXtermOptions, sendError } from '../../ui/lib/term/term-remote-input.mjs'
import { pasteLines } from '../../ui/lib/term/term-line.mjs'
import { normalizeView, TEXT as KNOWN } from '../../ui/lib/device/known-peers.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]))
const uiFiles = () => walk(new URL('../../ui', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).filter(f => /\.(m?js|html)$/.test(f) && !f.includes('vendor'))

test('守門：送字的命令只在打字的 API；看畫面那份照舊沒有', () => {
  const api = read('../../ui/lib/core/tauri.mjs')
  const view = api.split('export const remoteViewApi = {')[1].split('\n}')[0]
  assert.doesNotMatch(view, /input|send/, '看畫面的 API 沒有送字')
  const input = api.split('export const remoteInputApi = {')[1].split('\n}')[0]
  assert.match(input, /scope: 'input'/, '打字要明講範圍')
  assert.match(input, /invoke\('term_view_remote_input'/)
  for (const f of uiFiles()) {
    if (f.endsWith('tauri.mjs') || f.endsWith('web-commands.mjs')) continue
    const uses = fs.readFileSync(f, 'utf8').match(/term_view_remote_input.?/g) ?? []
    assert.deepEqual(uses, f.endsWith('web-host.mjs') ? ['term_view_remote_input:'] : [], f + ' 不能直接送字；網頁主機只准接這個命令')
  }
})

test('守門：遠端打字沒有確認框也沒有每台的「不用問」設定（#1745）', () => {
  assert.ok(!SETTING_OPS.includes('known-input-no-ask'))
  assert.equal(uiFiles().filter(f => fs.readFileSync(f, 'utf8').includes('device_known_input_no_ask')).length, 0, '畫面不再有這個命令')
  const lib = srcModule('lib.rs')
  assert.ok(!lib.includes('set_input_no_ask') && !lib.includes('confirm_input') && !lib.includes('input_consent::ask('))
})

test('打字的畫面：只有這支有按鍵的路；xterm 不關輸入；看畫面那支照舊只能看', () => {
  assert.equal(inputXtermOptions({ cols: 80, rows: 24 }).disableStdin, false)
  assert.ok(!read('../../ui/lib/term/term-remote.mjs').includes('onData'), '看畫面那支沒有打字')
  // 正在打字時底部條不寫字（擁有者 2026-12-06，#2762）：打字那一句的字與固定頭尾都不在了，不是只藏起來
  for (const k of ['typing', 'typingHead', 'typingTail']) assert.equal(INPUT_TEXT[k], undefined, `INPUT_TEXT.${k} 已拿掉`)
  assert.doesNotMatch(read('../../ui/lib/term/term-remote-input.mjs'), /遠端打字・|含回答權限框/, '打字的元件裡沒有那一句')
})

test('多行貼上要先問；一行不用', () => {
  assert.equal(pasteLines('ls'), 1)
  assert.equal(pasteLines('ls\n'), 1, '結尾的換行不算一行')
  assert.equal(pasteLines('a\r\nb\nc'), 3)
  assert.equal(pasteLines(''), 0)
})

test('送不出去要說，不默默丟掉：整段沒送就照實講', () => {
  assert.equal(sendError(new Error('打太快了，這段沒有送出，請再試一次')), '打太快了，這段沒有送出，請再試一次')
  assert.equal(sendError(''), INPUT_TEXT.sendFailed)
  assert.match(INPUT_TEXT.sendFailed, /沒有送出/)
  const rs = read('../../src-tauri/src/view/view_input.rs')
  for (const k of ['TOO_FAST', 'TOO_LONG', 'TOO_MUCH']) assert.match(rs, new RegExp(`pub const ${k}: &str = "[^"]*這段沒有送出`), k + ' 要講清楚這段沒有送出')
})

test('被打字比被看醒目：條上寫「操控」（被看寫「查看」），用現有的紅色樣式 danger；頂端紅條與它專屬的樣式拿掉了', async () => {
  assert.doesNotMatch(styleCss(), /\.viewed-bar/)
  const { viewedBarLine, VIEWED_VERB } = await import('../../ui/lib/term/term-viewed.mjs')
  assert.equal(viewedBarLine([{ id: 'a', who: '筆電', input: true }]).text, '筆電 正在遠端操控')
  assert.equal(viewedBarLine([{ id: 'a', who: '筆電', input: false }]).text, '筆電 正在遠端查看')
  assert.deepEqual(Object.values(VIEWED_VERB), ['正在遠端查看', '正在遠端操控'])
})
