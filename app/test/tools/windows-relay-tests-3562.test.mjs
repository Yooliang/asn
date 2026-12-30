import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8').replace(/\r\n/g, '\n')

const EXPECTED = [
  'relay::tests::連線階段失敗',
  'relay::tests::送到後台才失敗',
  'relay::tests::寄信_',
  'relay::tests::呼叫端自己帶了',
  'relay::tests::其他動作_',
  'relay::tests::假後端的埠',
  'relay::tests::暫時性錯誤',
  'relay::tests::連線失敗的說明',
  'relay::tests::t1778_',
  'relay::tests::關閉時後台連不上',
  'relay::entry_tests::',
  'relay::offline_3201_tests::',
  'relay::closed_port_3031_tests::',
  'relay::server_error_log_1939_tests::',
]

const MODULE_FILES = {
  tests: 'app/src-tauri/src/relay/tests.rs',
  entry_tests: 'app/src-tauri/src/relay/entry_tests.rs',
  offline_3201_tests: 'app/src-tauri/src/relay/offline_3201_tests.rs',
  closed_port_3031_tests: 'app/src-tauri/src/relay/closed_port_3031_tests.rs',
  server_error_log_1939_tests: 'app/src-tauri/src/relay/server_error_log_1939_tests.rs',
}

function windowsFilters() {
  const src = read('.github/workflows/asn-linux-build.yml')
  const job = src.split(/^  windows-check:$/m)[1]?.split(/^  [a-z][a-z0-9-]*:$/m)[0]
  assert.ok(job, '找不到 windows-check 工作')
  const line = job.split('\n').find(l => l.includes('cargo test --locked --lib -j 2 --'))
  assert.ok(line, 'windows-check 沒有挑測試的那一行')
  return line.split(' -j 2 -- ')[1].trim().replace(/"$/, '').split(/\s+/)
}

function testNames(moduleName) {
  const src = read(MODULE_FILES[moduleName])
  return [...src.matchAll(/^#\[(?:tokio::)?test\]\n(?:async )?fn ([^\s(]+)\(/gm)].map(m => m[1])
}

test('#3562 windows-check 有跑收發室連線與重試測試，名單逐項都在', () => {
  const filters = windowsFilters()
  for (const f of EXPECTED) assert.ok(filters.includes(f), `windows-check 名單少了 ${f}`)
  assert.ok(!filters.includes('relay::'), '不准整套 relay:: 搬進 windows-check，要用測試名挑')
})

test('#3562 名單上每一項都真的挑得到測試，挑不到會紅而不是跑零支也綠', () => {
  const matched = new Set()
  for (const f of EXPECTED) {
    const [, moduleName, ...rest] = f.split('::')
    const needle = rest.join('::')
    const hits = testNames(moduleName).filter(n => n.includes(needle))
    assert.ok(hits.length >= 1, `${f} 挑不到任何測試，篩選字可能打錯或測試已改名`)
    for (const h of hits) matched.add(`${moduleName}::${h}`)
  }
  assert.equal(matched.size, 47, `連線與重試共應挑到 47 支，實際挑到 ${matched.size} 支`)
})
