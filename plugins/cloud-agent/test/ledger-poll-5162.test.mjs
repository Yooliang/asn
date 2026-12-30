import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { sourceText } from '../build.mjs'
import { cleanEnv, pollSource, repoDir, runNode, runPython, tmp } from './_helpers.mjs'
import { ago, ALONE, CAUGHT_UP, cursorsOf, linesOf, longStanding, NODE, SAMPLE, stateOf, world } from './_ledger-world.mjs'

const MUSE = path.join(repoDir, 'plugins/muse')
const PY = ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']

function cloud(w) {
  const home = w.home()
  fs.writeFileSync(path.join(home, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key[^\n]*/, `return ${JSON.stringify(FAKE_KEY)}`) + '\n')
  for (const f of PY) fs.writeFileSync(path.join(home, f), sourceText(`muse/${f}`))
  const env = w.env(home)
  const cli = async (...args) => { const r = await runNode([path.join(home, 'inbox.mjs'), ...args], env); return { ...r, text: r.stdout.trim() } }
  return {
    home, env,
    poll: async () => { const r = await runPython([path.join(home, 'poll.py')], env); return { code: r.status, err: r.stderr, ...JSON.parse(r.stdout.trim().split('\n').at(-1)) } },
    pollFull: kb => new Promise((res, rej) => {
      const c = spawn('bash', ['-c', `trap '' XFSZ; ulimit -f ${kb}; exec python3 "$0"`, path.join(home, 'poll.py')], { env })
      let out = '', err = ''
      c.stdout.on('data', x => (out += x)); c.stderr.on('data', x => (err += x))
      c.on('close', code => { try { res({ code, err, ...JSON.parse(out.trim().split('\n').at(-1)) }) } catch { rej(new Error(`沒有印摘要：${out}${err}`)) } })
    }),
    list: async () => (await cli('--json')).stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)),
    count: async () => (await cli('--json')).stdout.split('\n').filter(Boolean).length,
    claim: async id => (await cli('--claim', id)).status === 0,
    done: async id => (await cli('--done', id)).status === 0,
    fail: id => cli('--fail', id),
    reply: id => new Promise(res => { const c = spawn('python3', [path.join(home, 'poll.py'), 'send', 'W', '--no-reply', id], { env, stdio: ['pipe', 'ignore', 'inherit'] }); c.on('close', status => res({ status })); c.stdin.end('回') }),
  }
}

function muse(w) {
  const home = tmp()
  const env = cleanEnv({ ASN_STATE_DIR: home, ASN_RELAY_URL: w.st.url, ASN_NODE_ID: NODE, ASN_AGENT_NAME: '小真', ASN_RELAY_KEY: FAKE_KEY })
  const cli = async (...args) => { const r = await runPython([path.join(MUSE, 'inbox.py'), ...args], env); return JSON.parse(r.stdout) }
  const tokens = new Map()
  return {
    home, env, cli,
    poll: async () => { const r = await runPython([path.join(MUSE, 'poll.py'), '--fast'], env); return { code: r.status, err: r.stderr, ...JSON.parse(r.stdout) } },
    list: async () => (await cli('list', '--body', '--limit', '50')).result.messages,
    count: async () => (await cli('list')).result.undone_total,
    claim: async id => { const r = await cli('claim', id); if (r.status === 200) tokens.set(id, r.result.token); return r.status === 200 },
    done: async id => (await cli('done', id, '--token', tokens.get(id) ?? 'x')).status === 200,
    fail: id => cli('fail', id, '--token', tokens.get(id) ?? 'x'),
    reply: id => runPython([path.join(MUSE, 'asn.py'), 'send', '--to-node', 'W', '--body', '回', '--expects-reply', 'false', '--reply-to', id], env),
  }
}

