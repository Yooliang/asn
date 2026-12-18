import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextNotices } from '../../ui/lib/partner/partner-notice.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
const GONE = /permission-|permissionDlg|partnerPermission/

test('R9b 歸零：電腦舊權限彈框的畫面、程式、樣式、出口整個 ui 資料夾一個字都不剩', () => {
  const files = walk(ui).filter(f => /\.(mjs|js|html|css)$/.test(f))
  assert.ok(files.length > 100)
  for (const f of ['pages/list/list.html', 'pages/list/list.js', 'pages/list/ads-terms.mjs', 'lib/partner/partner-notice.mjs', 'shells/transports.mjs', 'lib/core/tauri.mjs']) {
    assert.ok(files.includes(path.join(ui, f)), `${f} 要在掃描範圍內`)
  }
  for (const f of files) assert.ok(!GONE.test(fs.readFileSync(f, 'utf8')), path.relative(ui, f))
})

test('R9b 權限詢問與外來訊息併回一般提醒', () => {
  const r = nextNotices([{ code: 'permission', name: '甲' }, { code: 'held_message', name: '乙' }])
  assert.equal(r.fresh.length, 2)
  assert.ok(r.fresh[0].body.includes('「甲」') && r.fresh[1].body.includes('「乙」'))
})
