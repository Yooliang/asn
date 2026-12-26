import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(src, rel), 'utf8')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
const isTest = rel => /(^|\/)tests?(\/|\.rs$)|_tests?\.rs$/.test(rel)

test('#7948 附件上傳只有一份：電腦版、手機與指令都走 upload_one，別的檔不自己要上傳網址或確認', () => {
  const prod = walk(src).map(f => path.relative(src, f).replace(/\\/g, '/')).filter(f => f.endsWith('.rs') && !isTest(f))
  assert.ok(prod.length >= 300, `只掃到 ${prod.length} 個檔`)
  assert.deepEqual(prod.filter(f => /"attach_(init|commit)"/.test(read(f))), ['media/attach/upload.rs'])
  for (const f of ['media/attach.rs', 'cli/upload.rs']) assert.match(read(f), /\bupload_one\(/, `${f} 要走 upload_one`)
})

test('#7948 三步依序：要網址、限同主機、上傳（不帶金鑰）、確認', () => {
  const up = read('media/attach/upload.rs')
  const one = up.slice(up.indexOf('pub async fn upload_one'), up.indexOf('async fn put_bytes'))
  assert.ok(one.indexOf('"attach_init"') < one.indexOf('put_bytes(') && one.indexOf('put_bytes(') < one.indexOf('"attach_commit"'))
  assert.ok(one.includes('same_host(url, relay.base())'), '上傳網址限收發室同主機')
  assert.ok(!/x-relay-key/.test(up.slice(up.indexOf('async fn put_bytes'))), '上傳到儲存端不帶金鑰')
})
