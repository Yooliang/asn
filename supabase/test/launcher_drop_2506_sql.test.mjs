// #2506：後台整理過的啟動設定摘要，現行的 asn_relay_set_launcher 要收得下（同一份原始摘要直接送會整份被退）。
// 實跑：pglite（CI 的 sql-tests 以 --require-pglite 跑；本機沒裝就略過）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jsonbTextBytes, sanitizeLauncher } from '../functions/_shared/launch.ts'

closeAtEnd()
const read = f => fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create schema relay; create table relay.nodes(id text primary key, status text default 'active', can_invite boolean default false, can_roster boolean default true, launcher jsonb, launcher_at timestamptz);
    insert into relay.nodes(id) values ('W');`)
  for (const f of ['20261028140000_launcher_pi_models.sql', '20261126100000_launcher_models.sql']) await db.exec(read(f))
  const fn = /create or replace function public\.asn_relay_set_launcher\(.*?\$function\$;/s.exec(read('20261126110000_launch_model.sql'))
  await db.exec(fn[0])
  const set = async l => (await db.query('select public.asn_relay_set_launcher($1, $2::jsonb) r', ['W', JSON.stringify(l)])).rows[0].r
  return { db, set }
}

const claude = { id: 'claude', label: 'Claude', engine: 'claude', mode: 'window' }
const BAD = {
  長資料夾: { profiles: [claude], cwd_allow: ['/ok', '/' + 'a'.repeat(260)] },
  筆數太多: { profiles: Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, label: 'x' })), cwd_allow: Array.from({ length: 60 }, (_, i) => `/d${i}`) },
  整份太大: { profiles: [claude], cwd_allow: Array.from({ length: 50 }, (_, i) => `/${i}/`.padEnd(250, '專')) },
  字元收不下: { profiles: [{ id: 'claude', label: 'a'.repeat(59) + '😀尾' }, { id: '' }], cwd_allow: ['/ok', '/a\u0000b'] },
}

test('實跑：直接送整份被退；整理過的收得下', { skip }, async () => {
  const { set } = await setup()
  for (const [name, raw] of Object.entries(BAD)) {
    let direct
    try { direct = await set(raw) } catch (e) { direct = { error: String(e.message) } }
    assert.ok(direct.error, `${name}：原樣送應該被退（label 超長那筆由電腦端截過，這裡靠別的壞欄位）`)
    assert.deepEqual(await set(sanitizeLauncher(raw)), { ok: true }, name)
  }
})

test('實跑：jsonbTextBytes 和資料庫量的位元組數相同', { skip }, async () => {
  const { db } = await setup()
  const v = { profiles: [claude, { id: 'x', label: null }], cwd_allow: ['C:\\工作\\"a"', '/tab\there', '/\u0001\u2028😀'], max_per_hour: 6, launch_model: true, empty: [], o: {} }
  const n = (await db.query('select octet_length($1::jsonb::text) n', [JSON.stringify(v)])).rows[0].n
  assert.equal(jsonbTextBytes(v), n)
})
