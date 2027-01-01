import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../ui/lib/chat/chat-note.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'

const { reasons } = JSON.parse(fs.readFileSync(new URL('../golden/op-note-3163.json', import.meta.url), 'utf8'))
const PASSES = ['fail_list_busy', 'fail_busy', 'fail_window_changed', 'fail_unseen']
const bar = (op, detail) => { const view = opProgressView({ status: 'failed', op, detail }, { op }); return { text: runBanner({ op, view }).text, noRetry: view.noRetry === true } }

test('電腦回報的原因：等一下會好的才接「再按一次就會重試」，其他只寫原因', () => {
  for (const { code, op, detail } of reasons) {
    const wait = PASSES.includes(code)
    assert.equal(bar(op, detail).noRetry, !wait, code)
    assert.equal(bar(op, detail).text.endsWith('，再按一次就會重試'), wait, code)
    assert.equal(CHAT_NOTE_TEXT[code].endsWith('，再按一次就會重試'), wait, code)
  }
})

test('不在清單裡、但已經寫了該怎麼做的：也只寫原因；看不出原因的照舊可以重試', () => {
  for (const [op, detail] of [
    ['model', '「gemini-3-pro」不在這位背景夥伴可選的模型裡。可選：gemini-4-argon-medium、gemini-3.8-flash-high'],
    ['remove', '這位是另外設定的，不能從這裡移除，請到那台電腦的設定裡移除'],
  ]) assert.deepEqual(bar(op, detail), { text: `沒有成功：${detail}`, noRetry: true })
  for (const detail of ['臨時狀況', '', null]) assert.equal(bar('restart', detail).noRetry, false, String(detail))
})
