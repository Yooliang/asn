import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261231010000_partner_crash_notice.sql'
const read = (dir, f) => fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const mig = read('migrations', F)
const down = read('rollback', F.replace('.sql', '_down.sql'))
const oldDown = read('migrations', '20261124100000_unnamed_device_label.sql')
const oldResume = read('migrations', '20261217200000_resume_notice_renamed.sql')
const fnOf = (sql, name) => {
  const s = sql.indexOf(`create or replace function public.${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', s)).replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ')
}

test('靜態：舊簽章先丟掉、只給 service_role、不開新種類、不動資料表；回復檔兩支都換回上一版', () => {
  assert.ok(mig.includes('drop function if exists public.asn_relay_mux_down_notice(text, integer, boolean);'))
  assert.ok(mig.includes('revoke all on function public.asn_relay_mux_down_notice(text, integer, boolean, text[]) from public, anon, authenticated;'))
  assert.ok(mig.includes('grant execute on function public.asn_relay_mux_down_notice(text, integer, boolean, text[]) to service_role;'))
  assert.equal(mig.match(/asn_relay_send_notice\(p_node, 'mux_down', v_body, 6, interval '1 hour'\)/g).length, 2)
  assert.doesNotMatch(mig, /create table|alter table|create policy|truncate|grant [^;]*to (anon|authenticated|public)/i)
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m) }
  assert.ok(down.includes('drop function if exists public.asn_relay_mux_down_notice(text, integer, boolean, text[]);'))
  assert.equal(fnOf(down, 'asn_relay_mux_down_notice'), fnOf(oldDown, 'asn_relay_mux_down_notice'))
  assert.equal(fnOf(down, 'asn_relay_mux_resume_notice'), fnOf(oldResume, 'asn_relay_mux_resume_notice'))
})

test('靜態：relay 有名字才多帶 p_names，沒有就跟以前一樣三個參數', () => {
  const src = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  assert.ok(src.includes('p_resumed: p.resumed, ...(p.names ? { p_names: p.names } : {}) }'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot(keep = false) {
  const db = track(new PGlite())
  if (keep) keepUntilEnd(db)
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(n serial, topic text, body text);
    create function relay.device_label(p text) returns text language sql as $$ select '未命名裝置' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval) returns jsonb language plpgsql as $$
      begin insert into relay.sent(topic, body) values (p_topic, p_body); return jsonb_build_object('notify', 'sent', 'bell_topics', '[]'::jsonb); end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '工作機', 'aaaaaaaa-0000-0000-0000-00000000000a');`)
  const old = sql => sql.slice(sql.indexOf('create or replace function public.asn_relay_mux_'))
  await db.exec(`${old(oldDown).split('-- asn_relay_mux_blind_notice')[0]}\n${old(oldResume).replace(/\ncommit;[\s\S]*/, '')}`)
  if (keep) await db.exec(mig)
  const said = async (sql, args) => {
    const r = (await db.query(`select ${sql} r`, args)).rows[0].r
    if (r.error) return r.error
    const { topic, body } = (await db.query('select topic, body from relay.sent order by n desc limit 1')).rows[0]
    assert.equal(topic, 'mux_down')
    return body
  }
  return {
    db,
    down: (names, resumed, count = names.length) => said('public.asn_relay_mux_down_notice(p_node => $1, p_count => $2, p_resumed => $3, p_names => $4::text[])', ['H', count, resumed, names]),
    plain: (count, resumed) => said('public.asn_relay_mux_down_notice(p_node => $1, p_count => $2, p_resumed => $3)', ['H', count, resumed]),
    resumed: (ok, failed, cause = 'crash') => said('public.asn_relay_mux_resume_notice(p_node => $1, p_count => $2, p_resumed => $3, p_failed => $4::text[], p_cause => $5, p_resumed_names => $6::text[])', ['H', ok.length + failed.length, ok.length, failed, cause, ok]),
  }
}

let shared
const env = () => (shared ??= boot(true))

test('實跑：夥伴自己當掉時講是哪幾位、不提終端服務；沒接回的講為什麼、去哪裡叫醒', { skip }, async () => {
  const { down: say } = await env()
  assert.equal(await say(['電子發票'], true), '工作機：1 位夥伴的程式意外關閉了\n是電子發票。ASN 正在自動接回。')
  assert.equal(await say(['asn真', 'asn雯'], false), '工作機：2 位夥伴的程式又意外關閉了\n是asn真、asn雯。十分鐘內剛接回過，這次沒有自動接回，請到「工作機」手動叫醒它們。')
  const ten = Array.from({ length: 10 }, (_, i) => `夥伴${i + 1}`)
  assert.match(await say(ten, true), /夥伴7、夥伴8等共 10 位。/)
  assert.equal(await say(['壞\n字', ''], true), '工作機：2 位夥伴的程式意外關閉了\n是壞字。ASN 正在自動接回。')
  assert.equal(await say(['', ' '], true), '工作機：2 位夥伴的程式意外關閉了\nASN 正在自動接回。', '名字全壞也不能寫成終端服務中斷')
})

test('實跑：舊版電腦不帶名字，照舊寫終端服務中斷；名字和人數對不上不寄；服務裡沒有夥伴也照舊', { skip }, async () => {
  const { plain, down: say } = await env()
  assert.equal(await plain(2, true), '工作機：終端服務中斷了\n2 位夥伴受影響，ASN 正在自動接回。')
  assert.equal(await plain(2, false), '工作機：終端服務短時間內又中斷了\n2 位夥伴受影響。這次沒有自動接回，請到「工作機」看一下。')
  assert.equal(await say(['甲'], true, 2), 'bad_request')
  assert.equal(await say([], true, 0), 'bad_request')
  assert.match(await plain(0, false), /^工作機：這台的終端服務停了\n/)
  assert.equal(await say(['甲'], true, 101), 'bad_request')
})

test('實跑：接回結果三種，都講是程式意外關閉；終端服務中斷和重開機的句子不變', { skip }, async () => {
  const { resumed } = await env()
  assert.equal(await resumed(['甲', '乙'], []), '工作機：夥伴接回來了\n2 位夥伴的程式意外關閉了，已接回 2 位：甲、乙。')
  assert.equal(await resumed(['甲'], ['乙', '丙']), '工作機：部分夥伴沒有接回\n3 位夥伴的程式意外關閉了，已接回 1 位：甲。沒接回：乙、丙。請到「工作機」手動叫醒它們。')
  assert.equal(await resumed([], ['乙']), '工作機：夥伴沒有接回\n1 位夥伴的程式意外關閉了。沒接回：乙。請到「工作機」手動叫醒它們。')
  assert.equal(await resumed(['甲'], ['乙'], null), '工作機：終端服務中斷，部分夥伴還沒接回\n斷了 2 位，已接回 1 位。還沒接回：乙。請到「工作機」手動叫醒它們。')
  assert.match(await resumed(['甲'], [], 'reboot'), /^工作機重開機了，1 位夥伴已接回\n已接回：甲\n完成時間：/)
})

test('實跑：回復檔套完回到上一版，再套一次也過', { skip }, async () => {
  const e = await boot()
  await e.db.exec(mig)
  await e.db.exec(down)
  assert.match(await e.resumed(['甲'], []), /終端服務中斷，夥伴已全部接回/)
  assert.match(await e.plain(1, true), /終端服務中斷了/)
  await e.db.exec(mig)
  assert.match(await e.down(['甲'], true), /程式意外關閉了/)
})

closeAtEnd()
