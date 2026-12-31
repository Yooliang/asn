import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const root = new URL('../../src-tauri/src/', import.meta.url)
const OLD = /工作者|內建通道/
const LOG = /\blog\(|\bonce\(|\bnote\(|elog!|\.line\(/
const KEPT = {
  'bridge/engines/acp/archived_hold.rs': ['acp: 工作者 {} 啟動（prot'],
  'bridge/partner_ops.rs': ['找不到這個工作者'],
  'bridge/engines/acp_admin.rs': ['找不到這個工作者'],
  'bridge/engines/golden.rs': ['工作者-1', '別的工作者'],
  'bridge/engines/acp_worker.rs': ['你是 ASN 收發室替你啟動的背景工作'],
  'bridge/engines/acp_worker/admin.rs': ['你是『{shown}』的下一任，前任的'],
}

const files = readdirSync(root, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => f.endsWith('.rs') && !f.split('/').includes('tests') && !isRustTestFile(f.split('/').at(-1)))

const hollow = text => text.replace(/'\\?"'/g, "' '")
const statementBefore = (text, at) => text.slice(Math.max(text.lastIndexOf(';', at), text.lastIndexOf('{\n', at), text.lastIndexOf('=>', at)) + 1, at)

export function oldNames(raw) {
  const text = hollow(rustProd(raw))
  const out = []
  for (const m of text.matchAll(/"((?:[^"\\]|\\[\s\S])*)"/g)) {
    if (OLD.test(m[1]) && !LOG.test(statementBefore(text, m.index))) out.push(m[1])
  }
  return out
}

test('#7940 守門：電腦端給人看的句子不再寫「工作者」「內建通道」，記錄檔和說給 AI 聽的除外', () => {
  assert.ok(files.length > 500, `只掃到 ${files.length} 支`)
  const hits = {}
  for (const f of files) {
    const found = oldNames(readFileSync(new URL(f, root), 'utf8'))
    if (found.length) hits[f] = found.map(s => s.slice(0, 19))
  }
  assert.deepEqual(hits, KEPT)
})

test('#7940 守門本身：給人看的抓得到，記錄檔、註釋、測試不算', () => {
  assert.deepEqual(oldNames('fn a() -> &str { "這個工作者正在關閉" }'), ['這個工作者正在關閉'])
  assert.deepEqual(oldNames('fn a() { say("前半句\\\n工作者後半句"); }').length, 1)
  assert.deepEqual(oldNames('fn a() { self.log("開始"); return Err("工作者被停止"); }'), ['工作者被停止'])
  assert.deepEqual(oldNames('fn a() { let q = \'"\'; say("工作者") }'), ['工作者'])
  assert.deepEqual(oldNames('// "工作者"\nfn b() { self.log("工作者已被關閉"); }\n'), [])
  assert.deepEqual(oldNames('fn c() {\n    ctx.log(format!(\n        "acp: 工作者 {} 啟動",\n        1\n    ));\n}'), [])
  assert.deepEqual(oldNames('#[cfg(test)]\nmod tests {\n    const T: &str = "工作者";\n}\n'), [])
})
