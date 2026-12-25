import test from 'node:test'
import assert from 'node:assert/strict'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'

const view = (op, result) => opProgressView({ status: 'ok', result }, { op }).text

test('#7892 還沒講過話的夥伴喚醒後，說清楚是從頭開始', () => {
  assert.equal(view('resume', { pid: 1, session_id: 's', fresh: true }), '已喚醒。之前沒有對話紀錄，從頭開始。')
})

test('#7892 接回原本那段、舊版電腦沒帶這個欄位、別的操作：照舊', () => {
  for (const result of [null, { pid: 1, session_id: 's' }, { fresh: 'yes' }]) assert.equal(view('resume', result), '已喚醒，視窗開好了。')
  assert.equal(view('close', { fresh: true }), '視窗已關閉，對話記錄還在。')
})