for (const [name, make] of [['poll.py', cloud], ['Muse', muse]]) {
  const scene = (opts, act) => async () => {
    const w = await world(opts), at = make(w)
    try { await act(w, at) } finally { await w.st.close(); fs.rmSync(at.home, { recursive: true, force: true }) }
  }

  test(`#5162 ${name} 開關打開：帳本收、認領、標完成，已讀與做到哪下一輪回報`, scene({}, async (w, at) => {
    w.pair('dm-1'); w.group('g1')
    assert.equal((await at.poll()).code, 0)
    w.say('dm-1', '第一封'); w.say('dm-1', '第二封'); w.say('g1', '閒聊', { to: null }); w.say('g1', '@小真 幫忙')
    const got = await at.poll()
    assert.equal(got.code, 0, got.err)
    assert.equal(got.new.length, 3)
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')), [], '不再另存一份舊信箱')
    assert.equal(w.seat('dm-1').cursor.delivered_seq, 2)
    const mails = await at.list()
    assert.deepEqual(mails.map(m => m.body), ['第一封', '第二封', '@小真 幫忙'])
    assert.equal(await at.claim(mails[1].id), true)
    assert.equal(await at.claim(mails[1].id), false, '認領過的不能再認領')
    assert.equal(await at.claim(mails[0].id), true)
    await at.poll()
    assert.equal(w.seat('dm-1').read_seq, 2)
    assert.equal(w.seat('dm-1').cursor.acked_seq, 0, '領了還沒做完，不推處理書籤')
    assert.equal(await at.done(mails[1].id), true)
    await at.poll()
    assert.deepEqual(w.seat('dm-1').cursor.acked_ahead, [[2, 2]])
    assert.equal((await at.reply(mails[0].id)).status, 0)
    await at.poll()
    assert.equal(w.seat('dm-1').cursor.acked_seq, 2, '回信寄出就算處理完')
    assert.deepEqual((await at.list()).map(m => m.body), ['@小真 幫忙'])
    assert.equal((await at.poll()).new.length, 0, '沒有新信就不再叫醒')
  }))

  test(`#5162 ${name} 打開那一輪還沒有任何對話：之後來的第一封就走帳本，不進舊信箱`, scene({}, async (w, at) => {
    await at.poll()
    w.pair('dm-1')
    w.say('dm-1', '第一封')
    await at.poll()
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')), [])
    assert.equal(w.seat('dm-1').cursor.acked_seq, 0, '還沒做，不能算處理完')
    assert.equal(await at.count(), 1)
  }))

  test(`#5162 ${name} 開關關著：照舊寫信箱、照舊確認，不建立帳本資料夾`, scene({ on: false }, async (w, at) => {
    w.pair('dm-1'); w.group('g1')
    await at.poll()
    w.say('dm-1', '舊路'); w.say('g1', '@小真 舊路')
    w.calls.length = 0
    assert.equal((await at.poll()).new.length, 2)
    assert.equal(linesOf(path.join(at.home, 'inbox.jsonl')).length, 2)
    assert.deepEqual(w.calls.map(([a]) => a), ['inbox', 'ack', 'room_list', 'room_read'])
    assert.equal(fs.existsSync(path.join(at.home, 'ledger')), false)
  }))

  test(`#5162 ${name} 回報失敗、後台一時不通、開關關回去再打開：不漏不重複`, scene({}, async (w, at) => {
    w.pair('dm-1'); w.group('g1')
    await at.poll()
    for (let i = 1; i <= 120; i++) w.say('dm-1', `信${i}`)
    w.down.add('room_read')
    assert.notEqual((await at.poll()).code, 0, '後台不通要講得出來')
    w.down.clear()
    assert.equal((await at.poll()).new.length, 120)
    assert.deepEqual(linesOf(path.join(at.home, 'ledger/rooms/dm-1.jsonl')).map(r => r.seq), Array.from({ length: 120 }, (_, i) => i + 1))
    const first = w.rooms.get('dm-1').messages[0].legacy, second = w.rooms.get('dm-1').messages[1].legacy
    w.down.add('room_ack')
    await at.done(first)
    await at.poll()
    assert.equal(w.seat('dm-1').cursor.acked_seq, 0)
    w.down.clear()
    w.on = false
    w.say('g1', '@小真 關著時')
    await at.poll()
    const stored = linesOf(path.join(at.home, 'inbox.jsonl')).map(m => m.id)
    assert.equal(stored.includes(first), false, '做完的只確認、不重收')
    assert.equal(stored.length, 120, '沒做完的照舊存一份，加上群組那則')
    assert.equal(await at.done(second), true)
    assert.equal(await at.done(`room:g1:1:${NODE}~小真`), true)
    w.on = true
    await at.poll()
    assert.deepEqual(linesOf(path.join(at.home, 'done.jsonl')).map(d => d.id), [second, `room:g1:1:${NODE}~小真`])
    assert.equal(await at.count(), 118)
    assert.equal(stateOf(at.home, 'g1').seats['p:p_1'].cursor.acked_seq, 1, '關著時做完的，帳本也補記')
    const legacy = () => w.rooms.get('dm-1').messages.at(-1).legacy
    w.say('dm-1', '最後一封')
    await at.poll()
    w.down.add('room_ack')
    assert.equal(await at.done(legacy()), true)
    await at.poll()
    assert.deepEqual(w.seat('dm-1').cursor.acked_ahead, [])
    w.down.clear()
    await at.poll()
    assert.deepEqual(w.seat('dm-1').cursor.acked_ahead, [[121, 121]], '上一輪沒回報成的，下一輪補')
  }))

  test(`#5162 ${name} 吃後台真的回的那一份：交出來的信和舊信箱逐欄相同`, scene({}, async (w, at) => {
    const zero = { read_seq: 0, cursor: { delivered_seq: 0, acked_seq: 0, acked_ahead: [] } }
    w.st.extra = (action, p) => {
      if (action === 'inbox') return [200, { messages: SAMPLE.inbox }]
      if (action === 'room_list') return [200, { dm_rooms: true, rooms: [], pairs: SAMPLE.reads.flatMap(r => r.views.map(v => ({ room: r.room, key: v.id, last_seq: r.last_seq, visible_from_seq: 0, ...zero }))) }]
      if (action === 'room_read' && p.by_node) { const r = SAMPLE.reads.find(x => x.room === p.room); return [200, { ...r, views: r.views.map(v => ({ ...v, ...zero })) }] }
      return action.startsWith('room_') || action === 'ack' ? [200, { ok: true }] : null
    }
    fs.mkdirSync(path.join(at.home, 'ledger/rooms'), { recursive: true })
    await at.poll()
    const same = ['id', 'body', 'trust', 'reply_to', 'to_agent', 'from_node', 'created_at', 'from_agent', 'expects_reply']
    const slim = m => Object.fromEntries(same.map(k => [k, m[k] ?? null]))
    const byId = (a, b) => a.id.localeCompare(b.id)
    assert.deepEqual((await at.list()).map(slim).sort(byId), SAMPLE.inbox.map(slim).sort(byId))
  }))

  test(`#5162 ${name} 金鑰失效：連續滿一小時、至少十次不被接受才清掉本機的信，中間通過一次就重算`, scene({}, async (w, at) => {
    w.pair('dm-1')
    await at.poll()
    w.say('dm-1', '一封')
    await at.poll()
    const real = w.st.extra, times = path.join(at.home, 'ledger/times.json')
    const letters = () => fs.existsSync(path.join(at.home, 'ledger/rooms/dm-1.jsonl'))
    const change = act => { const t = JSON.parse(fs.readFileSync(times, 'utf8')); act(t.refused); fs.writeFileSync(times, JSON.stringify(t)) }
    const older = ms => change(r => { r.since -= ms; r.at -= ms })
    fs.writeFileSync(path.join(at.home, 'recv.halt'), 'x')
    let refused = 0
    w.st.extra = action => (action === 'whoami' ? (refused++, [401, { error: 'unauthorized' }]) : [500, {}])
    await at.poll(); await at.poll()
    assert.equal(refused, 1, '隔不到六分鐘不再問')
    for (let i = 0; i < 5; i++) { older(400_000); await at.poll() }
    assert.equal(refused, 6)
    w.st.extra = real
    older(400_000); await at.poll()
    assert.equal(JSON.parse(fs.readFileSync(times, 'utf8')).refused, undefined)
    w.st.extra = action => (action === 'whoami' ? [401, { error: 'unauthorized' }] : [500, {}])
    await at.poll()
    change(r => { r.since -= 7_200_000; r.at -= 400_000; r.times = 8 }); await at.poll()
    assert.equal(letters(), true, '滿一小時但次數不夠，不清')
    change(r => { r.since += 7_200_000; r.at -= 400_000; r.times = 20 }); await at.poll()
    assert.equal(letters(), true, '次數夠但不滿一小時，不清')
    change(r => { r.times = 1 })
    for (let i = 0; i < 8; i++) { older(400_000); await at.poll() }
    assert.equal(letters(), true, '第九次還不清')
    older(400_000); await at.poll()
    assert.equal(letters(), false)
  }))

  test(`#5162 ${name} 第一次看到群組：和不用帳本時一樣接上，之後的照收，不重複`, scene({}, async (w, at) => {
    longStanding(w)
    const got = await at.poll(), whole = make === muse
    const old = whole ? ['已讀過的', '兩天前點名', '看過的'] : []
    assert.equal(got.code, 0, got.err)
    assert.deepEqual(got.new.length, 201 + old.length)
    const texts = () => linesOf(path.join(at.home, 'ledger/rooms/g-old.jsonl')).filter(r => r.per?.['p:p_1']?.for_me).map(r => r.msg.body)
    assert.deepEqual(cursorsOf(at.home), { [`g-old|${NODE}~小真`]: 5, [`g-busy|${NODE}~小真`]: 230, [`g-quiet|${NODE}~小真`]: 1 })
    assert.ok(texts().includes('剛剛點名'))
    if (!whole) assert.deepEqual((await at.list()).map(m => m.body ?? m.preview).sort(), CAUGHT_UP)
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')), [])
    w.say('g-quiet', '之後的照收', { more: { at: ago(48) } })
    assert.equal((await at.poll()).new.length, 1)
    assert.equal((await at.poll()).new.length, 0)
  }))

  test(`#5162 ${name} 舊路收過的群組改了名字才打開帳本：接舊名字的位置；同名換了夥伴編號，沒做完的留給新編號`, scene({}, async (w, at) => {
    w.group('g1', [['小真', null]])
    w.rooms.get('g1').seats[0].id = ALONE
    for (const body of ['一', '二', '三']) w.say('g1', body)
    fs.writeFileSync(path.join(at.home, 'rooms.json'), JSON.stringify({ [`g1|${NODE}~舊名`]: 2 }))
    assert.equal((await at.poll()).new.length, 1)
    assert.deepEqual(cursorsOf(at.home), { [`g1|${NODE}~小真`]: 3 })
    w.say('g1', '四')
    await at.poll()
    const [three] = await at.list()
    assert.equal(await at.claim(three.id) && await at.done(three.id), true)
    Object.assign(w.seat('g1'), { id: 'p:p_1', partner: 'p_1' })
    w.say('g1', '五')
    await at.poll()
    assert.deepEqual((await at.list()).map(m => m.body), ['四', '五'], '做完的不再出現')
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')), [])
  }))

  for (const [what, down] of [['名單', 'room_list'], ['對話', 'room_read']]) {
    test(`#5162 ${name} 認領之後有一輪${what}讀不到：不另存一份、不替它確認、不能再認領，講得出那一輪沒讀到；恢復後照收`, scene({}, async (w, at) => {
      w.pair('dm-1'); w.group('g1')
      await at.poll()
      w.say('dm-1', '一'); w.say('g1', '二')
      await at.poll()
      const mails = await at.list()
      for (const m of mails) assert.equal(await at.claim(m.id), true)
      w.say('dm-1', '三')
      w.calls.length = 0
      w.down.add(down)
      const bad = await at.poll()
      assert.deepEqual([bad.status, bad.error], [500, `${down} failed`])
      assert.deepEqual([linesOf(path.join(at.home, 'inbox.jsonl')), w.calls.filter(([a]) => a === 'ack')], [[], []])
      w.down.clear()
      assert.equal((await at.poll()).new.length, 1)
      assert.deepEqual((await at.list()).map(m => m.body), ['一', '二', '三'])
      for (const m of mails) assert.equal(await at.claim(m.id), false, '領過的還是領過的')
    }))
  }

  test(`#5162 ${name} 後台講過開關關了，之後名單讀不到：照舊從信箱收`, scene({}, async (w, at) => {
    w.pair('dm-1')
    await at.poll()
    w.on = false
    await at.poll()
    w.say('dm-1', '關掉後的')
    w.down.add('room_list')
    await at.poll()
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')).map(m => m.body), ['關掉後的'])
  }))

  test(`#5162 ${name} 有別的程式在寫本機帳本：帳本裡的對話留給它，不從信箱另存一份`, scene({}, async (w, at) => {
    w.pair('dm-1')
    await at.poll()
    fs.writeFileSync(path.join(at.home, 'ledger/node.writer.pid'), JSON.stringify({ pid: process.pid, start: null }))
    w.say('dm-1', '一'); w.pair('dm-2', '小真', 'p_1'); w.say('dm-2', '不在帳本裡的')
    await at.poll()
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')).map(m => m.body), ['不在帳本裡的'])
  }))

  test(`#5162 ${name} 這一輪中途出錯：還沒輪到的對話仍算帳本的，後台不給讀的那個照舊收`, scene({}, async (w, at) => {
    for (const id of ['dm-1', 'dm-2', 'dm-3']) w.pair(id)
    await at.poll()
    for (const id of ['dm-1', 'dm-2', 'dm-3']) w.say(id, id)
    const real = w.st.extra
    w.st.extra = (action, p) => {
      if (action === 'room_read' && p.by_node && p.room === 'dm-1') return [403, { error: 'not_member' }]
      if (action === 'room_read' && p.by_node && p.room === 'dm-2') return [200, { messages: [], views: [] }]
      return real(action, p)
    }
    await at.poll()
    assert.deepEqual(linesOf(path.join(at.home, 'inbox.jsonl')).map(m => m.body), ['dm-1'])
    w.st.extra = real
    await at.poll()
    assert.deepEqual((await at.list()).map(m => m.body).sort(), ['dm-1', 'dm-2', 'dm-3'])
  }))

  test(`#5162 ${name} 第四次退回就放棄：替寄件人寄一封失敗通知，前三次不寄`, scene({}, async (w, at) => {
    w.pair('dm-1')
    await at.poll()
    w.say('dm-1', '一封')
    await at.poll()
    const [mail] = await at.list(), events = path.join(at.home, 'ledger/rooms/dm-1.ledger.jsonl')
    for (let n = 1; n <= 4; n++) {
      assert.equal(await at.claim(mail.id), true, `第 ${n} 次認領`)
      await at.fail(mail.id)
      assert.equal(w.st.sent.length, n === 4 ? 1 : 0, `第 ${n} 次退回之後`)
      fs.writeFileSync(events, linesOf(events).map(e => JSON.stringify({ ...e, at: e.at - 86_400_000, ...(e.until ? { until: e.until - 86_400_000 } : {}) }) + '\n').join(''))
    }
    const [told] = w.st.sent
    assert.deepEqual([told.to_node, told.to_agent, told.reply_to, told.expects_reply, told.from_agent], ['W', 'W-主線', mail.id, false, '小真'])
    assert.match(told.body, /^\[收發室\] 轉交給 小真 失敗：交出去四次都沒有做完/)
    await at.poll()
    assert.equal(w.st.sent.length, 1)
  }))

  for (const [reason, left, what] of [['revoked', false, '馬上清掉'], ['unknown', true, '不清、不再問']]) {
    test(`#5162 ${name} 金鑰被拒，後台說是 ${reason}：本機的信${what}`, scene({}, async (w, at) => {
      w.pair('dm-1')
      await at.poll()
      w.say('dm-1', '一封')
      await at.poll()
      const times = path.join(at.home, 'ledger/times.json')
      fs.writeFileSync(path.join(at.home, 'recv.halt'), 'x')
      let asked = 0
      w.st.extra = action => { if (action === 'whoami') asked++; return [401, { error: 'unauthorized', reason }] }
      await at.poll()
      if (left) {
        const t = JSON.parse(fs.readFileSync(times, 'utf8'))
        t.refused.at -= 86_400_000
        fs.writeFileSync(times, JSON.stringify(t))
      }
      await at.poll()
      assert.deepEqual([fs.existsSync(path.join(at.home, 'ledger/rooms/dm-1.jsonl')), asked], [left, 1])
    }))
  }
}

