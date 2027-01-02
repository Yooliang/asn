import test from 'node:test'
import assert from 'node:assert/strict'
import { handoffHelp } from '../../ui/lib/settings/compact-handoff.mjs'

test('#1917 自動交接的說明：入口打開才寫 Codex 也算，沒打開照舊只講 Claude', () => {
  assert.equal(handoffHelp(), '用量到 80% 時，如果這個 Claude 或 pi 視窗已經壓縮過「數字減 1」次、5 小時與每週總額度又還沒用到上面填的百分比，就趕在下一次壓縮之前自動交給新視窗。例如填 2：壓縮過 1 次之後，用量再到 80% 就交接。額度用超過填的百分比、或讀不到額度，就只寄信提醒。關掉也只寄信提醒，不會自動交接。在背景跑的 Grok、MiniMax、Gemini 也照這個設定，額度看它們自己的。Gemini 讀不到用量的百分比，要壓縮滿填的次數才交接。')
  globalThis.__smokeCodexManage = true
  try { assert.match(handoffHelp(), /如果這個 Claude、Codex 或 pi 視窗已經壓縮過/) } finally { delete globalThis.__smokeCodexManage }
})
