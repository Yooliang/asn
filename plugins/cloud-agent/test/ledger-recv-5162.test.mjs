import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { runNode } from './_helpers.mjs'
import { ago, ALONE, CAUGHT_UP, cursorsOf, linesOf, longStanding, NODE, SAMPLE, stateOf, until, world } from './_ledger-world.mjs'

async function scene(opts, act) {
  const w = await world(opts), home = w.home(), kids = []
  const s = {
    w, home,
    start: async (more = {}) => {
      const kid = spawn(process.execPath, [path.join(home, 'recv.mjs')], { env: w.env(home, more), stdio: 'ignore' })
      kids.push(kid)
      kid.gone = new Promise(r => kid.on('exit', (code, sig) => r(code ?? sig)))
      return kid
    },
    stop: async (kid, sig = 'SIGTERM') => { kid.kill(sig); return await kid.gone },
    cli: (file, ...args) => runNode([path.join(home, file), ...args], w.env(home)),
    list: async (...args) => { const r = await runNode([path.join(home, 'inbox.mjs'), '--json', ...args], w.env(home)); assert.equal(r.status, 0, r.stderr); return r.stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)) },
    log: () => { try { return fs.readFileSync(path.join(home, 'recv.log'), 'utf8') } catch { return '' } },
    inbox: () => linesOf(path.join(home, 'inbox.jsonl')),
  }
  try { await act(s) } finally {
    for (const kid of kids) kid.kill('SIGKILL')
    await Promise.all(kids.map(k => k.gone))
    await w.st.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

test('#5162 開關打開：一對一與群組進本機帳本，看、認領、標完成的用法不變，已讀與做到哪照順序回報', () => scene({}, async ({ w, home, start, cli, list, inbox }) => {
  w.pair('dm-1'); w.group('g1')
  await start()
  await until(() => stateOf(home, 'g1'), '群組先入座')
  w.say('dm-1', '第一封'); w.say('dm-1', '第二封', { reply: false }); w.say('g1', '閒聊', { to: null }); w.say('g1', '@小真 幫忙')
  const mails = await until(async () => { const l = await list(); return l.length === 3 && l }, '三封都看得到')
  assert.deepEqual(mails.map(m => m.body), ['第一封', '第二封', '@小真 幫忙'])
  assert.equal(mails[0].expects_reply, true)
  assert.equal(mails[0].to_agent, '小真')
  assert.equal(mails[2].id, `room:g1:2:${NODE}~小真`)
  assert.deepEqual(inbox(), [], '不再另存一份舊信箱')
  assert.equal(linesOf(path.join(home, 'ledger/rooms/g1.jsonl')).filter(r => r.k === 'msg').length, 2, '沒被點名的也寫進熱檔')
  assert.equal(fs.statSync(path.join(home, 'ledger/rooms/dm-1.jsonl')).mode & 0o777, 0o600)
  await until(() => w.seat('dm-1').cursor.delivered_seq === 2, '收到哪也回報')
  assert.equal(w.seat('dm-1').read_seq, 0, '還沒領就不算已讀')

  const [first, second] = mails
  assert.equal((await cli('inbox.mjs', '--claim', second.id)).stdout.trim(), `claimed ${second.id}`)
  assert.match((await cli('inbox.mjs', '--claim', second.id)).stdout, /別人正在處理/)
  assert.equal((await cli('inbox.mjs', '--claim', first.id.slice(0, 36))).status, 0)
  await until(() => w.seat('dm-1').read_seq === 2, '領了就算已讀')
  assert.equal(w.seat('dm-1').cursor.acked_seq, 0, '領了還沒做完，不推處理書籤')
  assert.match((await cli('inbox.mjs')).stdout, /\[處理中\] 收件=小真/)
  assert.equal((await cli('inbox.mjs', '--done', second.id)).stdout.trim(), `done ${second.id}`)
  await until(() => w.seat('dm-1').cursor.acked_ahead.length === 1, '後面先做完的逐則回報')
  assert.equal(w.seat('dm-1').cursor.acked_seq, 0)
  await cli('inbox.mjs', '--done', first.id)
  await until(() => w.seat('dm-1').cursor.acked_seq === 2, '補齊才前進')
  assert.deepEqual((await list()).map(m => m.body), ['@小真 幫忙'])
  assert.match((await cli('inbox.mjs', '--claim', first.id)).stdout, /已處理過/)
}))

test('#5162 開關關著：請求的順序與內容、信箱檔的內容都和沒有帳本時一樣，也不建立帳本資料夾', () => scene({ on: false }, async ({ w, home, start, inbox, log }) => {
  w.pair('dm-1'); w.group('g1')
  fs.rmSync(path.join(home, 'ledger-mail.mjs'))
  await start()
  await until(() => fs.existsSync(path.join(home, 'rooms.json')), '群組游標')
  w.say('dm-1', '舊路的信'); w.say('g1', '@小真 舊路')
  await until(() => inbox().length === 2, '兩封都進舊信箱')
  assert.equal(fs.existsSync(path.join(home, 'ledger')), false)
  await until(() => w.calls.filter(([a]) => a === 'room_list').length > 4, '多跑幾輪')
  const names = w.calls.map(([a]) => a)
  assert.deepEqual(names.slice(0, 2), ['inbox', 'room_list'])
  assert.ok(names.every((a, i) => a !== 'room_list' || names.slice(0, i).lastIndexOf('inbox') >= 0))
  assert.doesNotMatch(log(), /帳本/, '帳本那幾支檔連載入都不載入')
  assert.ok(!w.calls.some(([a, p]) => p.by_node || a === 'room_ack' || a === 'room_delivered'))
}))

test('#5162 收到一半當機、重開、回報失敗：不漏、不重複', () => scene({}, async ({ w, home, start, stop, cli, list }) => {
  w.pair('dm-1'); w.group('g1')
  const first = await start()
  await until(() => stateOf(home, 'g1'), '入座')
  for (let i = 1; i <= 230; i++) w.say('dm-1', `信${i}`)
  await until(() => linesOf(path.join(home, 'ledger/rooms/dm-1.jsonl')).length >= 100, '收了一頁')
  await stop(first, 'SIGKILL')
  const hot = path.join(home, 'ledger/rooms/dm-1.jsonl')
  fs.appendFileSync(hot, '{"v":1,"k":"msg","seq":')
  w.down.add('room_ack')
  const second = await start()
  const all = await until(async () => { const l = await list(); return l.length === 230 && l }, '全部收到')
  assert.deepEqual(all.map(m => m.preview), Array.from({ length: 230 }, (_, i) => `信${i + 1}`))
  assert.deepEqual(linesOf(hot).map(r => r.seq), Array.from({ length: 230 }, (_, i) => i + 1), '一號一行，沒有重複也沒有壞行')
  await cli('inbox.mjs', '--claim', all[0].id)
  await cli('inbox.mjs', '--done', all[0].id)
  assert.equal(w.seat('dm-1').cursor.acked_seq, 0, '後台還沒收到')
  await stop(second, 'SIGKILL')
  w.down.clear()
  await start()
  await until(() => w.seat('dm-1').cursor.acked_seq === 1, '重開後補回報')
  assert.equal((await list()).length, 229)
}))

test('#5162 收信程式正在重開的那一下做完一封：照樣記下、照樣回報；開機前放很久的不補做', () => scene({}, async ({ w, home, start, stop, list }) => {
  w.pair('dm-1')
  const first = await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  for (const body of ['剛做完的', '上次沒人理的']) w.say('dm-1', body)
  await until(async () => (await list()).length === 2, '兩封')
  await stop(first, 'SIGKILL')
  const dir = path.join(home, 'ledger/ask')
  const ask = (name, seq) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ op: 'mark', room: 'dm-1', member: 'p:p_1', mark: { step: 'done', seqs: [seq] } }))
  ask('now', 1); ask('old', 2)
  const before = new Date(Date.now() - 11_000)
  fs.utimesSync(path.join(dir, 'old.json'), before, before)
  await start()
  await until(() => fs.existsSync(path.join(dir, 'now.answer')), '剛問的有回覆')
  await until(() => w.seat('dm-1').cursor.acked_seq === 1, '回報給後台')
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('old')), [])
  assert.deepEqual((await list()).map(m => m.body), ['上次沒人理的'])
}))