const NO_FULL_DISK = process.platform === 'win32' ? '這個系統沒有單一檔案大小上限可以借用' : false
const LONG = '長信'.repeat(3000)
const inCloud = act => async () => {
  const w = await world(), at = cloud(w)
  try { await act(w, at) } finally { await w.st.close(); fs.rmSync(at.home, { recursive: true, force: true }) }
}

test('#8601 poll.py 帳本開著、磁碟快滿：摘要照印、先寫進帳本的照樣叫醒、不留半封、寫不進去的不確認；清出空間後只補收沒叫過的', { skip: NO_FULL_DISK }, inCloud(async (w, at) => {
  w.pair('dm-1'); w.pair('dm-2')
  await at.poll()
  w.say('dm-1', '先到的短信'); w.say('dm-2', '同一個對話的短信'); w.say('dm-2', LONG)
  const [a, b, c] = [...w.rooms.get('dm-1').messages, ...w.rooms.get('dm-2').messages].map(m => m.legacy)
  const full = await at.pollFull(4)
  assert.deepEqual([full.code, full.new_count, full.new.map(m => m.id)], [4, 2, [a, b]], full.err)
  assert.match(full.error, /inbox write failed/)
  assert.doesNotMatch(full.err, /Traceback/)
  assert.deepEqual([linesOf(path.join(at.home, 'inbox.jsonl')).map(m => m.id), linesOf(path.join(at.home, 'ledger/rooms/dm-2.jsonl'))], [[b], []])
  assert.deepEqual(w.seat('dm-2').cursor, { delivered_seq: 0, acked_seq: 0, acked_ahead: [] }, '寫不進去的不能跟後台說收到')
  const ok = await at.poll()
  assert.deepEqual([ok.code, ok.new.map(m => m.id)], [0, [c]], ok.err)
  assert.deepEqual((await at.list()).map(m => m.body), ['先到的短信', '同一個對話的短信', LONG])
  assert.equal((await at.poll()).new_count, 0)
}))

