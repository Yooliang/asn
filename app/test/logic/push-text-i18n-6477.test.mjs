import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PUSH_TEXT } from '../../../supabase/functions/_shared/push_fcm.ts'
import { LANGS } from '../../ui/lib/i18n/lang.mjs'

const KEYS = { body: 'push.new_message', confirmTitle: 'push.confirm_title', confirmBody: 'push.confirm_body', confirmBodyNamed: 'push.confirm_body_named' }
const table = lang => JSON.parse(fs.readFileSync(new URL(`../../../shared/i18n/${lang}.json`, import.meta.url), 'utf8'))

test('#6477 推播的語言跟畫面的語言是同一組', () => {
  assert.deepEqual(Object.keys(PUSH_TEXT).sort(), [...LANGS].sort())
})

test('#6477 後台的推播句子跟字串表逐字相同，一句都不能少', () => {
  for (const lang of LANGS) {
    const strings = table(lang)
    assert.deepEqual(PUSH_TEXT[lang], Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, strings[key]])), lang)
    assert.deepEqual(Object.keys(strings).filter(k => k.startsWith('push.')).sort(), Object.values(KEYS).sort(), `${lang} 的 push.* 鍵要跟後台一一對上`)
  }
})