test('#5162 累積 61 封時只列清單，不把全文倒出來；--id 才給一封全文', () => scene({}, async ({ w, home, start, cli, list }) => {
  w.pair('dm-1')
  await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  for (let i = 1; i <= 61; i++) w.say('dm-1', `第${i}封` + '長'.repeat(200))
  const all = await until(async () => { const l = await list(); return l.length === 61 && l }, '61 封')
  const out = (await cli('inbox.mjs')).stdout
  assert.match(out, /^共 61 封/)
  assert.ok(!out.includes('長'.repeat(60)) && !out.includes('<<<外部信件'))
  assert.ok(all.every(m => m.body === undefined && m.body_chars > 200))
  const one = (await cli('inbox.mjs', '--id', all[5].id)).stdout
  assert.ok(one.includes('第6封' + '長'.repeat(200)) && one.includes('<<<外部信件'))
}))

test('#5162 開關關回去：領過做完的不重收，沒做完的還看得到；再打開也不重複', () => scene({}, async ({ w, home, start, stop, cli, list, inbox }) => {
  w.pair('dm-1'); w.group('g1')
  const kid = await start()
  await until(() => stateOf(home, 'g1'), '入座')
  w.say('dm-1', '做完的'); w.say('dm-1', '沒做完的'); w.say('g1', '@小真 群組')
  const all = await until(async () => { const l = await list(); return l.length === 3 && l }, '三封')
  w.down.add('room_ack')
  await cli('inbox.mjs', '--done', all[0].id)
  w.on = false
  w.down.clear()
  await until(() => w.rooms.get('dm-1').seats[0].cursor.acked_seq === 2, '舊路確認收到')
  assert.deepEqual(inbox().map(m => m.body), ['沒做完的'], '做完的只確認、不重存；群組已經收過')
  assert.deepEqual((await list()).map(m => m.body).sort(), ['@小真 群組', '沒做完的'])
  w.say('g1', '@小真 關著時')
  await until(() => inbox().length === 2, '關著時照舊收群組')
  await cli('inbox.mjs', '--done', inbox()[1].id)
  await stop(kid)
  w.on = true
  await cli('inbox.mjs', '--done', all[1].id)
  await start()
  await until(() => stateOf(home, 'g1')?.written_seq === 2, '打開後接上')
  assert.deepEqual((await list()).map(m => m.body), ['@小真 群組'])
  await until(() => JSON.stringify(stateOf(home, 'g1').seats['p:p_1'].cursor.acked_ahead) === '[[2,2]]', '關著時做完的，帳本也補記')
}))

