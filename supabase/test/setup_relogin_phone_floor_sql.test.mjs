import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MIG, GATE, GATE_DOWN, GATE_FILE, GATE_DOWN_FILE, MIG_FILE, grab, code, skip, boot, ready, U1, RID, SIG, bodyV2 } from './_setup_phone_boot.mjs'

closeAtEnd()

const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const FN = 'create or replace function relay.setup_relogin_phone_version_ok('
const REVOKE = 'revoke all on function relay.setup_relogin_phone_version_ok(text) from public, anon, authenticated;'
const okOf = async (h, v) => (await h.q('select relay.setup_relogin_phone_version_ok($1) r', [v]))[0].r

test('靜態：新檔編號在最新之後、版本號沒撞、單一交易、只換一支函式、沒有註釋', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261212130000_')).length, 1)
  assert.ok(files.indexOf(GATE_FILE) > files.indexOf('20261212120000_node_kind_cloud.sql'))
  assert.ok(files.indexOf(GATE_FILE) > files.indexOf(MIG_FILE))
  assert.ok(fs.existsSync(new URL(`../rollback/${GATE_DOWN_FILE}`, import.meta.url)))
  for (const f of [GATE, GATE_DOWN]) {
    assert.equal(code(f), f)
    assert.equal((f.match(/^begin;$/gm) ?? []).length, 1)
    assert.equal((f.match(/^commit;$/gm) ?? []).length, 1)
    assert.equal((f.match(/create or replace function/gi) ?? []).length, 1)
    assert.ok(f.includes(REVOKE))
    assert.doesNotMatch(f, /\bgrant\b|\balter\b|\bdrop\b|\bcreate table\b/i)
  }
})

test('靜態：新版函式與原檔逐字相同，只差下限陣列；回復檔逐字等於原檔的函式', () => {
  const orig = grab(MIG, FN)
  const now = grab(GATE, FN)
  const down = grab(GATE_DOWN, FN)
  assert.equal(orig.split('array[9999, 0, 0]').length, 2)
  assert.equal(now, orig.replace('array[9999, 0, 0]', 'array[0, 3, 20]'))
  assert.equal(squash(down), squash(orig))
  assert.equal(down, orig)
  assert.notEqual(now, orig)
  assert.equal(now.replace('array[0, 3, 20]', 'array[9999, 0, 0]'), down)
})

test('實跑：新下限 0.3.20——0.3.19 不收、0.3.20 與以上收、尾綴只看數字前綴、亂字串與空值不收', { skip }, async () => {
  const h = await boot('gate')
  const accepted = ['0.3.20', '0.3.21', '0.3.200', '0.4.0', '0.10.0', '1.0.0', '9999.0.0', '0.3.20-rc1', '0.3.20+build', '0.3.20.1']
  const rejected = ['0.3.19', '0.3.2', '0.3.0', '0.2.99', '0.2.40', '0.0.0', '0.3.19-rc1', '0.3.19.99', '', 'x', '0.3', '0.3.', 'v0.3.20', ' 0.3.20', '-1.0.0', '0.3.1000000', '12345.0.0']
  for (const v of accepted) assert.equal(await okOf(h, v), true, v)
  for (const v of rejected) assert.equal(await okOf(h, v), false, v)
  assert.equal((await h.q('select relay.setup_relogin_phone_version_ok(null) r'))[0].r, false)
})

test('實跑：下限放寬到 0.3.20 之後，新模式的請求在 0.3.20 的電腦上走得通、0.3.19 仍是 asn_outdated', { skip }, async () => {
  const low = await ready('gate', { version: '0.3.19' })
  assert.deepEqual(await low.req({ payload: bodyV2() }), { error: 'asn_outdated' })
  assert.equal((await low.q('select count(*)::int n from relay.setup_requests'))[0].n, 0)
  const top = await ready('gate', { version: '0.3.20' })
  assert.deepEqual(await top.req({ payload: bodyV2() }), { ok: true, already: false, state: 'pending' })
  assert.deepEqual(await top.poll('PC', '0.3.19'), { requested: false })
  assert.equal((await top.q('select status from relay.setup_requests'))[0].status, 'pending')
  const p = await top.poll('PC', '0.3.20')
  assert.equal(p.requested, true)
  assert.equal(p.mode, 'relogin_phone')
  assert.equal(p.rid, RID)
  assert.equal(p.sig, SIG)
  assert.equal(p.requested_by, U1)
})

test('實跑：沒有能力回報的 0.3.20 電腦仍被擋；舊模式對 0.3.20 以下的電腦不變', { skip }, async () => {
  const h = await ready('gate', { version: '0.3.20', caps: null })
  assert.deepEqual(await h.req({ payload: bodyV2() }), { error: 'asn_outdated' })
  const old = await ready('gate', { version: '0.3.19' })
  assert.deepEqual(await old.req({ mode: 'install', payload: null, sig: null, p_node: null }), { ok: true, already: false, state: 'pending' })
})

test('實跑：回復檔——函式換回 9999 下限、0.3.20 又不收；其餘新模式的東西不動；可重跑', { skip }, async () => {
  const h = await boot('gatedown')
  for (const v of ['0.3.20', '0.4.0', '9998.9.9', '0.2.99', 'x']) assert.equal(await okOf(h, v), false, v)
  assert.equal(await okOf(h, '9999.0.0'), true)
  await h.db.exec(GATE_DOWN)
  assert.equal(await okOf(h, '0.3.20'), false)
  assert.equal((await h.q("select count(*)::int n from pg_constraint where conname = 'setup_requests_mode_check'"))[0].n, 1)
  const up = await boot('gate')
  await up.db.exec(GATE)
  assert.equal(await okOf(up, '0.3.20'), true)
})

test('實跑：權限與原檔相同——網頁、匿名、登入者都不能呼叫', { skip }, async () => {
  const h = await boot('gate')
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(async () => {
      await h.db.exec(`set role ${role}; select relay.setup_relogin_phone_version_ok('0.3.20');`)
    })
    await h.db.exec('reset role')
  }
})

const MUTANTS = [
  ['下限改成 0.3.19', s => s.replace('array[0, 3, 20]', 'array[0, 3, 19]')],
  ['下限改回 9999', s => s.replace('array[0, 3, 20]', 'array[9999, 0, 0]')],
  ['下限改成 0.4.0', s => s.replace('array[0, 3, 20]', 'array[0, 4, 0]')],
  ['比較改成大於', s => s.replace(">= array[0, 3, 20]", '> array[0, 3, 20]')],
  ['不管版本一律收', s => s.replace('>= array[0, 3, 20]', '>= array[0, 0, 0]')],
]

test('實跑：變異——下限改 0.3.19、改回 9999、改 0.4.0、比較改大於、一律收，邊界測試都會紅', { skip }, async () => {
  for (const [name, f] of MUTANTS) {
    const h = await boot('mig')
    const mutated = f(GATE)
    assert.notEqual(mutated, GATE, name)
    await h.db.exec(mutated)
    const got = []
    for (const [v, want] of [['0.3.19', false], ['0.3.20', true], ['0.4.0', true], ['x', false], ['0.2.1', false]]) got.push(await okOf(h, v) === want)
    assert.ok(got.includes(false), `${name}：邊界測試要紅`)
  }
})
