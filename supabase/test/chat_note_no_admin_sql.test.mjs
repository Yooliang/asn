import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

const F = '20261216110000_chat_note_no_admin.sql'
const PREV = '20261216080000_chat_note_partner_wording.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const fn = (sql) => {
  const s = sql.indexOf('create or replace function relay.chat_note_text(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const cases = (sql) => new Map([...fn(sql).matchAll(/when '(\w+)' then '([^']*)'/g)].map((m) => [m[1], m[2]]))

test('_3819_後台小字不叫人去找管理者_和畫面那份逐字相同', () => {
  const now = cases(read(F))
  assert.ok(now.size > 30, `${now.size}`)
  for (const [code, text] of now) assert.doesNotMatch(text, /管理者/, code)
  assert.equal(now.get('fail_no_partner_id'), CHAT_NOTE_TEXT.fail_no_partner_id)
})

test('_3819_只改 fail_no_partner_id 那一句_其他代碼一字不動_回復檔等於上一版', () => {
  const before = cases(read(PREV))
  const now = cases(read(F))
  assert.deepEqual([...now.keys()], [...before.keys()])
  assert.deepEqual([...now].filter(([k, v]) => before.get(k) !== v).map(([k]) => k), ['fail_no_partner_id'])
  assert.equal(fn(down), fn(read(PREV)))
  assert.ok(read(F).includes('revoke all on function relay.chat_note_text(text) from public, anon, authenticated;'))
})

test('_3819_這張之後沒有別的 migration 再改回這支函式', () => {
  const later = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > F && read(f).includes('function relay.chat_note_text('))
  for (const f of later) for (const [code, text] of cases(read(f))) assert.doesNotMatch(text, /管理者/, `${f} ${code}`)
})
