// #2498 PR-2 migration 20261128100000_roster_drop_bad_entry.sql：名單裡有一筆不合規則，只丟那一筆、其餘照收，回應多列 dropped（字串陣列＝被丟掉的名字，最多 20 筆、每筆 80 字；沒丟就不帶這個鍵）。
// 1. 靜態：驗的規則一個字沒改（60／20／80 與四種檢查都還在）；授權屬性不動；回復腳本是上一版（20261117200000）原文；舊版用戶端只讀 ok／count（守門）。
// 2. 實跑（pglite；沒裝略過）：一筆超長＋兩筆正常 → 兩筆寫進去、dropped 列出那一筆、整體成功；全部正常 → 回應與改之前逐字相同（沒有 dropped）；
//    全部不合規 → 回成功、不動現有名單（count 0、changed false）、dropped 列全部；舊 A、B 新傳 A 與超長 B → 只剩 A；dropped 截斷與上限；回復腳本換回舊行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../supabase/migrations/20261128100000_roster_drop_bad_entry.sql')
const down = read('../supabase/sql/rollback/20261128100000_roster_drop_bad_entry_down.sql')
const prev = read('../supabase/migrations/20261117200000_roster_elevated.sql')

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', sql.toLowerCase().indexOf('as $function$', i))
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const norm = s => s.replace(/\s+/g, ' ').trim()

test('靜態：只換 asn_relay_roster 一個函式；不動資料表、不改授權；屬性（security definer、search_path）與上一版相同', () => {
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|grant |revoke /i)
  assert.match(c, /^begin;$/m)
  assert.match(c, /^commit;$/m)
  const head = f => fnOf(f, 'asn_relay_roster').split('AS $function$')[0]
  assert.equal(norm(head(mig)), norm(head(prev)))
})

test('靜態：驗的規則沒放寬——名單層級（陣列、100 筆）不變，每筆的四種檢查（物件、name 字串 1～60、status 20、cwd_label 80）都還在', () => {
  const f = fnOf(mig, 'asn_relay_roster')
  assert.ok(f.includes("jsonb_typeof(p_agents) <> 'array' or jsonb_array_length(p_agents) > 100"))
  assert.ok(f.includes("jsonb_typeof(a.v) <> 'object'"))
  assert.ok(f.includes("jsonb_typeof(a.v->'name') is distinct from 'string'"))
  assert.ok(f.includes("char_length(a.v->>'name') = 0"))
  assert.ok(f.includes("char_length(a.v->>'name') > 60"))
  assert.ok(f.includes("char_length(coalesce(a.v->>'status', '')) > 20"))
  assert.ok(f.includes("char_length(coalesce(a.v->>'cwd_label', '')) > 80"))
})

test('靜態：回復腳本的函式與上一版（20261117200000）原文逐字相同', () => {
  assert.equal(norm(fnOf(down, 'asn_relay_roster')), norm(fnOf(prev, 'asn_relay_roster')))
  assert.match(code(down), /^begin;$/m)
  assert.match(code(down), /^commit;$/m)
})

