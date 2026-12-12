import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

const CALLERS = [
  ['lib/setup.rs', 'bell::await_topic('],
  ['bridge/mod/start_run.rs', 'crate::bell::await_topic('],
  ['inbox_mode.rs', 'crate::bell::await_topic('],
  ['cli/recv.rs', 'crate::bell::await_topic('],
]

for (const [file, call] of CALLERS) {
  test(`取門鈴主題的失敗重試：${file} 走共用函式，不另留自己的迴圈`, () => {
    const src = read(`../../src-tauri/src/${file}`)
    assert.ok(src.includes(call), `${file} 要呼叫 ${call}`)
    assert.ok(!/loop\s*\{\s*match\s+\w+\.api\("whoami"/.test(src), `${file} 不准再有自己的 whoami 重試迴圈`)
  })
}

test('取門鈴主題的失敗重試：共用函式在 bell.rs，用同一個退避並封頂', () => {
  const bell = read('../../src-tauri/src/mailroom/bell.rs')
  assert.ok(bell.includes('pub async fn await_topic'))
  assert.ok(bell.includes('tokio::time::sleep(retry.fail())'))
  assert.ok(bell.includes('.min(TOPIC_RETRY_MAX_MS)'))
  assert.ok(bell.includes('retry.succeed()'))
})
