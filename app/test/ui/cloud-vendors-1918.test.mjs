import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BIND_VENDORS } from '../../../supabase/functions/_shared/device_code.ts'
import { CLOUD_NAME_PREFIX } from '../../ui/lib/account/cloud-claim.mjs'
import { CLAIM_PLATFORM } from '../../ui/lib/account/host-approve.mjs'

const read = p => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')
const listIn = (file, name) => {
  const row = read(file).match(new RegExp(`const ${name}\\b[^=]*=[^[]*\\[([^\\]]+)\\]`))
  assert.ok(row, `${file} 找不到 ${name}`)
  return [...row[1].matchAll(/['"]([a-z]+)['"]/g)].map(m => m[1])
}

test('#1918 雲端代理能配對的廠牌：後台、電腦、手機、範本、說明都是同一份', () => {
  const want = [...BIND_VENDORS]
  assert.ok(want.includes('gemini') && want.length >= 5)
  assert.deepEqual(listIn('app/src-tauri/src/mailroom/cloud_invite.rs', 'BIND_VENDORS'), want)
  assert.deepEqual(listIn('app/ui/lib/account/cloud-channels.mjs', 'JOIN_VENDORS'), want)
  assert.deepEqual(listIn('plugins/cloud-agent/node/claim.mjs', 'VENDORS'), want)
  assert.deepEqual(Object.keys(CLOUD_NAME_PREFIX), want)
  assert.deepEqual(Object.keys(CLAIM_PLATFORM), want)
  assert.ok(read('plugins/cloud-agent/doc/asn-cloud-agent.tpl.md').includes(`廠牌收 ${want.join('／')}，讀法見第 1.4 節`))
  const sql = fs.readdirSync(new URL('../../../supabase/migrations/', import.meta.url)).filter(f => f.includes('cloud_claim_')).sort().at(-1)
  assert.ok(read(`supabase/migrations/${sql}`).includes(`bind_vendor in (${want.map(v => `'${v}'`).join(', ')})`), sql)
})
