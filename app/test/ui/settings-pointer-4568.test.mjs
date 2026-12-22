import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { ADVANCED_VENDORS } from '../../ui/lib/settings/advanced.mjs'
import { CLOSED_REASONS } from '../../ui/lib/partner/partner-ops.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const TITLES = [...SETTING_CATS, ...ADVANCED_VENDORS].map(c => c.title)
const SYSTEM_SETTINGS = ['應用程式']
const FROM_OLD_COMPUTERS = [CLOSED_REASONS.noCwd]

const pointers = () => fs.readdirSync(UI, { recursive: true })
  .filter(file => file.endsWith('.mjs'))
  .flatMap(file => fs.readFileSync(path.join(UI, file), 'utf8').split('\n')
    .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line) && !FROM_OLD_COMPUTERS.some(t => line.includes(t)))
    .flatMap(line => [...line.matchAll(/設定 ?頁? ?→ ?「?/g)]
      .map(m => ({ file: file.replaceAll('\\', '/'), rest: line.slice(m.index + m[0].length) }))))

test('#4568 提示裡寫的「設定 → 分類」，分類名要真的在設定分類清單裡', () => {
  assert.ok(FROM_OLD_COMPUTERS.every(t => t.includes('設定 → 啟動設定')), '#6018 把電腦送來的句子改成新頁名、前端兩種都認之後，拿掉這個例外')
  const found = pointers()
  assert.ok(found.some(p => p.file === 'lib/mobile/mobile-call.mjs'), '掃不到通話的提示，比對寫法失效了')
  assert.ok(found.some(p => p.file === 'lib/mobile/mobile-dictation.mjs'), '掃不到語音輸入的提示，比對寫法失效了')
  const unknown = found.filter(p => ![...TITLES, ...SYSTEM_SETTINGS].some(title => p.rest.startsWith(title)))
  assert.deepEqual(unknown.map(p => `${p.file}: ${p.rest.slice(0, 16)}`), [])
})
