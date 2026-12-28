import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

const F = '20261228130000_chat_note_switch_wording.sql'
const PREV = '20261225043000_chat_note_no_retry_tail.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const fn = (sql) => {
  const s = sql.indexOf('create or replace function relay.chat_note_text(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const cases = (sql) => new Map([...fn(sql).matchAll(/when '(\w+)' then '([^']*)'/g)].map((m) => [m[1], m[2]]))

test('#8550 後台 fail_consent 講新開關名、和畫面逐字相同；其他句不動；回復檔等於上一版', () => {
  const before = cases(read(PREV)), now = cases(read(F))
  assert.deepEqual([...now.keys()], [...before.keys()])
  for (const [code, text] of now) {
    if (code === 'fail_consent') assert.equal(text, CHAT_NOTE_TEXT[code], code)
    else assert.equal(text, before.get(code), code)
  }
  assert.equal(fn(read(`../rollback/${F.replace('.sql', '_down.sql')}`)), fn(read(PREV)))
  assert.ok(read(F).includes('revoke all on function relay.chat_note_text(text) from public, anon, authenticated;'))
})