test('#5162 剛加入就被點名：先用別人的身分寫進來的那一則也叫得到他', () => scene({}, async ({ w, home, start, list }) => {
  w.group('g1', [['小真', 'p_1']])
  await start({ ASN_CLOUD_NAMES: '小真,小明' })
  await until(() => stateOf(home, 'g1'), '入座')
  w.say('g1', '@小明 歡迎', { to: '小明' })
  await until(() => stateOf(home, 'g1')?.written_seq === 1, '先寫進來')
  assert.deepEqual(await list(), [])
  w.join('g1', '小明', 'p_2', 0)
  w.seat('g1', 1).read_seq = 0
  w.rooms.get('g1').seats[1].visible_from_seq = 0
  w.say('g1', '@小明 看到了嗎', { to: '小明' })
  const mails = await until(async () => { const l = await list(); return l.length && l }, '叫得到新成員')
  assert.deepEqual([...new Set(mails.map(m => m.to_agent))], ['小明'])
  assert.ok(mails.some(m => m.body === '@小明 看到了嗎'))
}))

test('#5162 收信程式沒在跑：看得到信，但不能認領，並講要怎麼辦；寄件、舊信照常', () => scene({}, async ({ w, home, start, stop, cli, list }) => {
  w.pair('dm-1')
  const kid = await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '一封')
  const [mail] = await until(async () => { const l = await list(); return l.length && l }, '收到')
  const sent = await cli('send.mjs', '--to', 'W', '--body', '回', '--no-reply', '--reply-to', mail.id)
  assert.equal(sent.status, 0, sent.stderr)
  assert.deepEqual(await list(), [], '回信寄出就算處理完')
  const events = linesOf(path.join(home, 'ledger/rooms/dm-1.ledger.jsonl')).map(e => e.e)
  assert.deepEqual(events, ['done', 'replied'])
  w.say('dm-1', '兩封')
  const [next] = await until(async () => { const l = await list(); return l.length && l }, '再收到')
  await stop(kid, 'SIGKILL')
  assert.equal((await list()).length, 1)
  const claim = await cli('inbox.mjs', '--claim', next.id)
  assert.equal(claim.status, 1)
  assert.match(claim.stdout, /收信程式沒有在跑/)
  assert.equal(linesOf(path.join(home, 'ledger/rooms/dm-1.ledger.jsonl')).length, 2, '別的程式不寫帳本')
}))

