import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = f => readFileSync(new URL(`../../../cloudflare/relay-proxy/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const toml = read('wrangler.toml')
const worker = read('worker.js')
const section = name => toml.split(`\n[${name}]\n`)[1]?.split('\n[')[0] ?? ''

test('轉發 Worker 的請求記錄關著，請求標頭裡的連線憑證不進記錄', () => {
  assert.match(section('observability.logs'), /^invocation_logs = false$/m)
})

test('轉發 Worker 的設定檔只放非機密的值', () => {
  assert.doesNotMatch(toml, /SECRET|_KEY|account_id/)
})

test('轉發 Worker 的設定檔綁的類別是程式真的匯出的那一個', () => {
  const cls = toml.match(/^class_name = "(\w+)"$/m)?.[1]
  assert.ok(cls)
  assert.ok(worker.includes(`export class ${cls} `))
  assert.ok(toml.includes(`new_sqlite_classes = ["${cls}"]`))
})
