import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextNotices } from '../../ui/lib/partner/partner-notice.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
const GONE = /permission-|permissionDlg/

test('R9b 歸零：電腦舊權限彈框的畫面、程式、樣式一個字都不剩', () => {
  const files = [path.join(ui, 'pages/list/list.html'), path.join(ui, 'pages/list/ads-terms.mjs'), ...walk(path.join(ui, 'themes')).filter(f => f.endsWith('.css'))]
  assert.ok(files.length > 3)
  for (const f of files) assert.ok(!GONE.test(fs.readFileSync(f, 'utf8')), path.relative(ui, f))
})

test('R9b 權限詢問與外來訊息併回一般提醒', () => {
  const r = nextNotices([{ code: 'permission', name: '甲' }, { code: 'held_message', name: '乙' }])
  assert.equal(r.fresh.length, 2)
  assert.ok(r.fresh[0].body.includes('「甲」') && r.fresh[1].body.includes('「乙」'))
})