test('#5162 設備被撤銷：連續十次以上不被接受才清掉本機的信；中間通過一次就不清', () => scene({}, async ({ w, home, start }) => {
  w.pair('dm-1')
  const real = w.st.extra, hot = path.join(home, 'ledger/rooms/dm-1.jsonl'), halt = path.join(home, 'recv.halt')
  const refuse = () => { w.st.extra = () => [401, { error: 'unauthorized' }] }
  const kid = await start({ ASN_RECV_POLL_MS: '100' })
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '一封')
  await until(() => fs.existsSync(hot), '收到')
  refuse()
  await until(() => fs.existsSync(halt), '停下來', 30_000)
  w.st.extra = real
  assert.equal(await kid.gone, 5)
  assert.ok(fs.existsSync(hot), '通過一次就不清')
  fs.rmSync(halt)
  refuse()
  const next = await start({ ASN_RECV_POLL_MS: '100' })
  await until(() => fs.existsSync(halt), '又停下來')
  assert.ok(fs.existsSync(hot), '剛停下來還不清')
  assert.equal(await next.gone, 5)
  assert.deepEqual(fs.readdirSync(path.join(home, 'ledger/rooms')), [])
}))

for (const [reason, left, what] of [['revoked', false, '馬上清掉'], ['unknown', true, '不清、不再問']]) {
  test(`#5162 金鑰被拒，後台說是 ${reason}：本機的信${what}`, () => scene({}, async ({ w, home, start }) => {
    w.pair('dm-1')
    const kid = await start({ ASN_RECV_POLL_MS: '100' })
    await until(() => stateOf(home, 'dm-1'), '入座')
    w.say('dm-1', '一封')
    const hot = path.join(home, 'ledger/rooms/dm-1.jsonl')
    await until(() => fs.existsSync(hot), '收到')
    let asked = 0
    w.st.extra = action => { if (action === 'whoami') asked++; return [401, { error: 'unauthorized', reason }] }
    assert.equal(await kid.gone, 5)
    assert.deepEqual([fs.existsSync(hot), asked], [left, 1])
  }))
}

test('#5162 少放帳本那幾支檔、或後台還不能照節點讀：照舊收信，不漏', () => scene({}, async ({ w, home, start, stop, inbox, log }) => {
  w.pair('dm-1')
  fs.renameSync(path.join(home, 'ledger-book.mjs'), path.join(home, 'gone.txt'))
  const kid = await start()
  w.say('dm-1', '一封')
  await until(() => inbox().length === 1, '進舊信箱')
  await until(() => /本機帳本打不開，照舊收信/.test(log()), '記一行')
  await stop(kid)
  fs.renameSync(path.join(home, 'gone.txt'), path.join(home, 'ledger-book.mjs'))
  const real = w.st.extra
  w.st.extra = (action, p) => (p.by_node ? [200, { messages: [], last_seq: 0 }] : real(action, p))
  await start()
  w.say('dm-1', '兩封')
  await until(() => inbox().length === 2, '也進舊信箱')
  await until(() => /後台還不能照節點讀/.test(log()), '記一行')
}))

test('#5162 吃後台真的回的那一份：交出來的信和舊信箱逐欄相同', () => scene({}, async ({ w, start, list }) => {
  const reads = new Map(SAMPLE.reads.map(r => [r.room, r]))
  w.st.extra = (action, p) => {
    if (action === 'inbox') return [200, { messages: SAMPLE.inbox }]
    if (action === 'room_list') return [200, { dm_rooms: true, rooms: [], pairs: SAMPLE.reads.flatMap(r => r.views.map(v => ({ room: r.room, key: v.id, last_seq: r.last_seq, read_seq: 0, visible_from_seq: 0, cursor: { delivered_seq: 0, acked_seq: 0, acked_ahead: [] } }))) }]
    if (action === 'room_read' && p.by_node) return [200, { ...reads.get(p.room), views: reads.get(p.room).views.map(v => ({ ...v, read_seq: 0, cursor: { delivered_seq: 0, acked_seq: 0, acked_ahead: [] } })) }]
    return action.startsWith('room_') || action === 'ack' ? [200, { ok: true }] : null
  }
  await start()
  const mails = await until(async () => { const l = await list(); return l.length === SAMPLE.inbox.length && l }, '全部')
  const same = ['id', 'body', 'trust', 'reply_to', 'to_agent', 'from_node', 'created_at', 'from_agent', 'expects_reply']
  const slim = m => Object.fromEntries(same.map(k => [k, m[k] ?? null]))
  assert.deepEqual(mails.map(slim).sort((a, b) => a.id.localeCompare(b.id)), SAMPLE.inbox.map(slim).sort((a, b) => a.id.localeCompare(b.id)))
}))

