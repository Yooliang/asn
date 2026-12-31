import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = s => s.replace(/\r+\n/g, '\n')
const DIR = new URL('../migrations/', import.meta.url)
const mig = rd(fs.readFileSync(new URL('20261226501000_term_view_clock_off.sql', DIR), 'utf8'))
const prev = rd(fs.readFileSync(new URL('20261119100000_term_view_input_off.sql', DIR), 'utf8'))
const down = rd(fs.readFileSync(new URL('../rollback/20261226501000_term_view_clock_off_down.sql', import.meta.url), 'utf8'))
const fn = s => {
  const i = s.indexOf('create or replace function public.asn_relay_term_view_stop(')
  return s.slice(i, s.indexOf('$function$;', s.indexOf('as $function$', i)) + '$function$;'.length)
}

test('#7415 靜態：只多收 clock_off；security definer、search_path 空、只授權 service_role；回復檔逐字換回', () => {
  assert.equal(fn(mig), fn(prev).replace("'busy', 'input_off')", "'busy', 'input_off', 'clock_off')"))
  assert.match(fn(mig), /security definer set search_path to ''/)
  assert.match(mig, /grant execute on function public\.asn_relay_term_view_stop\(text, uuid, text\) to service_role;/)
  assert.doesNotMatch(mig.replace(/^--.*$/gm, ''), /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(mig, /'busy','input_off','clock_off'\]/)
  assert.equal(fn(down), fn(prev))
  assert.ok(down.indexOf("update relay.term_views set end_reason = 'rejected' where end_reason = 'clock_off';") < down.indexOf('add constraint term_views_reason_check'), '先改標籤再換回檢查式')
  assert.match(down, /'busy','input_off'\]/)
  const ts = rd(fs.readFileSync(new URL('../functions/_shared/term_view_ctl.ts', import.meta.url), 'utf8'))
  assert.match(ts, /const STOP_REASONS = \[[^\]]*"clock_off"[^\]]*\]/, 'Edge 也要收')
})

test('#7415 期限上限：後台判斷時間準不準的秒數，跟資料庫最後一版 term_view_start 同一個數', () => {
  const ts = rd(fs.readFileSync(new URL('../functions/_shared/term_view_ctl.ts', import.meta.url), 'utf8'))
  const ms = Number(ts.match(/VIEW_AHEAD_MAX_MS = ([\d_]+);/)[1].replaceAll('_', ''))
  const last = fs.readdirSync(DIR).sort().map(f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))).filter(s => s.includes('create or replace function public.asn_relay_term_view_start(')).at(-1)
  const secs = [...last.matchAll(/p_expires_at > now\(\) \+ interval '(\d+) minutes (\d+) seconds'/g)].map(m => m[1] * 60 + Number(m[2]))
  assert.ok(secs.length > 0, '找得到資料庫那一行')
  assert.ok(secs.every(n => n * 1000 === ms), `${secs} 秒對 ${ms} 毫秒`)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const ID = '11111111-2222-3333-4444-555555555555'

async function boot() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.term_views(id uuid primary key, to_node text, status text, end_reason text, ended_at timestamptz,
      topic text, d_eph_pub text, d_sig text, t_eph_pub text, t_sig text);
    insert into relay.term_views(id, to_node, status, topic) values ('${ID}', 'T', 'live', 'ti_x');`]
  const db = track(await PGlite.after(steps))
  const q = async (t, a) => (await db.query(t, a)).rows
  const stop = async reason => (await q('select public.asn_relay_term_view_stop($1, $2, $3) r', ['T', ID, reason]))[0].r
  return { db, q, stop }
}

test('#7415 實跑：clock_off 結束得了、別的亂寫照舊擋；回復檔把標籤改回 rejected', { skip }, async () => {
  const { db, q, stop } = await boot()
  await db.exec(prev)
  await db.exec(mig)
  assert.equal((await stop('nope')).error, 'bad_request')
  assert.deepEqual(await stop('clock_off'), { ok: true })
  assert.deepEqual(await q('select status, end_reason, topic from relay.term_views'), [{ status: 'ended', end_reason: 'clock_off', topic: null }])
  await db.exec(down)
  assert.equal((await q('select end_reason from relay.term_views'))[0].end_reason, 'rejected')
  await db.exec(`update relay.term_views set status = 'live'`)
  assert.equal((await stop('clock_off')).error, 'bad_request', '回復後又不收 clock_off')
  assert.deepEqual(await stop('input_off'), { ok: true }, '回復後 input_off 仍可用')
})

closeAtEnd()
