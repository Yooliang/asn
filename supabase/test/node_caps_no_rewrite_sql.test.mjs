import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MIG, MIG_FILE, rd, grab, code, skip, boot, ready, U1 } from './_setup_phone_boot.mjs'

closeAtEnd()

const NEW_FILE = '20261212234600_node_caps_no_rewrite.sql'
const NEW_DOWN_FILE = '20261212234600_node_caps_no_rewrite_down.sql'
const NEW = rd(`migrations/${NEW_FILE}`)
const NEW_DOWN = rd(`rollback/${NEW_DOWN_FILE}`)

const FNS = {
  fresh: { start: 'create or replace function relay.node_cap_fresh(', tail: ['revoke all on function relay.node_cap_fresh(text, text) from public, anon, authenticated;'] },
  set: { start: 'create or replace function public.asn_relay_set_node_caps(', tail: ['revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;', 'grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;'] },
  launchers: { start: 'create or replace function public.asn_relay_launchers(', tail: ['revoke all on function public.asn_relay_launchers(text, uuid[], uuid) from public, anon, authenticated;', 'grant execute on function public.asn_relay_launchers(text, uuid[], uuid) to service_role;'] },
}
const PRESENCE_LIVE = 'exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())'
const EDITS = {
  fresh: [["    select n.caps_at > now() - relay.online_window()\n", `    select n.caps_at > now() - relay.online_window() * 4\n       and ${PRESENCE_LIVE}\n`]],
  set: [
    ["  update relay.nodes set caps = p_caps, caps_at = now() where id = p_node and status = 'active';\n",
      "  update relay.nodes set caps = p_caps, caps_at = now()\n    where id = p_node and status = 'active'\n      and (caps is distinct from p_caps or caps_at is null or caps_at <= now() - relay.online_window() * 3);\n"],
    ['  if v_n = 0 then\n', "  if v_n = 0 and not exists (select 1 from relay.nodes where id = p_node and status = 'active') then\n"],
  ],
  launchers: [["      'caps', case when n.caps_at > now() - relay.online_window() then n.caps end,\n",
    `      'caps', case when n.caps_at > now() - relay.online_window() * 4\n                    and ${PRESENCE_LIVE} then n.caps end,\n`]],
}
const once = (s, a, b) => {
  assert.equal(s.split(a).length, 2, `只出現一次：${a}`)
  return s.replace(a, () => b)
}
const applyEdits = (text, edits) => edits.reduce((t, [a, b]) => once(t, a, b), text)

const xmin = async h => (await h.q("select xmin::text x from relay.nodes where id = 'PC'"))[0].x
const setCaps = (h, caps = { login_phone: 1 }) => h.call('asn_relay_set_node_caps', ['PC', caps])
const fresh = async (h, node = 'PC') => (await h.q("select relay.node_cap_fresh($1, 'login_phone') r", [node]))[0].r
const ageCaps = (h, minutes) => h.db.query(`update relay.nodes set caps_at = now() - interval '${minutes} minutes' where id = 'PC'`)
const agePresence = (h, minutes) => h.db.query(`update relay.asn_presence set updated_at = now() - interval '${minutes} minutes' where node = 'PC'`)
const launcherCaps = async h => {
  await h.db.query("update relay.nodes set platform = 'linux' where id = 'PC'")
  const r = (await h.q('select public.asn_relay_launchers($1, null, $2) r', ['PH', U1]))[0].r
  return r.machines.find(m => m.node === 'PC').caps
}
const withNew = async (o = {}) => {
  const h = await ready('mig', o)
  await h.db.exec(NEW)
  return h
}

async function minuteLoop(h, minutes) {
  let writes = 0
  let stale = 0
  for (let i = 0; i < minutes; i++) {
    await h.db.query("update relay.nodes set caps_at = caps_at - interval '1 minute' where id = 'PC'")
    await h.db.query("update relay.asn_presence set updated_at = now() where node = 'PC'")
    const before = await xmin(h)
    assert.deepEqual(await setCaps(h), { ok: true })
    if ((await xmin(h)) !== before) writes++
    if (!(await fresh(h))) stale++
  }
  return { writes, stale }
}