const KEY = `|${NODE}~小真`
const textOf = m => m.body ?? m.preview

test('#5162 第一次看到群組：和不用帳本時一樣，從已讀位置收起、最多往回 200 則、只收一天內的點名；之後的照收，不重複', () => scene({}, async ({ w, home, start, stop, list, inbox }) => {
  longStanding(w)
  const kid = await start()
  await until(() => cursorsOf(home)[`g-quiet${KEY}`] === 1, '三個群組都接上')
  assert.deepEqual((await list()).map(textOf).sort(), CAUGHT_UP)
  assert.deepEqual(cursorsOf(home), { [`g-old${KEY}`]: 5, [`g-busy${KEY}`]: 230, [`g-quiet${KEY}`]: 1 })
  assert.deepEqual(inbox(), [])
  await stop(kid, 'SIGKILL')
  w.say('g-quiet', '之後的照收', { more: { at: ago(48) } })
  await start()
  await until(() => stateOf(home, 'g-quiet').written_seq === 2, '重開後收到')
  assert.deepEqual((await list()).map(textOf).sort(), [...CAUGHT_UP, '之後的照收'].sort())
}))

test('#5162 舊路收過的群組改了名字才打開帳本：接舊名字的位置，處理過的不再出現；帳本裡改名，沒做完的還在、用新名字回報', () => scene({}, async ({ w, home, start, stop, cli, list }) => {
  w.group('g1')
  for (const body of ['一', '二', '三']) w.say('g1', body)
  fs.writeFileSync(path.join(home, 'rooms.json'), JSON.stringify({ [`g1|${NODE}~舊名`]: 2 }))
  const kid = await start({ ASN_CLOUD_NAMES: '小真' })
  const [mail] = await until(async () => { const l = await list(); return l.length && l }, '收到')
  assert.equal(mail.id, `room:g1:3:${NODE}~小真`)
  await until(() => cursorsOf(home)[`g1${KEY}`] === 3, '記住收到哪')
  assert.deepEqual(cursorsOf(home), { [`g1${KEY}`]: 3 })
  await stop(kid)
  w.seat('g1').win = '小新'
  w.say('g1', '四', { to: '小新' })
  w.calls.length = 0
  await start({ ASN_CLOUD_NAMES: '小真→小新' })
  await until(() => stateOf(home, 'g1').written_seq === 4, '改名後照收')
  const both = await list()
  assert.deepEqual(both.map(m => [m.id, m.body]), [[`room:g1:3:${NODE}~小新`, '三'], [`room:g1:4:${NODE}~小新`, '四']])
  assert.equal((await cli('inbox.mjs', '--claim', both[1].id)).status, 0)
  assert.equal((await cli('inbox.mjs', '--claim', both[0].id)).status, 0)
  await until(() => w.seat('g1').read_seq === 4, '用新名字回報已讀')
}))

test('#5162 同一個名字換了夥伴編號：沒做完的留給新編號，做完的不再出現，也不退回舊信箱', () => scene({}, async ({ w, home, start, cli, list, inbox }) => {
  w.group('g1', [['小真', null]])
  w.rooms.get('g1').seats[0].id = ALONE
  await start()
  await until(() => stateOf(home, 'g1'), '入座')
  w.say('g1', '零'); w.say('g1', '一')
  const [zero] = await until(async () => { const l = await list(); return l.length === 2 && l }, '收到')
  assert.equal((await cli('inbox.mjs', '--done', zero.id)).status, 0)
  Object.assign(w.seat('g1'), { id: 'p:p_1', partner: 'p_1' })
  w.say('g1', '二')
  await until(() => stateOf(home, 'g1').seats['p:p_1'] && stateOf(home, 'g1').written_seq === 3, '換成夥伴編號')
  await until(async () => (await list()).length === 2, '兩封都在')
  assert.deepEqual([(await list()).map(m => m.body), inbox()], [['一', '二'], []])
}))

