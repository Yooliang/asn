import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, doc, install, pollSource, repoDir, sleep, tmp } from './_helpers.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, NEW, PHN, get, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小雲', MEMBER = 'cld5d6~小雲'
const PERSON = /^u:[0-9a-f]{12}$/
closeAtEnd()
let w, server, room, d, env, fault, asked

async function answer(req, action, raw) {
  const real = () => w.handle(new Request('http://relay.test/relay' + new URL(req.url, 'http://x').search, {
    method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? raw : undefined }))
  const f = fault?.(action, raw)
  if (!f) return real()
  if (f.stored) await real()
  return f.drop ? null : new Response(f.body ?? '', { status: f.status, headers: { 'content-type': f.type ?? 'text/html' } })
}

before(async () => {
  if (skip) return
  w = await world()
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  let turn = Promise.resolve()
  server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const raw = Buffer.concat(parts).toString('utf8'), action = new URL(req.url, 'http://x').searchParams.get('action')
    asked.push({ action, body: raw ? JSON.parse(raw) : null })
    const reply = turn.then(() => answer(req, action, raw))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    if (!r) return req.socket.destroy()
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'text/plain', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  room = w.room
  await w.ok('roster', post({ as: 'key-cloud' }, { agents: [{ name: NAME, status: 'idle', engine: 'claude' }], platform: 'linux' }))
  await w.ok('group_ai_add', post(phone, { room, keys: [MEMBER] }))
})
after(() => { server?.closeAllConnections(); server?.close() })

beforeEach(async t => {
  if (skip) return
  fault = null
  asked = []
  await w.db.exec(`update relay.messages set created_at = created_at - interval '5 minutes' where from_node = '${CLD}'`)
  d = tmp()
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  env = cleanEnv({ ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ID: CLD, ASN_NODE_ID: CLD,
    ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_CLOUD_NAMES: NAME, ASN_AGENT_NAME: NAME, ASN_CLOUD_ENGINE: 'claude', PYTHONIOENCODING: 'utf-8' })
})

const run = (cmd, args, { input = '', extra = {} } = {}) => new Promise(done => {
  const c = spawn(cmd, args, { env: { ...env, ...extra }, windowsHide: true })
  let stdout = '', stderr = ''
  c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
  c.on('close', status => done({ status, stdout, stderr, said: stdout + stderr }))
  c.stdin.on('error', () => {})
  c.stdin.end(input)
})
const node = (file, ...args) => run(process.execPath, [path.join(d, file), ...args])
const poll = (args, input, extra) => run('python3', [path.join(d, 'poll.py'), ...args], { input, extra })
const muse = (...args) => run('python3', [path.join(repoDir, 'plugins/muse/asn.py'), ...args])

const SENDERS = {
  'send.mjs': ['send', text => node('send.mjs', '--to', 'wrk9b2/p01', '--body', text, '--no-reply')],
  'room.mjs post': ['room_post', text => node('room.mjs', 'post', '--room', room, '--as', NAME, '--body', text)],
  'poll.py send': ['send', text => poll(['send', 'wrk9b2/p01', '--no-reply'], text + '\n')],
  'poll.py post': ['room_post', text => poll(['post', room], text + '\n')],
  'Muse send': ['send', text => muse('send', '--to-node', 'wrk9b2', '--to-agent', 'p01', '--body', text, '--expects-reply', 'false')],
  'Muse room_post': ['room_post', text => muse('room_post', '--room', room, '--body', text)],
}
const everySender = work => Promise.all(Object.entries(SENDERS).map(([name, [action, send]]) => work(name, action, send)))
const stored = async text => (await w.db.query('select (select count(*) from relay.messages where body = $1)::int + (select count(*) from relay.room_messages where body = $1)::int n', [text])).rows[0].n
const labelled = (action, raw) => (['send', 'room_post'].includes(action) ? JSON.parse(raw).body : null)
const triesOf = text => asked.filter(q => q.body?.body === text).map(q => q.body.client_id)

test('自動檢查那一步裝了 pglite，下面幾支沒有被略過', { skip: process.env.CI ? false : '只在自動檢查時看' }, () => assert.equal(skip, false))

