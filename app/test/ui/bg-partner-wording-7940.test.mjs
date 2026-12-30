import { test } from 'node:test'
import assert from 'node:assert/strict'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { REASON } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { consoleBlock } from '../../ui/lib/chat/actionbar.mjs'

test('#7940 夥伴管理確認框與按不下去原因一律寫「背景夥伴」，不出現「工作者／內建通道」', () => {
  const texts = []
  for (const op of ['model', 'rename', 'close', 'restart']) {
    const t = opDialogText(op, '小美', '工作機', 'acp')
    texts.push(t.lead, ...t.points)
  }
  const adopt = opDialogText('handover', '小美', '工作機', 'adopt')
  texts.push(adopt.lead, ...adopt.points, REASON.restartOnlyAcp)
  for (const s of texts) assert.doesNotMatch(s, /工作者|內建通道/, s)
  assert.match(opDialogText('close', '小美', '', 'acp').lead, /在背景執行、沒有視窗/)
  assert.equal(consoleBlock({ node: 'H', agent: 'Grok', engine: 'grok' }, 'H'), '在背景執行，沒有視窗')
})

test('#7940 離線原因新舊兩種寫法都縮得成同一句短說明', () => {
  assert.equal(briefWhy('這位背景夥伴已離線，現在不能「重開」'), '這位背景夥伴已離線，現在不能「重開」')
  assert.equal(briefWhy('這個內建通道的工作者已離線，現在不能「重開」'), '背景夥伴已離線')
  assert.equal(briefWhy(REASON.restartOnlyAcp), '只用在背景夥伴')
})
