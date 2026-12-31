import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, fakeState, now, opening, PROTO } from './_link_object.mjs'
import { sha, tokenOf, WEB_ORIGIN, withEnv } from './_relay_entry.mjs'
import { browser, get, id, PC, pc, phone, PID, post, skip, U1, world } from './_retry_world.mjs'
import { uplinkEnv } from './_uplink_call.mjs'

closeAtEnd()
const INTERNAL = 'link-internal-test-'.padEnd(40, 'i')
const URL_IN = 'https://relay.myasn.app/link/internal'
const FLAGS = { ...uplinkEnv, ASN_LINK_WEB: '1', ASN_LINK_WEB_UPLINK: '1', ASN_LINK_INTERNAL_SECRET: INTERNAL, ASN_LINK_INTERNAL_URL: URL_IN }
const frames = ws => ws.sent.map(x => JSON.parse(x))
const said = (ws, t) => frames(ws).filter(f => f.t === t)

async function stack(t) {
  withEnv(t, FLAGS)
  const w = await world()
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push":true}'::jsonb where owner_user = '${U1}'`)
  const state = fakeState()
  const env = { ASN_LINK_ENABLED: '1', ASN_LINK_UPLINK_ENABLED: '1', ...FLAGS }
  const object = new AccountLink(state, env)
  env.ASN_LINK = { idFromName: n => n, get: () => ({ fetch: req => object.fetch(req) }) }
  w.backend.outside = (url, init) => String(url) === URL_IN ? worker.fetch(new Request(url, init), env) : null
  const upstream = []
  const real = globalThis.fetch
  globalThis.fetch = (url, init) => { upstream.push([url, init]); return w.handle(new Request(url, init)) }
  t.after(() => { globalThis.fetch = real })
  const token = async who => (await w.ok('link_token', post(who))).token
  const offer = (tok, web) => accept({ fetch: () => worker.fetch(opening({ 'sec-websocket-protocol': `${PROTO}, ${tok}`, ...(web ? { origin: WEB_ORIGIN, 'user-agent': 'UA' } : {}) }), env) })
  const join = async who => { const got = await offer(await token(who), who.web); assert.equal(got.res.status, 101); return got.server }
  let nth = 0
  const ask = async (ws, who, a, b) => {
    nth += 1
    await object.webSocketMessage(ws, JSON.stringify({ v: 1, t: 'req', id: `r${nth}`, a, b, ...(who.user ? { s: tokenOf(who.user, who.web?.session) } : {}), ...(who.web ? { d: who.web.device } : {}) }))
    return frames(ws).findLast(f => f.t === 'res')
  }
  const posts = async () => (await w.db.query('select count(*)::int n from relay.room_messages')).rows[0].n
  return { w, env, object, upstream, token, offer, join, ask, posts }
}

test('#6187 整疊（真的後台、真的常駐層、真的資料庫）：網頁從連線收到群組發言、電腦從連線收到來信，兩個請求都走上行；同一個內部請求再來不再做一次', { skip }, async t => {
  const { w, upstream, join, ask, posts } = await stack(t)
  assert.deepEqual([(await w.ok('whoami', get(browser))).web_link, (await w.ok('whoami', get(browser))).web_uplink], [true, true])
  const [ph, desk, web] = [await join(phone), await join(pc), await join(browser)]
  const start = await posts()
  const res = await ask(ph, phone, 'room_post', { room: w.room, body: '整疊測一次' })
  assert.deepEqual([res.status, res.ok, await posts()], [200, true, start + 1], JSON.stringify(res))
  const heard = ws => said(ws, 'msg').map(f => [f.kind, f.b.messages.map(m => m.body)])
  assert.deepEqual([heard(web), heard(desk)], [[['room', ['整疊測一次']]], []])
  const again = await w.handle(new Request(...upstream.at(-1)))
  assert.deepEqual([again.status, await again.json(), await posts()], [409, { error: 'duplicate_call' }, start + 1])
  const mail = await ask(web, browser, 'send', { to_node: PC, to_agent: 'p01', body: '網頁寄一封' })
  assert.deepEqual([mail.status, heard(desk), heard(ph)], [200, [['mail', ['網頁寄一封']]], []], JSON.stringify(mail))
})