test('後台收下後閘道回錯或斷線：三份範本用同一個編號再試，對方只收到一份', { skip }, async () => {
  const cases = { 502: { status: 502, body: 'Bad Gateway' }, 504: { status: 504 }, 斷線: { drop: true } }
  fault = (action, raw) => {
    const text = labelled(action, raw)
    return text && triesOf(text).length < 3 && { ...cases[text.split(' ').at(-1)], stored: true }
  }
  await Promise.all(Object.keys(cases).map(label => everySender(async (name, action, send) => {
    const text = `${name} ${label}`, r = await send(text)
    assert.equal(r.status, 0, `${text}：${r.said}`)
    assert.equal(await stored(text), 1, text)
    const ids = triesOf(text)
    assert.equal(ids.length, 3, text)
    assert.ok(ids[0] && ids.every(x => x === ids[0]), text)
  })))
})

test('200 但不是 ASN 的內容、一直是閘道錯誤：不說已寄出，說不確定並叫人先問對方，結束碼不是 0', { skip }, async () => {
  const cases = { 網頁: { status: 200, body: '<html>blocked</html>' }, 一直504: { status: 504, stored: true } }
  fault = (action, raw) => cases[labelled(action, raw)?.split(' ').at(-1)]
  await Promise.all(Object.entries(cases).map(([label, broken]) => everySender(async (name, action, send) => {
    const text = `${name} ${label}`, r = await send(text)
    assert.notEqual(r.status, 0, text)
    assert.match(r.said, action === 'send' ? /不確定(這封信)?有沒有寄出，先問對方有沒有收到再重寄/ : /不確定(這則)?有沒有貼出去，先問群組裡的人有沒有看到再重貼/, text)
    assert.doesNotMatch(r.said, /sent id|posted seq|"status": 200/, text)
    assert.equal(new Set(triesOf(text)).size, 1, text)
    assert.equal(await stored(text), broken.stored ? 1 : 0, text)
  })))
})

test('後台明確拒絕：不再試、不說不確定；前一次斷過線再被拒絕，就要說不確定', { skip }, async () => {
  const refused = { status: 403, type: 'application/json', body: '{"error":"forbidden"}' }
  fault = action => ['send', 'room_post'].includes(action) && refused
  await everySender(async (name, action, send) => {
    const r = await send(`${name} 拒絕`)
    assert.notEqual(r.status, 0, name)
    assert.match(r.said, /forbidden/, name)
    assert.doesNotMatch(r.said, /不確定/, name)
    assert.equal(triesOf(`${name} 拒絕`).length, 1, name)
  })
  fault = (action, raw) => ['send', 'room_post'].includes(action) && (triesOf(JSON.parse(raw).body).length < 2 ? { drop: true, stored: true } : refused)
  await everySender(async (name, action, send) => {
    const r = await send(`${name} 先斷再拒絕`)
    assert.notEqual(r.status, 0, name)
    assert.match(r.said, /不確定/, name)
    assert.equal(triesOf(`${name} 先斷再拒絕`).length, 2, name)
  })
})

test('照文件回信，本人與 AI 都收得到：收件人照抄來信的 from_node/from_agent，或只寫帳號位址', { skip }, async () => {
  await w.ok('send', post(phone, { to_node: CLD, to_agent: NAME, body: '在嗎', expects_reply: true, as_person: true }))
  const polled = await poll([], '')
  assert.equal(polled.status, 0, polled.said)
  const mail = JSON.parse(fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').find(l => l.includes('在嗎')))
  assert.equal(mail.from_node, PHN)
  assert.match(mail.from_agent, PERSON)
  for (const [i, to] of [[mail.from_node, mail.from_agent].join('/'), mail.from_agent].entries()) {
    const py = await poll(['send', to, '--no-reply', mail.id], `poll 回 ${i}`)
    const js = await node('send.mjs', '--to', to, '--body', `send 回 ${i}`, '--reply-to', mail.id, '--no-reply')
    assert.deepEqual([py.status, js.status], [0, 0], py.said + js.said)
  }
  const { rows } = await w.db.query(`select body, person_user, reply_to from relay.messages where body like '% 回 _' order by body`)
  assert.deepEqual(rows.map(r => r.body), ['poll 回 0', 'poll 回 1', 'send 回 0', 'send 回 1'])
  assert.ok(rows.every(r => r.person_user && r.reply_to === mail.id), JSON.stringify(rows))
  assert.equal((await poll(['send', 'wrk9b2/p01', '--no-reply'], '給 p01')).status, 0)
  assert.equal((await w.db.query(`select to_agent from relay.messages where body = '給 p01'`)).rows[0].to_agent, 'p01')
})

test('poll.py send：太長、空白、寄給自己、沒說要不要回、後台不收，都說明原因，結束碼不是 0', { skip }, async () => {
  const no = async (args, input, why) => {
    const r = await poll(args, input)
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, why)
    assert.doesNotMatch(r.stderr, /Traceback/)
  }
  await no(['send', 'wrk9b2', '--no-reply'], '長'.repeat(20001), /內文 20001 字，超過 20000 字，沒有送出/)
  await no(['post', room], '長'.repeat(20001), /超過 20000 字，沒有送出/)
  await no(['send', 'wrk9b2', '--no-reply'], ' \n', /內文是空的/)
  await no(['send', `${CLD}/${NAME}`, '--no-reply'], 'x', /自己這個節點/)
  await no(['send', 'a b', '--no-reply'], 'x', /收件人格式不對/)
  await no(['send', 'wrk9b2'], 'x', /用法/)
  assert.deepEqual(asked, [])
  await no(['send', 'nobody', '--no-reply'], 'x', /沒有送出（HTTP 400 unknown_to_node）/)
  assert.equal((await poll(['send', 'wrk9b2', '--no-reply'], '滿'.repeat(20000))).status, 0)
  assert.equal(await stored('滿'.repeat(20000)), 1)
})