test('靜態：新檔編號在 #3459 與今天最新的之後、版本號沒撞、單一交易、沒有註釋、附回復檔', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261212234600_')).length, 1)
  assert.ok(files.indexOf(NEW_FILE) > files.indexOf(MIG_FILE))
  assert.ok(files.indexOf(NEW_FILE) > files.indexOf('20261212160000_node_kind_only.sql'))
  assert.ok(fs.existsSync(new URL(`../rollback/${NEW_DOWN_FILE}`, import.meta.url)))
  for (const f of [NEW, NEW_DOWN]) {
    assert.equal(code(f), f)
    assert.equal((f.match(/^begin;$/gm) ?? []).length, 1)
    assert.equal((f.match(/^commit;$/gm) ?? []).length, 1)
    assert.equal((f.match(/create or replace function/gi) ?? []).length, 3)
    assert.doesNotMatch(f, /\balter\b|\bdrop\b|\bcreate table\b|\bupdate relay\.nodes set caps = null/i)
    for (const fn of Object.values(FNS)) for (const line of fn.tail) assert.ok(f.includes(line), line)
  }
})

test('靜態：回復檔的三支函式與 #3459 那版逐字相同', () => {
  for (const [name, fn] of Object.entries(FNS)) assert.equal(grab(NEW_DOWN, fn.start), grab(MIG, fn.start), name)
})

test('靜態：新版三支函式與上一版只差指定的幾處；拿掉任何一處都不再相等', () => {
  for (const [name, fn] of Object.entries(FNS)) {
    const prev = grab(MIG, fn.start)
    const now = grab(NEW, fn.start)
    assert.equal(now, applyEdits(prev, EDITS[name]), name)
    EDITS[name].forEach((_, i) => assert.notEqual(now, applyEdits(prev, EDITS[name].filter((_, j) => j !== i)), `${name} 第 ${i + 1} 處改動`))
  }
})

test('實跑：連續回報同樣的能力只寫一次，鍵的順序不同也算一樣', { skip }, async () => {
  const h = await withNew({ caps: null })
  assert.deepEqual(await setCaps(h), { ok: true })
  const first = await h.q("select caps, caps_at from relay.nodes where id = 'PC'")
  const x = await xmin(h)
  for (let i = 0; i < 5; i++) assert.deepEqual(await setCaps(h, JSON.stringify({ login_phone: 1 })), { ok: true })
  assert.equal(await xmin(h), x, '能力沒變不該再寫 relay.nodes')
  assert.deepEqual(await h.q("select caps, caps_at from relay.nodes where id = 'PC'"), first)
})

test('實跑：能力變了照寫，caps 與 caps_at 都更新', { skip }, async () => {
  const h = await withNew()
  await ageCaps(h, 2)
  const x = await xmin(h)
  assert.deepEqual(await setCaps(h, { login_phone: 2 }), { ok: true })
  assert.notEqual(await xmin(h), x)
  const row = (await h.q("select caps, caps_at > now() - interval '5 seconds' as just from relay.nodes where id = 'PC'"))[0]
  assert.deepEqual(row, { caps: { login_phone: 2 }, just: true })
})

test('實跑：能力沒變時 9 分鐘內不補寫，超過才補寫一次', { skip }, async () => {
  const h = await withNew()
  await ageCaps(h, 8)
  const x = await xmin(h)
  await setCaps(h)
  assert.equal(await xmin(h), x, '8 分鐘不補寫')
  await ageCaps(h, 10)
  await setCaps(h)
  assert.notEqual(await xmin(h), x, '10 分鐘要補寫')
  assert.equal((await h.q("select caps_at > now() - interval '5 seconds' as just from relay.nodes where id = 'PC'"))[0].just, true)
})

test('實跑：每分鐘回報一次、連續 30 分鐘，新版最多寫 4 次且一直判新鮮；上一版每分鐘都寫', { skip }, async () => {
  const now = await withNew()
  await ageCaps(now, 0)
  const a = await minuteLoop(now, 30)
  assert.ok(a.writes <= 4, `寫了 ${a.writes} 次`)
  assert.ok(a.writes >= 3, `寫了 ${a.writes} 次`)
  assert.equal(a.stale, 0)
  const prev = await ready('mig')
  const b = await minuteLoop(prev, 30)
  assert.equal(b.writes, 30)
})