test('#6187 整疊：電腦領憑證時知道這個帳號推不推下行，帳號旗標拿掉後下一張就不發（#8817）', { skip }, async t => {
  const { w, join } = await stack(t)
  assert.equal((await w.ok('link_token', post(pc))).push, true)
  assert.ok(await join(pc), '旗標開著連得上')
  await w.db.exec(`update relay.tenants set features = features - 'link_push' where owner_user = '${U1}'`)
  const off = await w.call('link_token', post(pc))
  assert.deepEqual([off.status, off.body.error, 'token' in off.body], [403, 'link_off', false])
})

test('#6187 整疊：讀群組從上行來不記編號，續期用新憑證、用過的不收', { skip }, async t => {
  const { w, object, token, offer, join, ask } = await stack(t)
  const ph = await join(phone)
  await object.webSocketMessage(ph, JSON.stringify({ v: 1, t: 'req', id: 'q1', a: 'room_read', q: { room: w.room, since: '0' }, s: tokenOf(U1) }))
  assert.equal(frames(ph).at(-1).status, 200, JSON.stringify(frames(ph).at(-1)))
  assert.equal((await w.db.query('select count(*)::int n from relay.link_uplink_used')).rows[0].n, 0)
  ph.serializeAttachment({ ...ph.attachment, tokenExp: now() + 10 })
  const next = await token(phone)
  await object.webSocketMessage(ph, JSON.stringify({ t: 'renew', token: next }))
  assert.equal(said(ph, 'renewed').length, 1)
  assert.equal((await offer(next)).res.status, 401)
  assert.equal((await ask(ph, phone, 'whoami', null)).status, 200)
  assert.deepEqual(ph.closes, [])
})

test('#6187 整疊：網頁按全部登出只關網頁那條，電腦與手機不斷；電腦自己換連線只取代電腦那條', { skip }, async t => {
  const { w, join } = await stack(t)
  const [ph, desk, web] = [await join(phone), await join(pc), await join(browser)]
  const closes = () => [ph, desk, web].map(ws => ws.closes.map(c => c[0]))
  await w.ok('web_logout_all', post(browser))
  assert.deepEqual(closes(), [[], [], [4401]])
  assert.equal((await w.call('link_token', post(browser))).status, 401)
  const desk2 = await join(pc)
  assert.deepEqual([closes(), desk2.closes], [[[], [4409], [4401]], []])
  assert.deepEqual([said(desk, 'replaced').length, said(ph, 'replaced').length], [1, 0])
})

test('#6187 整疊：旗標全關時，憑證動作回 404、身分回應不多欄位、發言不打常駐層；行為跟沒有這一疊一樣', { skip }, async () => {
  const w = await world()
  const inner = []
  w.backend.outside = (url) => { if (String(url).includes('/link')) inner.push(String(url)); return null }
  assert.deepEqual([(await w.call('link_token', post(phone))).status, (await w.call('link_token', post(browser))).status], [404, 404])
  const me = await w.ok('whoami', get(browser))
  assert.deepEqual(['web_link' in me, 'web_uplink' in me], [false, false])
  const r = await w.call('room_post', post(phone, { room: w.room, body: '照舊' }))
  assert.deepEqual([r.status, inner, r.rpcs.filter(f => /link/.test(f))], [200, [], []])
  await w.ok('web_logout_all', post(browser))
  assert.deepEqual(inner, [])
})

test('#6187 換鑰後，舊的連線在寬限結束時一起收掉：連上與續期都只給到寬限結束，到了就關；新鑰的連線照舊三十分鐘', { skip }, async t => {
  const { w, object, token, join } = await stack(t)
  const rotated = await w.ok('node_rotate_key', post(pc, { new_hash: sha('key-pc-next'), rotation_id: id(6187) }))
  assert.equal(rotated.ok, true)
  await w.db.exec(`update relay.nodes set prev_key_until = now() + interval '7 minutes' where id = '${PC}'`)
  const until = (await w.db.query(`select floor(extract(epoch from prev_key_until))::int n from relay.nodes where id = '${PC}'`)).rows[0].n
  const realNow = Date.now
  t.after(() => { Date.now = realNow })
  Date.now = () => realNow() + 7000
  const ws = await join(pc)
  assert.equal(ws.attachment.connExp, until)
  ws.serializeAttachment({ ...ws.attachment, tokenExp: now() + 10, connExp: now() + 1000 })
  await object.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: await token(pc) }))
  assert.deepEqual([said(ws, 'renewed'), ws.attachment.connExp], [[{ t: 'renewed', exp: until }], until])
  Date.now = () => (until + 1) * 1000
  await object.alarm()
  assert.deepEqual(ws.closes, [[4401, 'expired']])
  Date.now = () => realNow() + 9000
  const fresh = await join({ as: 'key-pc-next' })
  assert.ok(Math.abs(fresh.attachment.connExp - now() - 1800) <= 2, String(fresh.attachment.connExp - now()))
  assert.equal((await w.call('link_token', post(pc))).status, 401)
})