test('群組發言：點不到的名字印出來，都點到了不印', { skip }, async () => {
  for (const name of ['room.mjs post', 'poll.py post']) {
    const missed = await SENDERS[name][1](`${name} @p01 @沒這人 看一下`)
    assert.equal(missed.status, 0, missed.said)
    assert.match(missed.said, /沒有點到 @沒這人，群組裡沒有這個名字/)
    assert.doesNotMatch((await SENDERS[name][1](`${name} @p01 看一下`)).said, /沒有點到/)
  }
  const { seq } = await w.ok('room_post', post(phone, { room, body: '主人說話' }))
  const { messages } = await w.ok('room_read', get({ as: 'key-cloud' }, { room, since: String(seq - 1), as_agent: NAME }))
  assert.match(messages[0].from, /^~u:[0-9a-f-]{36}$/)
})

const listed = async (id = CLD) => {
  const me = (await w.ok('list', get(phone))).members.find(m => m.id === id)
  const row = a => [a.name, a.partner_id, a.engine]
  return { now: me.agents.map(row), old: (me.offline_agents ?? []).map(row) }
}
const clearPartners = () => w.db.exec(`delete from relay.roster where node in ('${CLD}', '${NEW}'); update relay.partners set current_name = null where node in ('${CLD}', '${NEW}');`)

test('poll.py 改名、換廠牌、重新加入成另一個節點：都還在名單上，不會多一位', { skip }, async () => {
  await clearPartners()
  const go = async extra => { const r = await poll([], '', extra); assert.equal(JSON.parse(r.stdout).registered, true, r.said); return listed() }
  const first = await go({ ASN_CLOUD_NAMES: '甲' })
  const id = first.now[0][1]
  assert.ok(id)
  assert.deepEqual(await go({ ASN_CLOUD_NAMES: '乙' }), { now: [['乙', id, 'claude']], old: [] })
  assert.deepEqual(await go({ ASN_CLOUD_NAMES: '乙', ASN_CLOUD_ENGINE: 'grok' }), { now: [['乙', id, 'grok']], old: [] })
  asked = []
  await go({ ASN_CLOUD_NAMES: '乙', ASN_CLOUD_ENGINE: 'grok' })
  assert.equal(asked.filter(q => /^partner_(claim|sync)$/.test(q.action)).length, 0, '沒變就不再登記')

  const file = path.join(d, 'partner.json')
  fs.writeFileSync(file, JSON.stringify({ name: '甲', partner_id: id, engine: 'grok' }))
  await w.db.exec(`update relay.partners set current_name = '甲' where partner_id = '${id}'`)
  assert.deepEqual(await go({ ASN_CLOUD_NAMES: '乙', ASN_CLOUD_ENGINE: 'grok' }), { now: [['乙', id, 'grok']], old: [] }, '舊版留下的登記檔沒有節點，也認得出改了名')

  const other = { ASN_RELAY_ID: NEW, ASN_RELAY_KEY: 'key-new', ASN_CLOUD_NAMES: '乙' }
  for (const left of [fs.readFileSync(file, 'utf8'), JSON.stringify({ name: '乙', partner_id: id, engine: 'claude' })]) {
    await w.db.exec(`delete from relay.roster where node = '${NEW}'; update relay.partners set current_name = null where node = '${NEW}'`)
    fs.writeFileSync(file, left)
    await go(other)
    const there = await listed(NEW)
    assert.equal(there.now.length, 1)
    assert.ok(there.now[0][1] && there.now[0][1] !== id)
    assert.deepEqual(there.old, [])
  }
})

