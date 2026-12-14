import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261215060000_reboot_resume_notice.sql'
const PREV = '20261124100000_unnamed_device_label.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const mig = rd(fs.readFileSync(new URL(`../migrations/${F}`, import.meta.url), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const prev = rd(fs.readFileSync(new URL(`../migrations/${PREV}`, import.meta.url), 'utf8'))
const noComment = s => s.replace(/^\s*--.*$/gm, '')
const squash = s => s.replace(/\s+/g, ' ').trim()
const fnOf = (sql) => {
  const s = sql.indexOf('create or replace function public.asn_relay_mux_resume_notice(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const NEW_SIG = 'text, integer, integer, text[], text, text[], text[], timestamptz'
const OLD_SIG = 'text, integer, integer, text[]'

test('靜態：舊簽章先丟掉（免得兩個同名函式讓四個參數的舊呼叫選不出來）、新簽章只給 service_role、回復檔換回上一版本體', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.at(-1) >= F, true)
  assert.equal(files.filter(f => f.startsWith('20261215060000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261215020000_roster_context_counts.sql'))
  assert.match(mig, new RegExp(`drop function if exists public\\.asn_relay_mux_resume_notice\\(${OLD_SIG.replace(/[[\]]/g, '\\$&')}\\);`))
  assert.ok(mig.includes(`revoke all on function public.asn_relay_mux_resume_notice(${NEW_SIG}) from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.asn_relay_mux_resume_notice(${NEW_SIG}) to service_role;`))
  assert.match(fnOf(mig), /security definer\n set search_path to ''/)
  assert.match(mig, /asn_relay_send_notice\(p_node, 'mux_down', v_body, 6, interval '1 hour'\)/, '不另開新種類')
  assert.doesNotMatch(mig, /create table|alter table|create policy|truncate/i)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m) }
  assert.ok(down.includes(`drop function if exists public.asn_relay_mux_resume_notice(${NEW_SIG});`))
  assert.ok(down.includes(`grant execute on function public.asn_relay_mux_resume_notice(${OLD_SIG}) to service_role;`))
  assert.equal(squash(fnOf(down)), squash(noComment(fnOf(prev))), '回復檔本體＝上一版（只差註釋）')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'

async function boot({ down: undo = false, owns = true } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(node text, topic text, body text);
    create function relay.device_label(p text) returns text language sql as $$ select '電腦（' || p || '）' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval) returns jsonb language plpgsql as $$
      begin insert into relay.sent values (p_node, p_topic, p_body); return jsonb_build_object('notify', 'sent', 'bell_topics', '[]'::jsonb); end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '30家用', '${A}');`)
  await db.exec(fnOf(prev) + `\nrevoke all on function public.asn_relay_mux_resume_notice(${OLD_SIG}) from public, anon, authenticated;\ngrant execute on function public.asn_relay_mux_resume_notice(${OLD_SIG}) to service_role;`)
  await db.exec(mig)
  if (undo) await db.exec(down)
  if (!owns) await db.exec('create or replace function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select false $$;')
  const q = async (t, a) => (await db.query(t, a)).rows
  const old = async (n, r, f) => (await q('select public.asn_relay_mux_resume_notice($1, $2, $3, $4::text[]) r', ['H', n, r, f]))[0].r
  const call = async (n, r, f, extra = {}) => (await q(
    'select public.asn_relay_mux_resume_notice(p_node => $1, p_count => $2, p_resumed => $3, p_failed => $4::text[], p_cause => $5, p_resumed_names => $6::text[], p_reasons => $7::text[], p_at => $8::timestamptz) r',
    ['H', n, r, f, extra.cause ?? null, extra.names ?? null, extra.reasons ?? null, extra.at ?? null]))[0].r
  const last = async () => (await q('select topic, body from relay.sent order by ctid desc limit 1'))[0]
  const count = async () => (await q('select count(*)::int c from pg_proc where proname = $1', ['asn_relay_mux_resume_notice']))[0].c
  return { q, old, call, last, count }
}

const AT = new Date().toISOString()
const taipeiClock = t => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false })
const hhmm = taipeiClock(AT)

test('實跑：舊版電腦只帶四個參數，照舊寫「終端服務中斷」，而且選得出函式', { skip }, async () => {
  const { old, last, count } = await boot()
  assert.equal(await count(), 1, '只剩一個同名函式')
  assert.equal((await old(3, 2, ['丙'])).notify, 'sent')
  assert.equal((await last()).body, '30家用：終端服務中斷，部分夥伴還沒接回\n斷了 3 位，已接回 2 位。還沒接回：丙。請到「30家用」手動叫醒它們。')
})

test('實跑：整台重開機全部接回', { skip }, async () => {
  const { call, last } = await boot()
  assert.equal((await call(2, 2, [], { cause: 'reboot', names: ['甲', '乙'], at: AT })).notify, 'sent')
  assert.deepEqual(await last(), { topic: 'mux_down', body: `30家用重開機了，2 位夥伴已接回\n已接回：甲、乙\n完成時間：${hhmm}` })
})

test('實跑：整台重開機有人沒接回，寫出是哪幾位與白話原因，不寫「終端服務中斷」', { skip }, async () => {
  const { call, last } = await boot()
  await call(4, 2, ['丙', '丁'], { cause: 'reboot', names: ['甲', '乙'], reasons: ['login', 'memory', 'login'], at: AT })
  const b = (await last()).body
  assert.equal(b, `30家用重開機了，2 位夥伴已接回，2 位沒有：丙、丁\n原因：還沒登入、記憶體不足。請到「30家用」手動叫醒它們。\n已接回：甲、乙\n完成時間：${hhmm}`)
  assert.doesNotMatch(b, /終端服務/)
  await call(1, 0, ['戊'], { cause: 'reboot', reasons: ['launch'], at: AT })
  assert.equal((await last()).body, `30家用重開機了，0 位夥伴已接回，1 位沒有：戊\n原因：開不起來。請到「30家用」手動叫醒它們。\n完成時間：${hhmm}`)
})

test('實跑：格式不合的欄位丟掉、照收：未知原因、接回名單人數對不上、未知的失敗種類、時間離譜', { skip }, async () => {
  const { call, last } = await boot()
  await call(2, 1, ['乙'], { cause: '亂寫', names: ['甲'], at: AT })
  assert.equal((await last()).body, '30家用：終端服務中斷，部分夥伴還沒接回\n斷了 2 位，已接回 1 位。還沒接回：乙。請到「30家用」手動叫醒它們。')
  const before = Date.now()
  await call(2, 1, ['乙'], { cause: 'reboot', names: ['甲', '多一位'], reasons: ['<script>', '含原因全文的一長串'], at: '2001-01-01T00:00:00Z' })
  const after = Date.now()
  const b = (await last()).body
  assert.doesNotMatch(b, /已接回：/)
  assert.doesNotMatch(b, /script|全文/)
  assert.match(b, /原因：開不起來/)
  assert.ok([before, after].some(t => b.endsWith(`完成時間：${taipeiClock(t)}`)), b)
})

test('實跑：名字清過、超過 8 位寫等共 N 位；人數對不上仍回 bad_request', { skip }, async () => {
  const { call, last } = await boot()
  const ten = Array.from({ length: 10 }, (_, i) => `夥伴${i}`)
  await call(10, 10, [], { cause: 'reboot', names: ten, at: AT })
  assert.match((await last()).body, /已接回：夥伴0、夥伴1、夥伴2、夥伴3、夥伴4、夥伴5、夥伴6、夥伴7等共 10 位/)
  assert.equal((await call(3, 2, [], { cause: 'reboot' })).error, 'bad_request')
})

test('實跑：回復檔換回舊簽章，四個參數的呼叫照舊可用，新簽章不見了', { skip }, async () => {
  const { old, call, last, count } = await boot({ down: true })
  assert.equal(await count(), 1)
  assert.equal((await old(1, 1, [])).notify, 'sent')
  assert.match((await last()).body, /終端服務中斷，夥伴已全部接回/)
  await assert.rejects(() => call(1, 1, [], { cause: 'reboot' }))
})

test('實跑：名字夾換行、跳格、控制字元時，通知內文不留這些字元，名字仍在', { skip }, async () => {
  const { call, last, q } = await boot()
  const dirty = (k) => `${k}\n\r\t\u0001\u001f\u007f\u0085尾`
  const bad = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/
  await call(4, 2, [dirty('丙'), '\n丁\r\n'], { cause: 'reboot', names: [dirty('甲'), '\t乙\t'], reasons: ['login'], at: AT })
  const b = (await last()).body
  assert.doesNotMatch(b, bad)
  assert.equal(b.split('\n').length, 4)
  for (const n of ['丙', '丁', '甲', '乙']) assert.ok(b.includes(n), n)
  assert.equal((await q('select count(*)::int c from relay.sent'))[0].c, 1)
  await call(2, 1, [dirty('戊')], {})
  const o = (await last()).body
  assert.doesNotMatch(o, bad)
  assert.equal(o.split('\n').length, 2)
  assert.ok(o.includes('戊'))
})

test('實跑：不是擁有者就不發通知、不寫入通知', { skip }, async () => {
  const { call, old, q } = await boot({ owns: false })
  assert.equal((await call(2, 2, [], { cause: 'reboot', names: ['甲', '乙'], at: AT })).notify, 'skipped')
  assert.equal((await old(3, 2, ['丙'])).notify, 'skipped')
  assert.equal((await q('select count(*)::int c from relay.sent'))[0].c, 0)
})

closeAtEnd()