test('#5162 兩人對話開著：信寫在對話裡、下行沒有內文可推，連線照樣敲一聲叫電腦來收，寄信與發言兩條路都有；旗標沒開就不敲', { skip }, async t => {
  const { w, join } = await stack(t)
  await w.db.query(`select public.asn_relay_dm_rooms_set(p_user => '${U1}', p_on => true)`)
  const [ph, desk] = [await join(phone), await join(pc)]
  const bells = ws => said(ws, 'bell').map(f => f.kind)
  await w.ok('send', post(phone, { to_node: PC, to_agent: 'p01', body: '寄一封', as_person: true, expects_reply: false }))
  assert.deepEqual([bells(desk), said(desk, 'msg'), bells(ph)], [['mail'], [], []])
  const { room } = await w.ok('pair_open', post(phone, { node: PC, agent: 'p01' }))
  await w.ok('room_post', post(phone, { room, body: '說一句' }))
  assert.deepEqual([bells(desk), bells(ph)], [['mail', 'mail'], []])
  await w.db.exec(`update relay.tenants set features = features - 'link_push' where owner_user = '${U1}'`)
  await w.ok('room_post', post(phone, { room, body: '再一句' }))
  assert.deepEqual(bells(desk), ['mail', 'mail'])
})

test('#9428 兩人對話開著：電腦寫一則換班結果、夥伴回一封、在對話裡說一句，網頁那條連線都馬上敲一聲，去收各拿得到一次；關著照舊整則推過去', { skip }, async t => {
  const { w, join } = await stack(t)
  await w.ok('asn_presence', { ...browser, body: { version: '0.4.0', status: 'online' } })
  const [web, desk] = [await join(browser), await join(pc)]
  const note = async code => (await w.ok('chat_note', post(pc, { partner_id: PID, code }))).id
  const clear = () => { for (const ws of [web, desk]) ws.sent.length = 0 }
  const heard = ws => [said(ws, 'bell').map(f => f.kind), said(ws, 'msg').map(f => f.b.messages.map(m => m.id))]
  const waiting = async () => (await w.ok('inbox', get(browser))).messages.map(m => m.id)
  const take = async ids => { await w.ok('ack', post(browser, { ids })); clear() }

  await note('handover_ok')
  const off = await waiting()
  assert.deepEqual([off.length, heard(web)], [1, [[], [off]]])
  await take(off)

  await w.db.query(`select public.asn_relay_dm_rooms_set(p_user => '${U1}', p_on => true)`)
  const on = await note('handover_noshow')
  assert.deepEqual([heard(web), heard(desk), await waiting()], [[['mail'], []], [['mail'], []], [on]])
  await take([on])
  const { rows: [{ me }] } = await w.db.query(`select public.asn_person_alias('${U1}') me`)
  const { id: reply } = await w.ok('send', post(pc, { to_node: me, from_agent: 'p01', body: '做好了' }))
  assert.deepEqual([heard(web), await waiting()], [[['mail'], []], [reply]])
  await take([reply])
  const { room } = await w.ok('pair_open', post(phone, { node: PC, agent: 'p01' }))
  const { id: later } = await w.ok('room_post', post(pc, { room, body: '再補一句', as_agent: 'p01' }))
  assert.deepEqual([heard(web), await waiting()], [[['mail'], []], [later]])
  await take([later])
  assert.deepEqual(await waiting(), [])

  await w.ok('web_logout', post(browser))
  clear()
  await note('handover_ok')
  assert.deepEqual([heard(web), heard(desk)[0]], [[[], []], ['mail']], '登出的網頁不敲')
  await w.db.exec(`update relay.tenants set features = features - 'link_push' where owner_user = '${U1}'`)
  clear()
  await note('handover_noshow')
  assert.deepEqual(heard(desk), [[], []])
})