test('poll.py 改名那一次沒送成：下一輪照原編號再送，不另外要號', { skip }, async () => {
  await clearPartners()
  await poll([], '', { ASN_CLOUD_NAMES: '甲' })
  const [[, id]] = (await listed()).now
  fault = action => action === 'partner_sync' && { status: 500 }
  asked = []
  assert.equal(JSON.parse((await poll([], '', { ASN_CLOUD_NAMES: '乙' })).stdout).registered, false)
  fault = null
  assert.equal(JSON.parse((await poll([], '', { ASN_CLOUD_NAMES: '乙' })).stdout).registered, true)
  assert.equal(asked.filter(q => q.action === 'partner_claim').length, 0)
  assert.deepEqual(await listed(), { now: [['乙', id, 'claude']], old: [] })
})

const startRecv = async (names, extra = {}) => {
  const file = path.join(d, 'partner.json'), log = path.join(d, 'recv.log')
  fs.rmSync(log, { force: true })
  const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: { ...env, ASN_CLOUD_NAMES: names, ...extra }, stdio: 'ignore', windowsHide: true })
  const closed = new Promise(ok => c.on('close', ok))
  const said = () => { try { return fs.readFileSync(log, 'utf8') } catch { return '' } }
  for (let i = 0; i < 300 && !/partner (ids|register)/.test(said()); i++) await sleep(100)
  c.kill()
  await closed
  assert.match(said(), /partner ids ready/)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).node, extra.ASN_RELAY_ID ?? CLD)
  return listed(extra.ASN_RELAY_ID)
}
const idsOf = rows => Object.fromEntries(rows.map(([name, id]) => [name, id]))
const forgetSaved = () => fs.rmSync(path.join(d, 'partner.json'), { force: true })
const freshPartners = async () => { await clearPartners(); await w.db.exec(`delete from relay.partner_claims where node in ('${CLD}', '${NEW}')`) }

test('recv.mjs 改名後重新啟動：名單上是同一位，不會多一位；再加一位，原來那位編號不變', { skip }, async () => {
  await freshPartners()
  const { now: [[, id]] } = await startRecv('甲')
  assert.ok(id)
  assert.deepEqual(await startRecv('乙'), { now: [['乙', id, 'claude']], old: [] })
  for (const names of ['甲,乙', '乙,甲']) {
    const both = await startRecv(names), now = idsOf(both.now)
    assert.deepEqual([both.now.length, now['乙'], both.old.length], [2, id, 0], names)
    assert.ok(now['甲'] && now['甲'] !== id, '新來的取了別人改掉的舊名字，也是另一位')
  }
})

test('recv.mjs 住兩位、改其中一位的名字：還是兩位，編號沿用；箭頭留著、拿掉、再改一次、登記檔不見都一樣', { skip }, async () => {
  await freshPartners()
  const first = await startRecv('甲,乙'), { 甲: A, 乙: B } = idsOf(first.now)
  assert.ok(A && B && A !== B)
  const same = async (names, want) => {
    const { now, old } = await startRecv(names)
    assert.deepEqual([idsOf(now), now.length, old], [want, 2, []], names)
  }
  forgetSaved()
  await same('甲,乙→丙', { 甲: A, 丙: B })
  await same('甲,乙→丙', { 甲: A, 丙: B })
  forgetSaved()
  await same('甲,乙→丙', { 甲: A, 丙: B })
  await same('甲,丙', { 甲: A, 丙: B })
  await same('甲,丙→丁', { 甲: A, 丁: B })
  await same('甲→丁,丁→甲', { 丁: A, 甲: B })
  await same('丁,甲', { 丁: A, 甲: B })
})

test('recv.mjs 真的拿掉一位、加一位：新來的拿新編號，離開的留在離線清單，不會當成改名', { skip }, async () => {
  await freshPartners()
  const { 甲: A, 乙: B } = idsOf((await startRecv('甲,乙')).now)
  const swapped = await startRecv('甲,丙'), now = idsOf(swapped.now)
  assert.deepEqual([swapped.now.length, now['甲'], swapped.old], [2, A, [['乙', B, 'claude']]])
  assert.ok(now['丙'] && ![A, B].includes(now['丙']))
  const back = await startRecv('甲,乙')
  assert.deepEqual([idsOf(back.now), back.old], [{ 甲: A, 乙: B }, [['丙', now['丙'], 'claude']]], '原來那位回來，還是同一位')
  const took = await startRecv('甲→乙')
  assert.deepEqual(took.now, [['乙', A, 'claude']], '乙離開、甲改名叫乙，是甲那一位')
})