test('實跑：node_cap_fresh——ASN 在線、能力沒變就算新鮮；ASN 不在線或回報停了就不新鮮', { skip }, async () => {
  const h = await withNew()
  await ageCaps(h, 8)
  assert.equal(await fresh(h), true, 'ASN 在線、能力 8 分鐘前寫的仍新鮮')
  const prev = await ready('mig')
  await ageCaps(prev, 8)
  assert.equal(await fresh(prev), false, '上一版 8 分鐘就過期')
  await ageCaps(h, 13)
  assert.equal(await fresh(h), false, '超過 12 分鐘沒補寫＝不再回報這項能力')
  await ageCaps(h, 0)
  await agePresence(h, 4)
  assert.equal(await fresh(h), false, 'ASN 的在線回報過期就不新鮮')
  await h.db.query("delete from relay.asn_presence where node = 'PC'")
  assert.equal(await fresh(h), false, 'ASN 關掉（在線那列刪掉）立刻不新鮮')
  await h.db.query("insert into relay.asn_presence(node, version) values ('PC', '9999.0.0')")
  assert.equal(await fresh(h), true)
  await h.db.query("update relay.nodes set status = 'revoked' where id = 'PC'")
  assert.equal(await fresh(h), false, '節點停用不新鮮')
  assert.equal(await fresh(h, 'NOPE'), false)
})

test('實跑：手機重新登入照新的新鮮判斷——能力 8 分鐘前寫的、ASN 在線，請求收得下；超過 12 分鐘沒補寫是 asn_outdated', { skip }, async () => {
  const h = await withNew()
  await ageCaps(h, 8)
  assert.deepEqual(await h.req(), { ok: true, already: false, state: 'pending' })
  const prev = await ready('mig')
  await ageCaps(prev, 8)
  assert.deepEqual(await prev.req(), { error: 'asn_outdated' })
  const quiet = await withNew()
  await ageCaps(quiet, 13)
  assert.deepEqual(await quiet.req(), { error: 'asn_outdated' })
})

test('實跑：電腦清單的 caps 照新的新鮮判斷', { skip }, async () => {
  const h = await withNew()
  await ageCaps(h, 8)
  assert.deepEqual(await launcherCaps(h), { login_phone: 1 })
  await ageCaps(h, 13)
  assert.equal(await launcherCaps(h), null)
  await ageCaps(h, 0)
  await agePresence(h, 4)
  assert.equal(await launcherCaps(h), null)
})

test('實跑：錯誤代碼照舊——查無節點、停用節點 not_found，格式錯 bad_request；不寫別的節點', { skip }, async () => {
  const h = await withNew()
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['NOPE', { login_phone: 1 }]), { error: 'not_found' })
  await h.db.query("insert into relay.nodes(id, status) values ('GONE', 'revoked')")
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['GONE', { login_phone: 1 }]), { error: 'not_found' })
  for (const bad of [[], 'x', { other: 1 }, { login_phone: 0 }, { login_phone: 100 }, { login_phone: '1' }]) {
    assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', JSON.stringify(bad)]), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.equal((await h.q("select caps from relay.nodes where id = 'PH'"))[0].caps, null)
})

test('實跑：套新版再套回復檔，三支函式回到 #3459 那版', { skip }, async () => {
  const defs = async h => (await h.q("select p.proname, pg_get_functiondef(p.oid) d from pg_proc p where p.proname in ('node_cap_fresh', 'asn_relay_set_node_caps', 'asn_relay_launchers') order by p.proname")).map(r => [r.proname, r.d])
  const prev = await boot('mig')
  const back = await boot('mig')
  await back.db.exec(NEW)
  const mid = await defs(back)
  await back.db.exec(NEW_DOWN)
  const before = await defs(prev)
  assert.deepEqual(await defs(back), before)
  assert.notDeepEqual(mid, before)
})
