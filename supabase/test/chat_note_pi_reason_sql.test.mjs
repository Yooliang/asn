import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

closeAtEnd()
const F = '20261228686000_chat_note_pi_reason.sql'
const PREV = '20261228130000_chat_note_switch_wording.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const DOWN = `../rollback/${F.replace('.sql', '_down.sql')}`
const golden = JSON.parse(fs.readFileSync(new URL('../../app/test/golden/op-note-3163.json', import.meta.url), 'utf8'))
const fn = (sql) => {
  const s = sql.indexOf('create or replace function relay.chat_note_text(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const cases = (sql) => new Map([...fn(sql).matchAll(/when '(\w+)' then '([^']*)'/g)].map((m) => [m[1], m[2]]))

test('#8686 只多三句、其他句不動；回復檔等於上一版；權限照舊', () => {
  const before = cases(read(PREV)), now = cases(read(F))
  assert.deepEqual([...now].slice(0, before.size), [...before])
  assert.deepEqual([...now].slice(before.size), golden.queued.map((r) => [r.code, r.text]))
  assert.equal(fn(read(DOWN)), fn(read(PREV)))
  for (const f of [F, DOWN]) assert.ok(read(f).includes('revoke all on function relay.chat_note_text(text) from public, anon, authenticated;'), f)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

test('#8686 實跑：新三句和畫面逐字相同；舊後台與退回後都不認得；重跑不變；外面叫不到', { skip }, async () => {
  const db = track(new PGlite())
  await db.exec('create role anon; create role authenticated; create schema relay;')
  const say = async (code) => (await db.query('select relay.chat_note_text($1) t', [code])).rows[0].t
  const codes = golden.queued.map((r) => r.code)
  for (const old of [PREV, DOWN]) {
    await db.exec(read(old))
    for (const code of codes) assert.equal(await say(code), null, `${old} ${code}`)
    assert.equal(await say('op_failed'), CHAT_NOTE_TEXT.op_failed)
    for (let i = 0; i < 2; i++) await db.exec(read(F))
    for (const code of Object.keys(CHAT_NOTE_TEXT)) assert.equal(await say(code), CHAT_NOTE_TEXT[code].replace('找不到這個背景夥伴', '找不到這個工作者'), code)
  }
  for (const role of ['anon', 'authenticated']) {
    const { rows } = await db.query(`select has_function_privilege($1, 'relay.chat_note_text(text)', 'execute') ok`, [role])
    assert.equal(rows[0].ok, false, role)
  }
})
