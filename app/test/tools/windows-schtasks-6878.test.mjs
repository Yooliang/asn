import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8').replace(/\r\n/g, '\n')

test('#6878 windows-check 真的跑工作排程那三支，不是挑到零支也綠', () => {
  const job = read('.github/workflows/asn-linux-build.yml').split(/^  windows-check:$/m)[1]?.split(/^  [a-z][a-z0-9-]*:$/m)[0]
  assert.ok(job, '找不到 windows-check 工作')
  const runs = job.split('\n').filter(l => l.includes('bridge::handoff::real_schtasks_tests::'))
  assert.equal(runs.length, 1, 'windows-check 要有一行跑真的工作排程測試')
  assert.match(runs[0], /^\s+run: "cargo test --locked --lib bridge::handoff::real_schtasks_tests:: -- --ignored --test-threads=1 --nocapture"$/, '要帶 --ignored，不然一支都不會跑')
  assert.match(read('app/src-tauri/src/bridge/handoff.rs'), /^#\[cfg\(all\(test, windows\)\)\]\nmod real_schtasks_tests;$/m, 'handoff.rs 沒有掛上這個測試檔')
  const names = [...read('app/src-tauri/src/bridge/handoff/real_schtasks_tests.rs').matchAll(/^#\[test\]\n#\[ignore\]\nfn ([^\s(]+)\(/gm)].map(m => m[1])
  assert.deepEqual(names, ['真的排程_查得到_停用成功_刪掉後判定不存在', '真的排程_中文名稱_停用成功_刪掉後判定不存在', '臨時排程_中途失敗也會清掉'])
})