test('#8601 poll.py 帳本收好了、群組位置寫不進去：摘要照印、收好的照樣叫醒，清出空間後不再叫一次', { skip: NO_FULL_DISK }, inCloud(async (w, at) => {
  w.group('g1')
  await at.poll()
  fs.writeFileSync(path.join(at.home, 'rooms.json'), JSON.stringify({ [`g1|${NODE}~小真`]: 0, ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`old-${i}|${NODE}~小真`, i])) }))
  w.say('g1', '@小真 幫忙')
  const full = await at.pollFull(4), id = `room:g1:1:${NODE}~小真`
  assert.deepEqual([full.code, full.new.map(m => m.id)], [4, [id]], full.err)
  assert.match(full.error, /inbox write failed/)
  assert.deepEqual(fs.readdirSync(at.home).filter(n => n.endsWith('.tmp')), [])
  const ok = await at.poll()
  assert.deepEqual([ok.code, ok.new], [0, []], ok.err)
  assert.deepEqual((await at.list()).map(m => m.body), ['@小真 幫忙'])
}))

test('#8601 poll.py 信都收進帳本之後，帳本自己的時間檔寫不進去：收好的照樣叫醒，不另存一份、不替還沒做的信確認', inCloud(async (w, at) => {
  w.pair('dm-1')
  await at.poll()
  const times = path.join(at.home, 'ledger/times.json'), real = w.st.extra
  fs.rmSync(times)
  w.st.extra = (action, p) => { if (action === 'room_read' && p.by_node) fs.mkdirSync(times, { recursive: true }); return real(action, p) }
  w.say('dm-1', '一封')
  const got = await at.poll()
  assert.deepEqual([got.new_count, linesOf(path.join(at.home, 'inbox.jsonl')), w.seat('dm-1').cursor.acked_seq], [1, [], 0], got.err)
  fs.rmdirSync(times)
  w.st.extra = real
  assert.deepEqual([(await at.poll()).new_count, await at.count()], [0, 1])
}))

