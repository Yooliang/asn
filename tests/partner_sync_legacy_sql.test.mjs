// #2479 舊版電腦（v0.2.116 以前）的名單：{ name, engine, session_id? }，沒有 partner_id、沒有序號，ASN 自己的視窗是 { name, engine: 'asn' } 永遠沒有 session_id。
// 後台先上線時這些電腦還在用，所以整批名單沒有任何一列帶合法 partner_id 時，新函式要和上一版（20261130800000 不帶序號的做法）逐項一樣；
// 只要有任何一列帶合法 partner_id 就是新版電腦的做法（沒帶對話編號的列略過）。
// 實跑（pglite，沒裝就略過）：同一串名單分別打到「上一版的資料庫」與「新版的資料庫」，回應與最後的資料逐項對照。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, F, P, S, PC, PC2, skip, rows, sync, count } from './_partner_sync_boot.mjs'

closeAtEnd()

const LONG = '字'.repeat(61)
const w = (name, engine, s) => ({ name, engine, ...(s ? { session_id: S(s) } : {}) })
const asn = name => ({ name, engine: 'asn' })
const byName = r => Object.fromEntries(r.partners.map(p => [p.name, p.partner_id]))

// 舊版電腦會送的名單，一步一串（node 預設 PC）
const STEPS = [
  ['建夥伴：有對話的視窗與 ASN 自己的視窗（沒有對話編號）', [w('甲', 'claude', 1), asn('H-ASN')]],
  ['重送：不多建', [w('甲', 'claude', 1), asn('H-ASN')]],
  ['同一段對話改名', [w('小甲', 'claude', 1), asn('H-ASN')]],
  ['同名、換了對話（續接、清空重開）：同一位，記一次交接', [w('小甲', 'claude', 2), asn('H-ASN')]],
  ['同名、沒帶對話編號：同一位', [w('小甲', 'claude'), asn('H-ASN')]],
  ['新增一位', [w('小甲', 'claude', 2), w('乙', 'codex', 3), asn('H-ASN')]],
  ['兩位互換名字：先改的那位拿名字，原本拿著的讓出再改名', [w('乙', 'claude', 2), w('丙', 'codex', 3), asn('H-ASN')]],
  ['舊對話被接回來', [w('乙', 'claude', 1), w('丙', 'codex', 3), asn('H-ASN')]],
  ['名字壞的那一筆只丟那一筆，它的對話編號讓出現名', [w(LONG, 'claude', 1), w('丙', 'codex', 3), asn('H-ASN')]],
  ['同名兩列整組跳過', [w('同', 'claude', 6), w('同', 'codex', 7), asn('H-ASN')]],
  ['同一段對話兩列整組跳過', [w('丁', 'claude', 8), w('戊', 'codex', 8)]],
  ['沒有對話編號、新名字：建夥伴', [w('己', 'claude'), asn('H-ASN')]],
  ['ASN 自己的視窗改名：名字認不到就是新的一位', [w('己', 'claude'), asn('H-ASN2')]],
  ['別台同名：各自一位', [w('丙', 'claude', 9), asn('L-ASN')], PC2],
]

/** 把這台資料庫回的夥伴編號換成「第幾個看到的」，兩個資料庫的結果才比得起來（編號是隨機的） */
const labeler = () => {
  const seen = new Map()
  const label = id => (id == null ? id : seen.get(id) ?? (seen.set(id, `#${seen.size + 1}`), seen.get(id)))
  const known = id => seen.get(id) ?? `未回報:${id}`
  return {
    label,
    known,
    step: r => ({ ...r, partners: r.partners.map(p => ({ ...p, partner_id: label(p.partner_id) })) }),
  }
}

async function run(db) {
  const L = labeler()
  const out = []
  for (const [, windows, node] of STEPS) out.push(L.step(await sync(db, windows, node)))
  const sorted = list => list.map(x => JSON.stringify(x)).sort()
  const state = {
    partners: sorted((await rows(db, `select partner_id, node, current_name, current_session, engine from relay.partners`))
      .map(r => ({ ...r, partner_id: L.known(r.partner_id) }))),
    sessions: sorted((await rows(db, `select partner_id, session_id, ended_at is null as open from relay.partner_sessions`))
      .map(r => ({ ...r, partner_id: L.known(r.partner_id) }))),
    oldNames: sorted((await rows(db, `select partner_id, name from relay.partner_names`)).map(r => ({ ...r, partner_id: L.known(r.partner_id) }))),
  }
  return { out, state }
}

