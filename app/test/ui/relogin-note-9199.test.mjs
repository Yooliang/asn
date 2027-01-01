import test from 'node:test'
import assert from 'node:assert/strict'
import { loginNote } from '../../ui/lib/call/head-tone.mjs'

test('#9199 重新登入的說明：Gemini 要再寄一次信才恢復，其他的會自己恢復', () => {
  const gem = loginNote({ nick: '小明', device: '工作機', engine: 'gemini' })
  assert.match(gem, /^小明 需要重新登入。請到「工作機」，打開終端機執行 agy/)
  assert.match(gem, /再寄一次信，就會恢復/)
  assert.doesNotMatch(gem, /自己恢復|暫時不會處理/)
  for (const engine of ['codex', 'grok']) {
    const note = loginNote({ nick: '小華', engine })
    assert.match(note, /^小華 需要重新登入，寄來的信暫時不會處理。請到它所在的那台電腦/)
    assert.match(note, /登入後約一分鐘內會自己恢復/)
  }
  assert.match(loginNote(null), /^這位夥伴 需要重新登入/)
})
