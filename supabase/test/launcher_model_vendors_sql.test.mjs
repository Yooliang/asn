import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { sanitizeLauncher } from '../functions/_shared/launch.ts'

const F = '20261227214000_launcher_model_vendors.sql', PREVIOUS = '20261224193500_launcher_pi_thinking.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const NAME = 'create or replace function public.asn_relay_set_launcher('
const GOLDEN = JSON.parse(read('../../shared/test-vectors/launcher-summary-models-2355p4.json'))

test('#1917 靜態：回復檔逐字＝上一版；上一版到這版之間沒有別人改過這支函式；不動權限', () => {
  assert.equal(down, read(PREVIOUS))
  assert.deepEqual(files.filter(f => f > PREVIOUS && f < F && read(f).toLowerCase().includes(NAME)), [])
  assert.doesNotMatch(mig, /grant |revoke |drop |alter |create table/i)
  assert.match(mig, /security definer\s+set search_path to ''/i)
})

test('#1917 靜態：之後再改這支函式的檔，都要留著哪幾家能選型號', () => {
  const later = files.filter(f => f > F && read(f).toLowerCase().includes(NAME))
  assert.deepEqual(later.filter(f => !read(f).includes('launch_model_vendors')), [])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

test('#1917 實跑：哪幾家能選型號存得下、讀得回；舊電腦沒帶就不補；不合格的丟掉；回復後又不留', { skip }, async () => {
  const db = track(new PGlite())
  await db.exec(`create schema relay; create table relay.nodes(id text primary key, status text default 'active', can_invite boolean default false, can_roster boolean default true, launcher jsonb, launcher_at timestamptz);
    insert into relay.nodes(id) values ('W');`)
  for (const f of ['20261028140000_launcher_pi_models.sql', '20261126100000_launcher_models.sql']) await db.exec(read(f))
  await db.exec(mig)
  const base = { profiles: [{ id: 'claude', label: 'Claude' }], cwd_allow: ['C:/x'], launch_model: true }
  const saved = async extra => {
    assert.deepEqual((await db.query('select public.asn_relay_set_launcher($1, $2::jsonb) r', ['W', JSON.stringify({ ...base, ...extra })])).rows[0].r, { ok: true })
    return (await db.query("select launcher from relay.nodes where id = 'W'")).rows[0].launcher
  }
  const sent = { launch_model_vendors: GOLDEN.launch_model_vendors }
  assert.deepEqual((await saved(sanitizeLauncher({ ...base, ...sent }))).launch_model_vendors, GOLDEN.launch_model_vendors)
  assert.deepEqual((await saved({ launch_model_vendors: ['grok', 1, 'A', 'a b', 'claude'] })).launch_model_vendors, ['grok', 'claude'])
  assert.deepEqual((await saved({ launch_model_vendors: [] })).launch_model_vendors, [])
  for (const launch_model_vendors of [undefined, null, 'grok', { a: 1 }]) assert.equal('launch_model_vendors' in await saved({ launch_model_vendors }), false)
  assert.equal((await saved(sent)).launch_model, true)
  const own = { profiles: [{ id: 'minimax', label: 'MiniMax', engine: 'minimax', mode: 'background', login: 'out' }] }
  assert.deepEqual((await saved(sanitizeLauncher({ ...base, ...own }))).profiles, own.profiles)
  await db.exec(down)
  assert.equal('launch_model_vendors' in await saved(sent), false)
})

closeAtEnd()
