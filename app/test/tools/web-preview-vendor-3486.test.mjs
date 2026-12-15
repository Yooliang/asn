import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RELAY_URL } from '../../../site_official/public/link/config.mjs'
import { RELAY_URL_FILE, VENDOR_FILES } from '../../../build/lib/vendor-files.mjs'
import { PREVIEW_RELAY_URL, stageSource } from '../../../site_demo/lib/source.mjs'

const VENDOR_DIR = path.join(import.meta.dirname, '..', '..', 'ui', 'vendor')

test('#3486 release/prep.mjs 產的每個 vendor 檔，預覽站的清單都有；少一個就紅', () => {
  assert.ok(fs.existsSync(VENDOR_DIR), 'app/ui/vendor 不在：先跑 node release/prep.mjs')
  const made = fs.readdirSync(VENDOR_DIR).sort()
  const missing = made.filter(name => !VENDOR_FILES.includes(name))
  assert.deepEqual(missing, [], `prep 產了這些檔，預覽站沒帶：${missing.join('、')}`)
  const gone = VENDOR_FILES.filter(name => !made.includes(name))
  assert.deepEqual(gone, [], `清單列了但 prep 沒產：${gone.join('、')}`)
})

test('#3486 建預覽站的來源：清單裡的 vendor 檔每個都放進去，後端網址檔是假網址、不帶真的', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-vendor-3486-'))
  try {
    const repo = path.join(tmp, 'repo')
    const into = path.join(tmp, 'into')
    fs.mkdirSync(path.join(repo, 'app', 'ui', 'vendor'), { recursive: true })
    fs.mkdirSync(into)
    execFileSync('git', ['init', '-q', repo])
    const bodies = new Map(VENDOR_FILES.map(name => [name, `內容 ${name}\n`]))
    bodies.set(RELAY_URL_FILE, `export const RELAY_URL = ${JSON.stringify(RELAY_URL)}\n`)
    for (const [name, body] of bodies) fs.writeFileSync(path.join(repo, 'app', 'ui', 'vendor', name), body)
    stageSource({ repo, ref: '', into })
    const staged = path.join(into, 'app', 'ui', 'vendor')
    for (const name of VENDOR_FILES) assert.ok(fs.existsSync(path.join(staged, name)), `預覽站缺 ${name}`)
    const relay = fs.readFileSync(path.join(staged, RELAY_URL_FILE), 'utf8')
    assert.ok(relay.includes(PREVIEW_RELAY_URL))
    assert.ok(!relay.includes(RELAY_URL), '真的後端網址不能進預覽站')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
