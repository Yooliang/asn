import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { timeoutSignal } from '../../ui/lib/web/timeout-signal.mjs'
import { codeOfText, hasClaimCode } from '../../ui/lib/account/cloud-claim.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const sources = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === 'vendor' ? [] : sources(p)
  return /\.m?js$/.test(e.name) ? [p] : []
})

test('#7552 畫面程式不用舊 iPhone 讀不懂、會整頁打不開的寫法', () => {
  const files = sources(UI)
  assert.ok(files.length > 500)
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8')
    assert.ok(!/\(\?<[!=]/.test(s), `${path.relative(UI, f)}：正規表達式的往前看要 iOS 16.4 才有，寫了整頁都載不進來`)
    if (!f.endsWith('timeout-signal.mjs')) assert.ok(!s.includes('AbortSignal.timeout('), `${path.relative(UI, f)}：改用 timeoutSignal`)
  }
})

test('#7552 逾時：瀏覽器沒有內建時自己計時，原因一樣是逾時', () => {
  let fire = null, at = 0
  const s = timeoutSignal(500, { Signal: {}, later: (fn, ms) => { fire = fn; at = ms } })
  assert.equal(at, 500); assert.equal(s.aborted, false)
  fire()
  assert.equal(s.aborted, true); assert.equal(s.reason.name, 'TimeoutError')
  const own = {}
  assert.equal(timeoutSignal(7, { Signal: { timeout: ms => { own.ms = ms; return own } } }), own); assert.equal(own.ms, 7)
})

test('#7552 從文字裡認設備碼：結果跟原本一樣', () => {
  const read = t => codeOfText(t).join('')
  assert.equal(read('ABCD-2345'), 'ABCD2345'); assert.equal(read('設備碼：abcd - 2345。'), 'ABCD2345'); assert.equal(read('（ABCD－2345）'), 'ABCD2345')
  assert.equal(hasClaimCode('請輸入 ABCD-2345 完成'), true)
  assert.equal(hasClaimCode('XABCD-2345'), false); assert.equal(hasClaimCode('ABCD-23456'), false)
  assert.equal(read('編號 XYZW-9999X，設備碼 ABCD-2345'), 'ABCD2345')
})