test('守門：舊版用戶端不讀名單回應的欄位，後台多一個 dropped 不會讓它壞（Node 機器橋兩處、電腦端 Rust 一處）', () => {
  // Node 機器橋：api('roster', …) 是單獨一句 await，回傳值不接收、不讀
  for (const f of ['../relay/machine/bridge.mjs', '../relay/machine/bridge-aegis.mjs']) {
    const lines = read(f).split('\n').filter(l => /api\('roster'/.test(l))
    assert.ok(lines.length >= 1, f)
    for (const l of lines) assert.match(l.trim(), /^await api\('roster'/, `${f} 有人接收名單回應：${l.trim()}`)
  }
  // 電腦端：api.call("roster", …) 成功分支是 Ok(_)，不解析內容
  const rs = read('../relay/asn/src-tauri/src/inbox_mode.rs')
  const i = rs.indexOf('api.call("roster"')
  assert.ok(i >= 0)
  assert.match(rs.slice(i, i + 200), /^api\.call\("roster", Some\(body\)\)\.await \{\s*Ok\(_\) =>/)
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()

async function boot(apply = true) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', can_invite boolean default false, can_roster boolean default true,
      roster_bell_at timestamptz, bell_topic text, last_seen_at timestamptz default now());
    create table relay.partners(partner_id text primary key, node text references relay.nodes(id), current_name text, last_active_at timestamptz);
    create table relay.roster(node text, name text, status text, cwd_label text, engine text, detail text, context_pct smallint, mod_loaded boolean, kind text, receivable boolean,
      model text, hidden boolean, elevated boolean, seen_at timestamptz default now(), primary key (node, name));
    insert into relay.nodes(id) values ('H');`)
  await db.exec(fnOf(prev, 'asn_relay_roster')) // 改之前的定義
  if (apply) await db.exec(mig)
  return db
}
const roster = async (db, agents) => (await db.query('select public.asn_relay_roster($1, $2::jsonb) r', ['H', JSON.stringify(agents)])).rows[0].r
const names = async db => (await db.query('select name from relay.roster order by name')).rows.map(x => x.name)
const LONG = 'x'.repeat(61)

test('實跑：一筆超長名字＋兩筆正常 → 兩筆寫進去、dropped 列出那一筆、整體回成功', { skip }, async () => {
  const db = await boot()
  const r = await roster(db, [{ name: '甲', status: 'idle' }, { name: LONG }, { name: '乙' }])
  assert.equal(r.error, undefined)
  assert.equal(r.count, 2)
  assert.equal(r.changed, true)
  assert.deepEqual(await names(db), ['乙', '甲'])
  assert.deepEqual(r.dropped, [LONG])
})

test('實跑：這份名單在改之前的定義上整份被拒（拿掉修正會紅）', { skip }, async () => {
  const db = await boot(false)
  const r = await roster(db, [{ name: '甲' }, { name: LONG }, { name: '乙' }])
  assert.deepEqual(r, { error: 'bad_request' })
  assert.deepEqual(await names(db), [])
})

test('實跑：全部正常 → 回應與改之前逐字相同（只有 count／changed／bell_topics，沒有 dropped）、寫入結果相同', { skip }, async () => {
  const list = [{ name: 'A', status: 'busy', engine: 'claude', elevated: true }, { name: 'B', cwd_label: 'c' }]
  const was = await boot(false), now = await boot()
  const rw = await roster(was, list), rn = await roster(now, list)
  assert.deepEqual(rn, rw)
  assert.deepEqual(Object.keys(rn).sort(), ['bell_topics', 'changed', 'count'])
  const dump = async d => (await d.query('select name, status, cwd_label, engine, elevated from relay.roster order by name')).rows
  assert.deepEqual(await dump(now), await dump(was))
})

test('實跑：空陣列照舊是合法名單（清空），回應沒有 dropped', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A' }])
  const r = await roster(db, [])
  assert.deepEqual([r.count, r.changed, 'dropped' in r], [0, true, false])
  assert.deepEqual(await names(db), [])
})

test('實跑：各種壞法各自丟那一筆、其餘照收', { skip }, async () => {
  const db = await boot()
  const r = await roster(db, [
    { name: '好的' }, 'str', null, { status: 'x' }, { name: 5 }, { name: '' },
    { name: LONG }, { name: 'S', status: 's'.repeat(21) }, { name: 'C', cwd_label: 'c'.repeat(81) }, { name: '邊界', status: 's'.repeat(20), cwd_label: 'c'.repeat(80) },
    { name: 'y'.repeat(60) },
  ])
  assert.equal(r.count, 3)
  assert.deepEqual(new Set(await names(db)), new Set(['好的', '邊界', 'y'.repeat(60)]))
  // 每個壞法各丟一筆（名字不是字串或沒帶＝空字串；超長的截到 80 字）
  assert.deepEqual(r.dropped, ['', '', '', '5', '', LONG.slice(0, 80), 'S', 'C'])
})

test('實跑：dropped 每筆最多 80 字、最多 20 筆，不讓回應撐大；沒有第 21 筆以後', { skip }, async () => {
  const db = await boot()
  const r = await roster(db, [{ name: '好' }, { name: 'z'.repeat(100000) }, ...Array.from({ length: 29 }, (_, i) => ({ name: 'q'.repeat(100 + i) }))])
  assert.equal(r.count, 1)
  assert.equal(r.dropped.length, 20)
  assert.ok(r.dropped.every(n => n.length === 80))
  assert.ok(JSON.stringify(r).length < 2500)
})

test('實跑：全部都不合規（名單非空、一筆收不進）→ 不動現有名單，回成功 count 0／changed false／dropped 列出全部', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: '原有的' }])
  const r = await roster(db, [{ name: LONG }, { name: '' }])
  assert.deepEqual(r, { count: 0, changed: false, bell_topics: [], dropped: [LONG.slice(0, 80), ''] })
  assert.deepEqual(await names(db), ['原有的'])
})

// 兩種情況的差異釘住：部分不合規＝被丟的人消失；全部不合規＝舊名單原封不動
test('實跑：舊 A、B；上傳 A 合規＋B 不合規 → 只剩 A，dropped=[B]', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A' }, { name: 'B' }])
  const r = await roster(db, [{ name: 'A' }, { name: 'B'.repeat(61) }])
  assert.deepEqual(await names(db), ['A'])
  assert.deepEqual(r.dropped, ['B'.repeat(61)])
})

test('實跑：舊 A、B；上傳 B、C 都不合規 → A、B 原封不動，dropped=[B, C]，count 0，changed false', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A', status: 'busy' }, { name: 'B' }])
  const before = (await db.query('select * from relay.roster order by name')).rows
  const r = await roster(db, [{ name: 'B'.repeat(61) }, { name: 'C'.repeat(61) }])
  assert.deepEqual(await names(db), ['A', 'B'])
  assert.deepEqual((await db.query('select * from relay.roster order by name')).rows, before)
  assert.deepEqual([r.count, r.changed, r.bell_topics], [0, false, []])
  assert.deepEqual(r.dropped, ['B'.repeat(61).slice(0, 80), 'C'.repeat(61).slice(0, 80)])
})

// asn真 要求釘住：這支函式本來就是先刪整份名單再重寫，被丟掉那一筆對應的夥伴會從名單消失
test('實跑：舊名單有 A、B，新上傳 A（合規）和 B（名字超長）→ 名單只剩 A，B 出現在 dropped', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A' }, { name: 'B' }])
  assert.deepEqual(await names(db), ['A', 'B'])
  const r = await roster(db, [{ name: 'A' }, { name: 'B'.repeat(61) }])
  assert.deepEqual(await names(db), ['A'])
  assert.deepEqual(r.dropped, ['B'.repeat(61)])
  assert.equal(r.count, 1)
})

test('實跑：名單層級的檢查照舊——不是陣列、超過 100 筆整份 bad_request；節點沒權限照舊 forbidden', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await roster(db, { name: 'A' }), { error: 'bad_request' })
  assert.deepEqual(await roster(db, Array.from({ length: 101 }, (_, i) => ({ name: 'n' + i }))), { error: 'bad_request' })
  await db.exec(`update relay.nodes set can_roster = false, can_invite = false`)
  assert.deepEqual(await roster(db, [{ name: 'A' }]), { error: 'forbidden' })
})

test('實跑：回復腳本把函式換回舊行為（有壞的一筆整份被拒）', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.deepEqual(await roster(db, [{ name: '甲' }, { name: LONG }]), { error: 'bad_request' })
})