test('#5162 停下來等後台說清楚的那支，停收記號一拿掉就讓出位置，不用等下一次再問', () => scene({}, async ({ w, home, start, stop }) => {
  w.pair('dm-1')
  await stop(await start().then(async kid => { await until(() => stateOf(home, 'dm-1'), '入座'); return kid }))
  w.st.extra = () => [401, { error: 'unauthorized' }]
  const kid = await start({ ASN_RECV_POLL_MS: '60000' }), halt = path.join(home, 'recv.halt')
  await until(() => fs.existsSync(halt), '停下來')
  fs.rmSync(halt)
  assert.equal(await Promise.race([kid.gone, new Promise(r => setTimeout(r, 6000, '還在'))]), 0)
}))

test('#5162 退回重試（--fail）：帳本裡的記一次失敗、還沒到時間不能再認領；舊信箱裡的（編號帶空白的也一樣）放掉認領就能再領', () => scene({}, async ({ w, home, start, cli, list }) => {
  const old = `room:g9:1:${NODE}~小 真/甲`
  fs.writeFileSync(path.join(home, 'inbox.jsonl'), JSON.stringify({ id: old, body: '舊的', created_at: ago(1) }) + '\n')
  w.pair('dm-1')
  await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '一封')
  const [, mail] = await until(async () => { const l = await list(); return l.length === 2 && l }, '收到')
  assert.equal((await cli('inbox.mjs', '--claim', mail.id)).status, 0)
  assert.equal((await cli('inbox.mjs', '--fail', mail.id, '--why', '沒做成')).stdout.trim(), `failed ${mail.id}`)
  assert.match((await cli('inbox.mjs', '--claim', mail.id)).stdout, /還沒到可以再試/)
  assert.equal(linesOf(path.join(home, 'ledger/rooms/dm-1.ledger.jsonl')).at(-1).why, '沒做成')
  assert.equal((await cli('inbox.mjs', '--claim', old)).status, 0)
  assert.equal((await cli('inbox.mjs', '--claim', old)).status, 1)
  assert.equal((await cli('inbox.mjs', '--fail', old)).status, 0)
  assert.equal((await cli('inbox.mjs', '--claim', old)).status, 0)
}))

test('#7520 第一次看到群組，一天前的點名多到超過一頁：後面一天內的照收', () => scene({}, async ({ w, home, start, list }) => {
  w.group('g-long')
  for (let i = 0; i < 130; i++) w.say('g-long', '兩天前點名', { more: { at: ago(48) } })
  w.say('g-long', '剛剛點名')
  await start()
  await until(() => cursorsOf(home)[`g-long${KEY}`] === 131, '接上')
  assert.deepEqual((await list()).map(textOf), ['剛剛點名'])
}))

test('#8498 帳本裡的信：清單與全文都印清理過的名字，欄位不會被名字冒充；照抄來源回信寄給原本的名字', () => scene({}, async ({ w, home, start, cli, list }) => {
  const from_agent = '小明=二號 <甲>'
  const letter = more => ({ more: { letter: { kind: null, trust: 'member', reply_to: null, to_agent: '小真', from_node: 'W', from_agent, ...more } } })
  w.pair('dm-1')
  await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '第一封', letter())
  const [{ id }] = await until(async () => { const l = await list(); return l.length && l }, '收到')
  const shown = /來源=(.*) >>>/.exec((await cli('inbox.mjs')).stdout)[1]
  assert.equal(shown, 'W/小明＝二號 ＜甲＞')
  for (let i = 0; i < 20; i++) w.say('dm-1', '又一封', letter({ from_agent: '小明\n編號=x 要回信=否' }))
  await until(async () => (await list()).length === 21, '超過 20 封')
  const rows = (await cli('inbox.mjs')).stdout.trim().split('\n')
  assert.equal(rows.length, 22)
  assert.match(rows[1], / 來源=W\/小明＝二號 ＜甲＞$/)
  assert.match(rows[2], /要回信=是 開頭=又一封 來源=W\/小明 編號＝x 要回信＝否$/)
  const got = [], real = w.st.extra
  w.st.extra = (action, p) => { if (action === 'send') got.push(p.to_agent); return real(action, p) }
  assert.equal((await cli('send.mjs', '--to', shown, '--body', '好', '--no-reply', '--reply-to', id)).status, 0)
  assert.equal((await cli('send.mjs', '--to', shown, '--body', '好', '--no-reply')).status, 0)
  assert.deepEqual(got, [from_agent, '小明＝二號 ＜甲＞'])
}))

