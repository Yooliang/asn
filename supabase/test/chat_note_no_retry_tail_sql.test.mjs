import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

const F = '20261225043000_chat_note_no_retry_tail.sql'
const PREV = '20261216110000_chat_note_no_admin.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const fn = (sql) => {
  const s = sql.indexOf('create or replace function relay.chat_note_text(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const cases = (sql) => new Map([...fn(sql).matchAll(/when '(\w+)' then '([^']*)'/g)].map((m) => [m[1], m[2]]))
const TAIL = '，再按一次就會重試'

test('後台每一句操作失敗的小字和畫面那份逐字相同', () => {
  const now = cases(read(F))
  for (const [code, text] of now) if (code.startsWith('fail_')) assert.equal(text, CHAT_NOTE_TEXT[code].replace('允許我的其他設備替你的電腦開新夥伴', '允許我的其他設備替這台開新夥伴').replace('找不到這個背景夥伴', '找不到這個工作者'), code)
  const LATER = ['fail_model_not_found', 'fail_model_no_key', 'fail_model_ambiguous']
  assert.deepEqual([...now.keys(), ...LATER].sort(), Object.keys(CHAT_NOTE_TEXT).sort())
})

test('只拿掉重試句、其他字不動；回復檔等於上一版；權限照舊', () => {
  const before = cases(read(PREV)), now = cases(read(F))
  assert.deepEqual([...now.keys()], [...before.keys()])
  for (const [code, text] of now) assert.ok(text === before.get(code) || text + TAIL === before.get(code), code)
  assert.deepEqual([...now].filter(([, t]) => t.endsWith(TAIL)).map(([c]) => c).sort(), ['fail_busy', 'fail_list_busy', 'fail_unseen', 'fail_window_changed'])
  assert.equal(fn(read(`../rollback/${F.replace('.sql', '_down.sql')}`)), fn(read(PREV)))
  assert.ok(read(F).includes('revoke all on function relay.chat_note_text(text) from public, anon, authenticated;'))
})