test('#5162 poll.py 一個對話收到一半後台不給讀，剩下的照舊收：同一封只報一次', inCloud(async (w, at) => {
  w.pair('dm-1')
  await at.poll()
  for (let i = 1; i <= 120; i++) w.say('dm-1', `信${i}`)
  const real = w.st.extra
  w.st.extra = (action, p) => (p.by_node && p.since === 100 ? [403, { error: 'not_member' }] : real(action, p))
  const got = await at.poll()
  assert.deepEqual([got.new_count, new Set(got.new.map(m => m.id)).size], [120, 120], got.err)
}))

test('#7520 poll.py 第一次看到群組，一天前的點名多到超過一頁：後面一天內的照收', inCloud(async (w, at) => {
  w.group('g-long')
  for (let i = 0; i < 130; i++) w.say('g-long', '兩天前點名', { more: { at: ago(48) } })
  w.say('g-long', '剛剛點名')
  const got = await at.poll()
  assert.deepEqual([got.new.map(m => m.id), cursorsOf(at.home)], [[`room:g-long:131:${NODE}~小真`], { [`g-long|${NODE}~小真`]: 131 }], got.err)
}))

test('#8498 poll.py 帳本收的信，印出的寄件人名字一樣先清理，帳本存原本的', inCloud(async (w, at) => {
  const from_agent = ' 小明\t二號\u200b\n'
  w.pair('dm-1')
  await at.poll()
  w.say('dm-1', '一封', { more: { letter: { kind: null, trust: 'member', reply_to: null, to_agent: '小真', from_node: 'w\u20289', from_agent } } })
  const [mail] = (await at.poll()).new
  assert.deepEqual([mail.from_node, mail.from_agent], ['w 9', '小明 二號'])
  assert.equal((await at.list())[0].from_agent, from_agent)
}))

