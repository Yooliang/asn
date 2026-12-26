// 無視窗版送在線與版本（#2865）的接線守門：headless.rs 的 run 與 run_inbox 都要啟動在線回報迴圈，停止時都要 abort。
// 迴圈本身不會結束，單元測試測不到「有沒有人去啟動它」：舊程式（兩條路都沒接）跑起來不報錯，只是後台永遠看不到這台無視窗版。
// 迴圈的行為（成功呼叫回呼、被叫醒立刻再報、後台回 404／400 放慢再試）與安裝請求回報「不能」由 relay/presence_loop.rs 的單元測試守，更新請求由 shell/self_update_tests.rs 守；
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('無視窗版 run 與 run_inbox 都啟動在線回報，停止時都 abort', () => {
  const src = code(rustProd(read('headless.rs')))
  for (const head of ['fn run(', 'fn run_inbox(']) {
    const body = fnBody(src, head)
    assert.match(body, /let presence = spawn_presence\(&relay, agent, &work_dir\)/, `${head} 啟動在線回報`)
    assert.match(body, /presence\.abort\(\)/, `${head} 停止時 abort`)
  }
  const helper = fnBody(src, 'fn spawn_presence(')
  assert.match(helper, /crate::relay::spawn_headless\(relay\.clone\(\), move \|\| \{/, '共用函式啟動在線回報')
  assert.match(helper, /update\.on_report\(\)\.await;\s*authorize\.on_report\(\)\.await;/, '回呼先接自己更新，再接手機授權')
  const shared = code(rustProd(read('relay/presence_loop.rs')))
  assert.match(fnBody(shared, 'pub fn spawn_headless<'), /refuse_remote_requests\(/, 'spawn_headless 把 refuse_remote_requests 接進迴圈')
})
