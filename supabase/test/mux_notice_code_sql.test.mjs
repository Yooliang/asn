import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { assertNotice, en, renderNotice, usedParams, zh } from './_notice_render.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261225150000_mux_notice_code.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => sql.match(new RegExp(`create or replace function public\\.${name}\\s*\\([\\s\\S]*?\\$function\\$;`))[0].split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const FNS = [['asn_relay_mux_down_notice', '20261124100000_unnamed_device_label.sql'], ['asn_relay_mux_resume_notice', '20261217200000_resume_notice_renamed.sql'], ['asn_relay_mux_blind_notice', '20261124100000_unnamed_device_label.sql']]

test('#6499 靜態：原本的每一行都還在、順序沒變，只有寄出那一句多了代碼與參數；回復檔換回上一版', () => {
  for (const [name, prev] of FNS) {
    const old = body(read(prev), name).split('\n'), now = body(mig, name).split('\n')
    assert.equal(body(down, name), old.join('\n'), `${name} 回復`)
    let at = 0
    for (const line of old) {
      const want = line.includes('asn_relay_send_notice(') ? line.replace(/\);$/, ',') : line
      const i = now.findIndex((l, n) => n >= at && l.startsWith(want))
      assert.ok(i >= 0, `${name} 不見了：${line}`)
      at = i + 1
    }
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'

async function boot(sql = mig) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(id serial, topic text, body text, code text, params jsonb);
    create function relay.device_label(n text) returns text language sql as $$ select '電腦（' || n || '）' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval, p_code text default null, p_params jsonb default null) returns jsonb language plpgsql as $$
      begin insert into relay.sent(topic, body, code, params) values (p_topic, p_body, p_code, p_params); return jsonb_build_object('notify', 'sent', 'bell_topics', '[]'::jsonb); end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '30家用', '${A}'), ('X', '', '${A}');`)
  await db.exec(sql)
  return db
}
const send = async (db, fn, args) => {
  await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args)
  return (await db.query('select topic, body, code, params from relay.sent order by id desc limit 1')).rows[0]
}
const names = (n, p = '夥伴') => Array.from({ length: n }, (_, i) => `${p}${i + 1}`)
const resume = (count, ok, { cause = null, okNames = null, reasons = null, renamed = null, failed = names(count - ok, '沒') } = {}) =>
  ['asn_relay_mux_resume_notice', ['H', count, ok, failed, cause, okNames, reasons, new Date(Date.now() - 60_000).toISOString(), renamed]]

const CASES = []
for (const n of [0, 3]) for (const r of [true, false]) CASES.push([`中斷 ${n} 位、${r ? '會' : '不會'}接回`, ['asn_relay_mux_down_notice', ['H', n, r]]])
CASES.push(['沒名字的電腦', ['asn_relay_mux_down_notice', ['X', 0, true]]], ['看不到終端服務', ['asn_relay_mux_blind_notice', ['H']]])
for (const renamed of [null, ['甲'], names(12, '改')]) {
  for (const [count, ok] of [[2, 2], [2, 0], [3, 1], [20, 0], [20, 5]]) CASES.push([`接回 ${ok}/${count}，改名 ${renamed?.length ?? 0}`, resume(count, ok, { renamed })])
  CASES.push([`重開機全部接回，改名 ${renamed?.length ?? 0}`, resume(2, 2, { cause: 'reboot', okNames: names(2), renamed })])
  CASES.push([`重開機接回很多，改名 ${renamed?.length ?? 0}`, resume(25, 12, { cause: 'reboot', okNames: names(12), renamed, reasons: ['memory', 'login', 'memory', 'launch', 'other'] })])
}
CASES.push(['重開機沒有原因', resume(2, 1, { cause: 'reboot', okNames: ['甲'] })], ['重開機一位都沒回來', resume(2, 0, { cause: 'reboot', reasons: ['login'] })], ['重開機沒給接回的名字', resume(2, 2, { cause: 'reboot' })])
CASES.push(['沒接回的名字是空的', resume(2, 1, { failed: [''] })], ['重開機沒接回的名字是空的', resume(2, 1, { cause: 'reboot', failed: [' '] })])

test('#6499 每一種情形：繁中查表後跟內文逐字相同，英文也查得完整，參數不多不少', { skip }, async () => {
  const db = await boot(), hit = new Set()
  for (const [label, [fn, args]] of CASES) {
    const row = await send(db, fn, args)
    try { assertNotice(row) } catch (e) { e.message = `${label}：${e.message}`; throw e }
    assert.ok(row.code.startsWith(`notice.${row.topic}.`), `${label}：代碼跟種類對不上`)
    hit.add(row.code)
    for (const v of Object.values(row.params)) for (const s of String(v).split('\n')) if (s.startsWith('@')) hit.add(s.slice(1))
  }
  const keys = Object.keys(zh).filter(k => /^notice\.mux_(down|blind)\./.test(k)).sort()
  assert.deepEqual([...hit].sort(), keys, '字串表的每一句都有情形用到')
  assert.deepEqual(Object.keys(en).filter(k => /^notice\.mux_(down|blind)\./.test(k)).sort(), keys)
})

test('#6499 中文內文跟改之前逐字相同', { skip }, async () => {
  const now = await boot(), before = await boot(down)
  for (const [label, [fn, args]] of CASES) {
    const [a, b] = [await send(now, fn, args), await send(before, fn, args)]
    assert.deepEqual([a.topic, a.body], [b.topic, b.body], label)
    assert.deepEqual([b.code, b.params], [null, null], label)
  }
})

test('#6499 查字的規則：清單用各語言的分隔，@ 開頭的查另一句，查不到的照原字', () => {
  const params = { device: 'D', count: 3, resumed: 1, failed: '@notice.mux_down.part_failed', failed_list: '甲\n@notice.none', renamed: '' }
  assert.match(renderNotice(zh, 'notice.mux_down.resumed_some', params), /還沒接回：甲、@notice\.none。/)
  assert.match(renderNotice(en, 'notice.mux_down.resumed_some', params), /Not brought back: 甲, @notice\.none\./)
  assert.deepEqual([...usedParams(zh, 'notice.mux_down.resumed_some', params)].sort(), Object.keys(params).sort())
})

closeAtEnd()
