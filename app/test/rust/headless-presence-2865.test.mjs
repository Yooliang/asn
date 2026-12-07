// 無視窗版送在線與版本（#2865）的接線守門：headless.rs 的 run 與 run_inbox 都要啟動在線回報迴圈，停止時都要 abort。
// 迴圈本身不會結束，單元測試測不到「有沒有人去啟動它」：舊程式（兩條路都沒接）跑起來不報錯，只是後台永遠看不到這台無視窗版。
// 迴圈的行為（成功呼叫回呼、被叫醒立刻再報、後台未部署就停）與更新、安裝請求一律回報「不能」，由 relay/presence_loop.rs 的單元測試守；
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('無視窗版 run 與 run_inbox 都啟動在線回報，停止時都 abort', () => {
  const src = code(read('headless.rs').split('#[cfg(test)]')[0])
  for (const head of ['fn run(', 'fn run_inbox(']) {
    const body = fnBody(src, head)
    assert.match(body, /let presence = crate::relay::spawn_headless\(relay\.clone\(\)\)/, `${head} 啟動在線回報`)
    assert.match(body, /presence\.abort\(\)/, `${head} 停止時 abort`)
  }
})
