import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { said, stack } from './_link_stack.mjs'
import { browser, guest, NEW, PC, pc, phone, PHN, PID, post, skip, U1, U2 } from './_retry_world.mjs'

closeAtEnd()
const RUN = { mail: 'm1', age: 9000, idle: 0, took: null, n: 1, steps: [{ k: 'edit', f: '報價單.xlsx', d: '', s: 'doing' }] }
const watch = (w, who, more = {}) => w.call('doing_watch', post(who, { node: PC, partner: PID, ...more }))
const tell = (w, to, who = pc, runs = [RUN]) => w.call('doing_tell', post(who, { to, partner: PID, all: true, runs }))

test('#9256 整疊：手機和網頁開著對話就去問那台電腦，那台把步驟送回問的那一個，別的裝置收不到', { skip }, async t => {
  const { w, join } = await stack(t)
  const [desk, ph, web] = [await join(pc), await join(phone), await join(browser)]
  const asks = () => said(desk, 'cmd').map(({ kind, partner, to, fresh }) => ({ kind, partner, to, fresh }))
  assert.deepEqual((await watch(w, phone, { fresh: true })).body, { reached: true })
  assert.deepEqual(asks(), [{ kind: 'doing_ask', partner: PID, to: PHN, fresh: true }])
  assert.deepEqual((await tell(w, PHN)).body, { reached: true })
  assert.deepEqual([said(ph, 'doing'), said(web, 'doing')], [[{ v: 1, t: 'doing', node: PC, partner: PID, all: true, runs: [RUN] }], []])
  assert.deepEqual((await watch(w, browser)).body, { reached: true })
  assert.equal(asks()[1].fresh, false)
  assert.deepEqual((await tell(w, asks()[1].to)).body, { reached: true })
  assert.deepEqual([said(ph, 'doing').length, said(web, 'doing').length], [1, 1])
  assert.deepEqual((await tell(w, NEW)).body, { reached: false }, '沒連著的那台')
})

test('#9256 別的帳號問不到也收不到；同一個帳號底下不是本人的設備、夥伴不在那台、帳號沒開推送，都一樣找不到', { skip }, async t => {
  const { w, join } = await stack(t)
  const [desk, ph] = [await join(pc), await join(phone)]
  const none = async (who, run) => assert.deepEqual([(await run).status, (await run).body.error], [404, 'not_found'], who)
  await none('別的帳號', watch(w, guest))
  await none('送去別的帳號', tell(w, 'gst6e7'))
  await none('夥伴不在這台', tell(w, PC, phone))
  await none('雲端', tell(w, 'cld5d6'))
  await none('自己', watch(w, pc))
  await w.db.query('update relay.nodes set owner_user = $1 where id = $2', [U2, PHN])
  await none('同帳號、不是本人', watch(w, phone))
  await none('同帳號、不是本人', tell(w, PHN))
  await w.db.query('update relay.nodes set owner_user = $1 where id = $2', [U2, PC])
  await none('兩台都不是帳號擁有者的', watch(w, phone))
  await w.db.query('update relay.nodes set owner_user = $1 where id = any($2)', [U1, [PHN, PC]])
  await none('沒有這位夥伴', w.call('doing_watch', post(phone, { node: PC, partner: 'p_' + '9'.repeat(20) })))
  assert.equal((await watch(w, phone)).status, 200)
  await w.db.exec(`update relay.tenants set features = features - 'link_push' where owner_user = '${U1}'`)
  await none('沒開推送', watch(w, phone))
  assert.deepEqual([said(desk, 'cmd').length, said(ph, 'doing').length], [1, 0])
})

test('#9256 網頁不能冒充夥伴送步驟；格式不對、太多、太大的不收', { skip }, async t => {
  const { w } = await stack(t)
  assert.equal((await tell(w, PHN, browser)).status, 403)
  const status = async (action, body) => (await w.call(action, post(pc, body))).status
  assert.equal(await status('doing_watch', { node: PHN, partner: 'p01' }), 400)
  assert.equal(await status('doing_watch', { partner: PID }), 400)
  assert.equal(await status('doing_tell', { to: PHN, partner: PID }), 400)
  assert.equal(await status('doing_tell', { to: PHN, partner: PID, runs: Array(21).fill(RUN) }), 400)
  assert.equal(await status('doing_tell', { to: PHN, partner: PID, runs: [{ mail: '字'.repeat(90_000) }] }), 400)
  for (const role of ['anon', 'authenticated']) {
    const { rows: [{ ok }] } = await w.db.query(`select has_function_privilege('${role}', 'public.asn_relay_doing_link(text, text, text, boolean)', 'execute') ok`)
    assert.equal(ok, false, role)
  }
})
