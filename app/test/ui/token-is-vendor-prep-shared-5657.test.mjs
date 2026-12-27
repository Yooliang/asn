import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, makeIsVendorPrep } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'
import { VENDOR_FILES } from '../../../build/lib/vendor-files.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeIsVendorPrep 共用工廠：vendor 前綴且在清單內才算', () => {
  const isVendorPrep = makeIsVendorPrep(VENDOR_FILES)
  assert.ok(isVendorPrep('vendor/vue.global.prod.js'))
  assert.ok(!isVendorPrep('vendor/evil.js'))
  assert.ok(!isVendorPrep('vendorx/vue.global.prod.js'))
  assert.ok(!isVendorPrep('pages/vendor/vue.global.prod.js'))
  assert.ok(!isVendorPrep('vue.global.prod.js'))
})

test('#5657 isVendorPrep 已遷守門走共用工廠、本地判定不再存在（#6847 自己掃，不列檔名）', () => {
  const guards = guardsImporting('makeIsVendorPrep', 'js-import-guard-2105')
  assert.deepEqual([...strayLocals('makeIsVendorPrep'), ...strayLocals('isVendorPrep', guards)], [], '沒走共用工廠、自己又寫一份 isVendorPrep：改回本地判定，或新守門沒接共用工廠')
  assert.ok(guards.length >= 2, `只掃到 ${guards.length} 支匯入 makeIsVendorPrep 的守門，至少要 2 支`)
  for (const name of guards) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeIsVendorPrep\b[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 makeIsVendorPrep')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeIsVendorPrep'), name + ' 匯入清單要有裸名 makeIsVendorPrep、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeIsVendorPrep'), name + ' 的 BANNED_NAMES 那行要釘住 makeIsVendorPrep')
    assert.equal(lines.filter(line => line === 'const isVendorPrep = makeIsVendorPrep(VENDOR_FILES)').length, 1, name + ' isVendorPrep 恰一行走共用工廠')
    const rest = lines.filter(line => line !== importLine && line !== 'const isVendorPrep = makeIsVendorPrep(VENDOR_FILES)').join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('isVendorPrep'), name + ' 不得在工廠行之外綁定 isVendorPrep')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeIsVendorPrep'), name + ' 不得在匯入與工廠行之外綁定 makeIsVendorPrep')
  }
})