test('recv.mjs 人數變了又沒寫箭頭：一位走了來兩位、兩位都走了來一位，新來的都拿新編號', { skip }, async () => {
  await freshPartners()
  forgetSaved()
  const { 甲: A } = idsOf((await startRecv('甲')).now)
  const two = idsOf((await startRecv('乙,丙')).now)
  assert.equal(new Set([A, two['乙'], two['丙']]).size, 3)
  const one = idsOf((await startRecv('丁')).now)
  assert.ok(one['丁'] && ![A, two['乙'], two['丙']].includes(one['丁']))
})

test('recv.mjs 改名的同時有新來的取了舊名字：兩位各有各的編號，順序不影響', { skip }, async () => {
  for (const names of ['甲→丙,乙,甲', '甲,乙,甲→丙']) {
    await freshPartners()
    forgetSaved()
    const { 甲: A, 乙: B } = idsOf((await startRecv('甲,乙')).now)
    const added = await startRecv(names), now = idsOf(added.now)
    assert.deepEqual([added.now.length, now['丙'], now['乙'], added.old], [3, A, B, []], names)
    assert.ok(now['甲'] && ![A, B].includes(now['甲']), names)
    assert.deepEqual(idsOf((await startRecv(names)).now), now, names)
  }
})

test('忘了寫箭頭就換成新名字：補寫再啟動，接回原來那一位', { skip }, async () => {
  await freshPartners()
  const { 甲: A, 乙: B } = idsOf((await startRecv('甲,乙')).now)
  await startRecv('甲,丙')
  assert.deepEqual(idsOf((await startRecv('甲,乙→丙')).now), { 甲: A, 丙: B })
})

test('兩份範本用同一種寫法改名，換著用也是同一位；寄信用新名字', { skip }, async () => {
  await freshPartners()
  const go = async names => { const r = await poll([], '', { ASN_CLOUD_NAMES: names }); assert.equal(JSON.parse(r.stdout).registered, true, r.said); return listed() }
  const { now: [[, id]] } = await go('甲')
  const renamed = { now: [['乙', id, 'claude']], old: [] }
  forgetSaved()
  assert.deepEqual(await go('甲→乙'), renamed)
  forgetSaved()
  assert.deepEqual(await startRecv('甲→乙'), renamed)
  assert.deepEqual(await go('甲→乙'), renamed)
  assert.deepEqual(await go('乙'), renamed)
  const as = { ASN_CLOUD_NAMES: '甲→乙' }
  const py = await poll(['send', 'wrk9b2/p01', '--no-reply'], 'poll 改名後寄', as)
  const js = await run(process.execPath, [path.join(d, 'send.mjs'), '--to', 'wrk9b2/p01', '--body', 'send 改名後寄', '--no-reply'], { extra: as })
  assert.deepEqual([py.status, js.status], [0, 0], py.said + js.said)
  const { rows } = await w.db.query(`select from_agent from relay.messages where body like '% 改名後寄'`)
  assert.deepEqual(rows.map(r => r.from_agent), ['乙', '乙'])
})

test('文件寫明怎麼改名、沒寫箭頭就是換人，範例照著做得到', () => {
  assert.match(doc, /\*\*怎麼改名（兩份範本一樣）/)
  assert.match(doc, /ASN_CLOUD_NAMES=小真,小明→小華/)
  assert.match(doc, /沒寫箭頭就當成換人/)
  assert.doesNotMatch(doc, /底下住好幾位時例外/)
})

test('文件：本人的位址從 from_agent 看，群組裡的主人是 ~u:，寄信與發言都寫了 client_id 與 unmatched', () => {
  assert.doesNotMatch(doc, /~owner/)
  assert.doesNotMatch(doc, /從他寄來的信的 `from_node` 看/)
  assert.match(doc, /從他寄來的信的 `from_agent` 看/)
  assert.match(doc, /"from":"~u:<帳號代號>"/)
  assert.match(doc, /"unmatched":\["沒點到的名字"\]/)
  assert.equal(doc.split('"client_id":"<自己產的 uuid>"').length, 3)
  assert.match(doc, /python3 poll\.py send <from_node>\/<from_agent> --no-reply <來信編號>/)
  assert.match(doc, /python3 poll\.py post <群組代號>/)
})
