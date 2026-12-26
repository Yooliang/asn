import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { sanitizeLauncher } from '../functions/_shared/launch.ts'

const F = '20261224193500_launcher_pi_thinking.sql', PREVIOUS = '20261126110000_launch_model.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const NAME = 'create or replace function public.asn_relay_set_launcher('
const body = sql => { const s = sql.indexOf(NAME); assert.ok(s >= 0); return sql.slice(s, sql.indexOf('$function$;', s) + 11) }
const bare = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s*--.*$/, '')).join('\n')

test('靜態：回復檔除了註釋逐字＝上一版；只換這一支函式，不動權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261224193500_')).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f > PREVIOUS && f !== F && read(f).toLowerCase().includes(NAME)), [])
  assert.equal(body(down), bare(body(read(PREVIOUS))))
  for (const sql of [mig, down]) {
    assert.equal(sql.replace(body(sql), 'BODY').trim(), 'begin;\n\nBODY\n\ncommit;')
    assert.match(body(sql), /security definer\s+set search_path to ''/i)
  }
  const back = body(mig).replace(/\n\s*\|\| case when jsonb_typeof\(e->'thinking'\)[^\n]*?'\{\}'::jsonb end order by o\)/, ' order by o)').replace('28000', '24000')
  assert.equal(back, body(down), '除了多留一欄與放寬上限，其他沒動')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function world() {
  const db = track(new PGlite())
  await db.exec(`create schema relay; create table relay.nodes(id text primary key, status text default 'active', can_invite boolean default false, can_roster boolean default true, launcher jsonb, launcher_at timestamptz);
    insert into relay.nodes(id) values ('W');`)
  for (const f of ['20261028140000_launcher_pi_models.sql', '20261126100000_launcher_models.sql']) await db.exec(read(f))
  await db.exec(body(read(PREVIOUS)))
  const set = async l => (await db.query('select public.asn_relay_set_launcher($1, $2::jsonb) r', ['W', JSON.stringify(l)])).rows[0].r
  const get = async () => (await db.query("select launcher from relay.nodes where id = 'W'")).rows[0].launcher
  return { db, set, get }
}
const base = { profiles: [{ id: 'pi', label: 'Pi' }], cwd_allow: ['C:/x'] }
const M = (provider, model, extra) => ({ provider, model, ...extra })

test('實跑：會不會思考存得下、讀得回；舊電腦沒帶不補；別的型別與多的欄位不留；回復後又只剩兩欄', { skip }, async () => {
  const { db, set, get } = await world()
  const sent = { ...base, pi_models: [M('a', 'yes', { thinking: true }), M('a', 'no', { thinking: false }), M('a', 'old'), M('a', 'text', { thinking: 'yes', token: 'x' })] }
  const two = sent.pi_models.map(m => M(m.provider, m.model))
  assert.deepEqual(await set(sent), { ok: true })
  assert.deepEqual((await get()).pi_models, two)
  await db.exec(mig)
  assert.deepEqual(await set(sent), { ok: true })
  assert.deepEqual((await get()).pi_models, [M('a', 'yes', { thinking: true }), M('a', 'no', { thinking: false }), M('a', 'old'), M('a', 'text')])
  assert.deepEqual(await set(sanitizeLauncher(sent)), { ok: true }, '經過後台整理的也一樣')
  assert.equal((await get()).pi_models[0].thinking, true)
  await db.exec(down)
  await set(sent)
  assert.deepEqual((await get()).pi_models, two)
})

test('實跑：原本放得下的清單，多這一欄之後照樣放得下；真的太大才只丟這一份', { skip }, async () => {
  const { db, set, get } = await world()
  const list = width => Array.from({ length: 200 }, (_, i) => M('openrouter', `m${i}/`.padEnd(width, 'x'), { thinking: i % 2 === 0 }))
  const full = { ...base, pi_models: list(79) }
  await set(full)
  assert.equal((await get()).pi_models.length, 200)
  const bytes = (await db.query("select octet_length((launcher->'pi_models')::text) n from relay.nodes")).rows[0].n
  assert.ok(bytes > 23500 && bytes <= 24000, String(bytes))
  await db.exec(mig)
  await set(full)
  assert.equal((await get()).pi_models?.length, 200)
  await set({ ...base, pi_models: list(100) })
  const big = await get()
  assert.deepEqual([big.pi_models, big.profiles], [undefined, base.profiles])
})

closeAtEnd()
