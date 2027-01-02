import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

closeAtEnd()
const F = '20270102020000_chat_note_no_partner.sql'
const PREV = '20261228686000_chat_note_pi_reason.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const DOWN = `../rollback/${F.replace('.sql', '_down.sql')}`

test('#7940 只換「找不到這個背景夥伴」那一句，其他字和權限不動；回復檔等於上一版', () => {
  assert.equal(read(F), read(PREV).replace('找不到這個工作者', '找不到這個背景夥伴'))
  assert.equal(read(DOWN), read(PREV))
  assert.ok(!read(F).includes('工作者'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

test('#7940 實跑：每一句和畫面逐字相同，重跑不變，退得回去，外面叫不到', { skip }, async () => {
  const db = track(new PGlite())
  await db.exec('create role anon; create role authenticated; create schema relay;')
  const say = async (code) => (await db.query('select relay.chat_note_text($1) t', [code])).rows[0].t
  for (const old of [PREV, DOWN]) {
    await db.exec(read(old))
    assert.equal(await say('fail_no_worker'), '：沒有成功：找不到這個工作者', old)
    for (let i = 0; i < 2; i++) await db.exec(read(F))
    for (const code of Object.keys(CHAT_NOTE_TEXT)) assert.equal(await say(code), CHAT_NOTE_TEXT[code], code)
  }
  for (const role of ['anon', 'authenticated']) {
    const { rows } = await db.query(`select has_function_privilege($1, 'relay.chat_note_text(text)', 'execute') ok`, [role])
    assert.equal(rows[0].ok, false, role)
  }
})
