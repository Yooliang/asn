import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { isRustTestFile, rustProductionLines } from '../helpers/rust-source-scan.mjs'

const root = new URL('../../src-tauri/src/', import.meta.url)
const OLD = /工作者|內建通道/
const LOG = /\blog\(|\bonce\(|\bnote\(|elog!|\.line\(/
const LOG_HEAD = /^[a-z-]+: /
const KEPT = {
  'bridge/partner_ops.rs': ['找不到這個工作者'],
  'bridge/engines/acp_admin.rs': ['找不到這個工作者'],
  'bridge/engines/golden.rs': ['工作者-1', '別的工作者'],
}

const files = readdirSync(root, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => f.endsWith('.rs') && !f.split('/').includes('tests') && !isRustTestFile(f.split('/').at(-1)))

export function oldNames(text) {
  const out = []
  rustProductionLines(text).forEach(line => {
    if (/^\s*\/\//.test(line) || LOG.test(line)) return
    for (const [, s] of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) if (OLD.test(s) && !LOG_HEAD.test(s)) out.push(s)
  })
  return out
}

test('#7940 守門：電腦端給人看的句子不再寫「工作者」「內建通道」，記錄檔除外', () => {
  assert.ok(files.length > 500, `只掃到 ${files.length} 支`)
  const hits = {}
  for (const f of files) {
    const found = oldNames(readFileSync(new URL(f, root), 'utf8'))
    if (found.length) hits[f] = found
  }
  assert.deepEqual(hits, KEPT)
})

test('#7940 守門本身：給人看的抓得到，記錄檔、註釋、測試不算', () => {
  assert.deepEqual(oldNames('fn a() -> &str { "這個工作者正在關閉" }'), ['這個工作者正在關閉'])
  assert.deepEqual(oldNames('// "工作者"\nfn b() { self.log("工作者已被關閉"); }\n'), [])
  assert.deepEqual(oldNames('fn c() {\n    ctx.log(format!(\n        "acp: 工作者 {} 啟動",\n        1\n    ));\n}'), [])
  assert.deepEqual(oldNames('#[cfg(test)]\nmod tests {\n    const T: &str = "工作者";\n}\n'), [])
})