test('舊版電腦的名單：新函式與上一版逐步一樣（回應、夥伴、對話紀錄、舊名紀錄）', { skip }, async () => {
  const before = await run(await boot(f => f < F))
  const after = await run(await boot())
  STEPS.forEach(([what], i) => assert.deepEqual(after.out[i], before.out[i], `第 ${i + 1} 步：${what}`))
  assert.deepEqual(after.state, before.state)
  // 以下是上一版本來的行為（不是只和上一版比），釘住幾個重點
  const ids = (i, name) => byName(after.out[i])[name]
  assert.deepEqual(after.out[0].partners, [{ name: '甲', partner_id: '#1' }, { name: 'H-ASN', partner_id: '#2' }], 'ASN 自己的視窗也建夥伴、回編號')
  for (const i of [1, 2, 3, 4]) assert.equal(ids(i, 'H-ASN'), '#2', `第 ${i + 1} 步：ASN 的視窗編號不變`)
  assert.equal(ids(2, '小甲'), '#1', '同一段對話改名還是同一位')
  assert.equal(ids(3, '小甲'), '#1', '同名換對話還是同一位')
  assert.equal(ids(4, '小甲'), '#1', '同名沒帶對話編號還是同一位')
  assert.equal(after.out[4].partners.length, 2)
  assert.ok(ids(11, '己'), '沒有對話編號的視窗也建夥伴、回編號')
  assert.equal(ids(12, '己'), ids(11, '己'), '沒有對話編號的視窗重送是同一位')
  assert.notEqual(ids(12, 'H-ASN2'), '#2', 'ASN 自己的視窗改名＝名字認不到＝新的一位')
  assert.notEqual(ids(13, '丙'), ids(7, '丙'), '別台同名不是同一位')
})

test('只有同名、換了對話那一步：記一次交接（舊對話結束、新對話開著），夥伴編號與名字不動', { skip }, async () => {
  const db = await boot()
  const a = await sync(db, [w('甲', 'claude', 1)])
  const b = await sync(db, [w('甲', 'claude', 2)])
  assert.deepEqual(b.partners, a.partners)
  assert.deepEqual(await rows(db, `select session_id, ended_at is null as open from relay.partner_sessions order by session_id`),
    [{ session_id: S(1), open: false }, { session_id: S(2), open: true }])
  assert.equal(await count(db), 1)
})

test('整批有沒有帶合法 partner_id 決定走哪一條：都沒帶＝舊版電腦的做法；有一列帶＝新版電腦的做法', { skip }, async () => {
  const db = await boot()
  // 都沒帶：ASN 自己的視窗（沒有對話編號）照樣建、重送同一位
  const first = await sync(db, [asn('H-ASN')])
  assert.equal(first.partners.length, 1)
  assert.deepEqual(await sync(db, [asn('H-ASN')]), first)
  assert.equal(await count(db), 1)
  // 有一列帶合法編號：沒帶編號又沒帶對話編號的那一列略過（新版電腦的做法），帶編號的照建
  const mixed = await sync(db, [asn('H-ASN'), { name: '錨', engine: 'claude', session_id: S(5), partner_id: P(1) }])
  assert.deepEqual(mixed, { partners: [{ name: '錨', partner_id: P(1) }] })
  assert.equal(await count(db), 2)
  // 同名、換了對話：都沒帶時是同一位；同批有人帶編號時不當成同一位
  const old = (await sync(db, [w('甲', 'claude', 1)])).partners[0].partner_id
  assert.equal((await sync(db, [w('甲', 'claude', 2)])).partners[0].partner_id, old)
  const mixedSame = await sync(db, [w('甲', 'claude', 3), { name: '錨', engine: 'claude', session_id: S(5), partner_id: P(1) }])
  assert.notEqual(byName(mixedSame)['甲'], old)
  assert.equal((await rows(db, `select current_name from relay.partners where partner_id = $1`, [old]))[0].current_name, null, '舊的那位讓出名字')
})

test('編號格式不對（大寫、型別錯、別的前綴）的列不算帶編號：整批還是舊版電腦的做法；名字壞的那列帶合法編號仍算新版', { skip }, async () => {
  const db = await boot()
  for (const bad of ['p_' + 'A'.repeat(20), 'p_' + 'a'.repeat(19), 't_' + 'a'.repeat(20), 7, null, {}]) {
    const r = await sync(db, [{ ...asn('H-ASN'), partner_id: bad }])
    assert.equal(r.partners.length, 1, `partner_id=${JSON.stringify(bad)}`)
  }
  assert.equal(await count(db), 1)
  // 帶了合法編號但名字壞的那一列被丟，整批仍是新版電腦的名單（看過濾之前的整份名單）：沒帶編號又沒對話編號的列略過
  const r = await sync(db, [{ name: '', partner_id: P(2) }, asn('另一個')])
  assert.deepEqual(r.partners, [])
  assert.equal(await count(db), 1)
})

test('兩個節點各自一份：同名不互相認人', { skip }, async () => {
  const db = await boot()
  const a = await sync(db, [asn('共同名'), w('甲', 'claude', 1)], PC)
  const b = await sync(db, [asn('共同名'), w('甲', 'claude', 2)], PC2)
  for (const name of ['共同名', '甲']) assert.notEqual(byName(a)[name], byName(b)[name], name)
  assert.equal(await count(db), 4)
})
