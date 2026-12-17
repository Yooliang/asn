import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261217200000_resume_notice_renamed.sql'
const PREV = '20261215060000_reboot_resume_notice.sql'
const BASE = '20261124100000_unnamed_device_label.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = (dir, f) => rd(fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8'))
const mig = read('migrations', F)
const down = read('rollback', F.replace('.sql', '_down.sql'))
const prev = read('migrations', PREV)
const base = read('migrations', BASE)
const noComment = s => s.replace(/^\s*--.*$/gm, '')
const squash = s => s.replace(/\s+/g, ' ').trim()
const fnOf = (sql) => {
  const s = sql.indexOf('create or replace function public.asn_relay_mux_resume_notice(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const OLD_SIG = 'text, integer, integer, text[], text, text[], text[], timestamptz'
const NEW_SIG = `${OLD_SIG}, text[]`
const BASE_SIG = 'text, integer, integer, text[]'

test('靜態：舊簽章先丟掉、新簽章只給 service_role、不開新種類、不動資料表、回復檔換回上一版本體', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261217200000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf(PREV))
  assert.ok(mig.includes(`drop function if exists public.asn_relay_mux_resume_notice(${OLD_SIG});`))
  assert.ok(mig.includes(`revoke all on function public.asn_relay_mux_resume_notice(${NEW_SIG}) from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.asn_relay_mux_resume_notice(${NEW_SIG}) to service_role;`))
  assert.match(fnOf(mig), /security definer\n set search_path to ''/)
  assert.match(mig, /asn_relay_send_notice\(p_node, 'mux_down', v_body, 6, interval '1 hour'\)/)
  assert.doesNotMatch(mig, /create table|alter table|create policy|truncate/i)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m) }
  assert.ok(down.includes(`drop function if exists public.asn_relay_mux_resume_notice(${NEW_SIG});`))
  assert.ok(down.includes(`grant execute on function public.asn_relay_mux_resume_notice(${OLD_SIG}) to service_role;`))
  assert.equal(squash(fnOf(down)), squash(noComment(fnOf(prev))), '回復檔本體＝上一版')
})