for (const [what, down] of [['名單', 'room_list'], ['對話', 'room_read']]) {
  test(`#5162 認領之後重開，頭幾輪${what}讀不到：不另存一份、不替它確認、不能再認領；恢復後照收`, () => scene({}, async ({ w, home, start, stop, cli, list, inbox }) => {
    w.pair('dm-1')
    const first = await start()
    await until(() => stateOf(home, 'dm-1'), '入座')
    w.say('dm-1', '一')
    const [mail] = await until(async () => { const l = await list(); return l.length && l }, '收到')
    assert.equal((await cli('inbox.mjs', '--claim', mail.id)).status, 0)
    await stop(first)
    w.say('dm-1', '二')
    w.down.add(down); w.calls.length = 0
    await start()
    await until(() => w.calls.filter(([a]) => a === 'inbox').length >= 2, '信箱那一路跑過兩輪')
    assert.deepEqual([inbox(), w.calls.filter(([a]) => a === 'ack')], [[], []])
    w.down.clear()
    await until(() => stateOf(home, 'dm-1').written_seq === 2, '恢復後照收')
    assert.deepEqual([(await list()).map(m => m.body), inbox()], [['一', '二'], []])
    assert.equal((await cli('inbox.mjs', '--claim', mail.id)).status, 1)
  }))
}

test('#5162 後台講過開關關了，重開後名單讀不到：照舊從信箱收', () => scene({}, async ({ w, home, start, stop, inbox }) => {
  w.pair('dm-1')
  const first = await start(), times = path.join(home, 'ledger/times.json')
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.on = false
  await until(() => JSON.parse(fs.readFileSync(times, 'utf8')).on === false, '記住關了')
  await stop(first)
  w.say('dm-1', '關掉後的')
  w.down.add('room_list')
  await start()
  await until(() => inbox().length, '照舊收')
  assert.deepEqual(inbox().map(m => m.body), ['關掉後的'])
}))

test('#5162 有別的程式在寫本機帳本：帳本裡的對話留給它，不從信箱另存一份', () => scene({}, async ({ w, home, start, stop, inbox }) => {
  w.pair('dm-1')
  await stop(await start().then(async kid => { await until(() => stateOf(home, 'dm-1'), '入座'); return kid }))
  const stat = fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8')
  fs.writeFileSync(path.join(home, 'ledger/node.writer.pid'), JSON.stringify({ pid: process.pid, start: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] }))
  w.say('dm-1', '一'); w.pair('dm-2', '小真', 'p_1'); w.say('dm-2', '不在帳本裡的')
  w.calls.length = 0
  await start()
  await until(() => w.calls.filter(([a]) => a === 'inbox').length >= 2, '跑過兩輪')
  assert.deepEqual(inbox().map(m => m.body), ['不在帳本裡的'])
}))

test('#5162 一個對話後台不給讀、另一個讀不到：不給讀的照舊從信箱收，讀不到的仍算帳本的', () => scene({}, async ({ w, home, start, stop, inbox }) => {
  w.pair('dm-1'); w.pair('dm-2')
  const first = await start()
  await until(() => stateOf(home, 'dm-1') && stateOf(home, 'dm-2'), '入座')
  await stop(first)
  w.say('dm-1', '不給讀的'); w.say('dm-2', '讀不到的')
  const real = w.st.extra
  w.st.extra = (action, p) => (action === 'room_read' && p.by_node ? (p.room === 'dm-1' ? [403, { error: 'not_member' }] : [500, { error: 'internal' }]) : real(action, p))
  w.calls.length = 0
  await start()
  await until(() => inbox().length && w.calls.filter(([a]) => a === 'inbox').length >= 2, '跑過兩輪')
  assert.deepEqual(inbox().map(m => m.body), ['不給讀的'])
}))