test('#5162 poll.py 少放帳本那幾支檔：照舊收信，不漏', async () => {
  const w = await world(), at = cloud(w)
  try {
    for (const f of PY) fs.rmSync(path.join(at.home, f))
    w.pair('dm-1')
    w.say('dm-1', '一封')
    const got = await at.poll()
    assert.equal(got.code, 0)
    assert.match(got.err, /本機帳本打不開，照舊收信/)
    assert.equal(linesOf(path.join(at.home, 'inbox.jsonl')).length, 1)
  } finally { await w.st.close(); fs.rmSync(at.home, { recursive: true, force: true }) }
})

test('#5162 Muse 累積 61 封時預設只回 5 封清單；認領要帶對的 token 才能標完成；做不成的可以退回', async () => {
  const w = await world(), at = muse(w)
  try {
    w.pair('dm-1')
    await at.poll()
    for (let i = 1; i <= 61; i++) w.say('dm-1', `信${i}`)
    await at.poll()
    const { result } = await at.cli()
    assert.deepEqual([result.undone_total, result.shown, result.messages[0].body], [61, 5, undefined])
    const { id } = result.messages[0]
    const { token } = (await at.cli('claim', id)).result
    assert.equal((await at.cli('list', '--id', id)).result.messages[0].claimed, true)
    assert.match((await at.cli('done', id, '--token', 'wrong')).result.error, /--token/)
    assert.equal((await at.cli('fail', id, '--token', token, '--why', '沒做成')).status, 200)
    assert.match((await at.cli('claim', id)).result.error, /還沒到可以再試/)
    assert.equal((await at.cli('done', id)).status, 200)
    assert.match((await at.cli('claim', id)).result.error, /已處理過/)
    assert.equal(stateOf(at.home, 'dm-1').seats['p:p_1'].label, '小真')
  } finally { await w.st.close(); fs.rmSync(at.home, { recursive: true, force: true }) }
})

test('#5162 Muse 叫醒看得到帳本裡的信：沒認領的才算，收信那一輪中途被停也不漏；群組門鈴不用再補問', async () => {
  const w = await world(), at = muse(w)
  const wake = async () => { const r = await runPython(['-c', `import sys, time; sys.path.insert(0, ${JSON.stringify(MUSE)}); import resident; print(resident.count_to_wake(${JSON.stringify(at.home)}, [], time.time() + 90000 * int(sys.argv[1])))`, String(wake.day = (wake.day ?? -1) + 1)], at.env); assert.equal(r.status, 0, r.stderr); return Number(r.stdout) }
  try {
    w.pair('dm-1'); w.group('g1')
    await at.poll()
    w.say('dm-1', '一封'); w.say('g1', '閒聊', { to: null })
    assert.equal((await at.poll()).rooms_moved, true)
    assert.equal((await at.poll()).rooms_moved, false)
    assert.equal(await wake(), 1)
    const [{ id }] = await at.list()
    await at.claim(id)
    assert.equal(await wake(), 0, '認領中的不叫')
    await at.done(id)
    assert.equal(await wake(), 0)
  } finally { await w.st.close(); fs.rmSync(at.home, { recursive: true, force: true }) }
})