test('靜態：雲端通知那句與電腦版接回結果用同一種講法（兩邊一起改）', () => {
  const ui = fs.readFileSync(new URL('../../app/ui/lib/launch/auto-resume.mjs', import.meta.url), 'utf8')
  const rule = fs.readFileSync(new URL('../../app/ui/lib/mobile/mobile-launch.mjs', import.meta.url), 'utf8')
  for (const part of ['位的名字原本不合 ASN 的命名規則，接回時已改回「', '」、「', '，還有 ', ' 位', '。要換名字，請到那個視窗改名：']) {
    assert.ok(ui.includes(part), `電腦版缺：${part}`)
    assert.ok(mig.includes(part), `後台缺：${part}`)
  }
  assert.ok(rule.includes('名字只能用英數、連字號、中文，1～${PARTNER_NAME_MAX} 字，不能以連字號開頭'))
  assert.ok(mig.includes('名字只能用英數、連字號、中文，1～60 字，不能以連字號開頭。'))
  assert.match(ui, /const MAX_LISTED = 10/)
  assert.ok(mig.includes('v_renamed[1:10]'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'
const RULE = '名字只能用英數、連字號、中文，1～60 字，不能以連字號開頭。'

async function boot({ undo = false, keep = false } = {}) {
  const db = track(new PGlite())
  if (keep) keepUntilEnd(db)
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(node text, topic text, body text);
    create function relay.device_label(p text) returns text language sql as $$ select '電腦（' || p || '）' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval) returns jsonb language plpgsql as $$
      begin insert into relay.sent values (p_node, p_topic, p_body); return jsonb_build_object('notify', 'sent', 'bell_topics', '[]'::jsonb); end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '30家用', '${A}');`)
  await db.exec(fnOf(base) + `\nrevoke all on function public.asn_relay_mux_resume_notice(${BASE_SIG}) from public, anon, authenticated;\ngrant execute on function public.asn_relay_mux_resume_notice(${BASE_SIG}) to service_role;`)
  await db.exec(prev)
  await db.exec(mig)
  if (undo) await db.exec(down)
  const q = async (t, a) => (await db.query(t, a)).rows
  const call = async (n, r, f, extra = {}) => (await q(
    'select public.asn_relay_mux_resume_notice(p_node => $1, p_count => $2, p_resumed => $3, p_failed => $4::text[], p_cause => $5, p_resumed_names => $6::text[], p_reasons => $7::text[], p_at => $8::timestamptz, p_renamed => $9::text[]) r',
    ['H', n, r, f, extra.cause ?? null, extra.names ?? null, extra.reasons ?? null, extra.at ?? null, extra.renamed ?? null]))[0].r
  const callOld = async (n, r, f, extra = {}) => (await q(
    'select public.asn_relay_mux_resume_notice(p_node => $1, p_count => $2, p_resumed => $3, p_failed => $4::text[], p_cause => $5, p_resumed_names => $6::text[]) r',
    ['H', n, r, f, extra.cause ?? null, extra.names ?? null]))[0].r
  const last = async () => (await q('select topic, body from relay.sent order by ctid desc limit 1'))[0]
  const count = async () => (await q('select count(*)::int c from pg_proc where proname = $1', ['asn_relay_mux_resume_notice']))[0].c
  return { call, callOld, last, count }
}

let sharedDb
const shared = () => (sharedDb ??= boot({ keep: true }))
const AT = new Date().toISOString()
const hhmm = new Date(AT).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false })

test('實跑：終端服務中斷接回，有被改回的名字就多一句，講法與電腦版接回結果相同', { skip }, async () => {
  const { call, last } = await shared()
  await call(3, 3, [], { renamed: ['乙', '丙'] })
  assert.equal((await last()).body, `30家用：終端服務中斷，夥伴已全部接回\n斷了 3 位，已接回 3 位。\n其中 2 位的名字原本不合 ASN 的命名規則，接回時已改回「乙」、「丙」。要換名字，請到那個視窗改名：${RULE}`)
})

test('實跑：沒有被改回的名字（沒帶、空陣列、全是空字串）內文和以前完全相同', { skip }, async () => {
  const { call, callOld, last } = await shared()
  await callOld(3, 3, [])
  const plain = (await last()).body
  for (const renamed of [null, [], ['', '  ']]) {
    await call(3, 3, [], { renamed })
    assert.equal((await last()).body, plain)
  }
  assert.doesNotMatch(plain, /命名規則/)
})

test('實跑：整台重開機接回，那句放在完成時間前面', { skip }, async () => {
  const { call, last } = await shared()
  await call(2, 2, [], { cause: 'reboot', names: ['甲', '乙'], at: AT, renamed: ['乙'] })
  assert.equal((await last()).body, `30家用重開機了，2 位夥伴已接回\n已接回：甲、乙\n其中 1 位的名字原本不合 ASN 的命名規則，接回時已改回「乙」。要換名字，請到那個視窗改名：${RULE}\n完成時間：${hhmm}`)
})

test('實跑：名字清過、重複只算一位、超過 10 位寫還有幾位、夾控制字元不留', { skip }, async () => {
  const { call, last } = await shared()
  const names = Array.from({ length: 12 }, (_, i) => `夥伴${i}`)
  await call(12, 12, [], { renamed: [...names, '夥伴0', '\n夥伴1\t'] })
  const b = (await last()).body
  assert.match(b, /其中 12 位的名字原本不合 ASN 的命名規則，接回時已改回「夥伴0」、「夥伴1」、「夥伴2」、「夥伴3」、「夥伴4」、「夥伴5」、「夥伴6」、「夥伴7」、「夥伴8」、「夥伴9」，還有 2 位。/)
  await call(2, 2, [], { renamed: ['乙\n\r\t\u0001尾'] })
  const c = (await last()).body
  assert.doesNotMatch(c, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/)
  assert.equal(c.split('\n').length, 3)
})

test('實跑：舊電腦端不帶新參數照常可用；回復檔換回舊簽章後新參數不見', { skip }, async () => {
  const { callOld, call, last, count } = await boot()
  assert.equal(await count(), 1, '只剩一個同名函式')
  assert.equal((await callOld(1, 1, [])).notify, 'sent')
  assert.match((await last()).body, /夥伴已全部接回/)
  const undone = await boot({ undo: true })
  assert.equal(await undone.count(), 1)
  assert.equal((await undone.callOld(1, 1, [])).notify, 'sent')
  await assert.rejects(() => undone.call(1, 1, [], { renamed: ['乙'] }))
})
closeAtEnd()
