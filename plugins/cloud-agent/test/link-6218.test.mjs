import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FAKE_KEY, U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { sleep } from './_helpers.mjs'
import { linkWorld, mailFrame } from './_link-world.mjs'

const SEQ = 1_766_542_269
const ON = { ASN_CLOUD_LINK: '1' }
const LINK_CODE = ['link.mjs', 'link-core.mjs', 'link-line.mjs']
const ids = w => w.rows().map(r => r.id)
const run = (name, options, fn) => test(name, async () => {
  const w = await linkWorld(options)
  try { await fn(w) } finally { await w.close() }
})
const settled = async w => {
  const conn = await w.linked(1)
  const first = w.st.mail(1)
  conn.push(mailFrame(SEQ, first))
  await w.until(() => w.cursor()?.cursor === SEQ, '第一則處理完')
  await w.quiet()
  return conn
}

const STARTUP = ['ack', 'asn_presence', 'inbox', 'partner_claim', 'partner_op_pending', 'partner_sync', 'room_list', 'roster', 'whoami']
const SLOW_ROOMS = { 'recv.mjs': code => code.replace('async function roomList() {\n', '$&  await new Promise(done => setTimeout(done, 900))\n') }
for (const [value, edit] of [[undefined, {}], ['0', {}], ['true', {}], ['true', SLOW_ROOMS]]) {
  run(`#6218 旗標沒開（${value ?? '沒設'}${edit === SLOW_ROOMS ? '，#8963 機器慢、群組名單晚點才問' : ''}）：不換憑證、不連常駐層、不寫游標，連線層的檔沒放也照常收信`, { env: value ? { ASN_CLOUD_LINK: value } : {}, omit: LINK_CODE, edit }, async w => {
    w.st.mail(1)
    await w.until(() => STARTUP.every(action => w.count(action) > 0), '啟動那一輪每一種請求都問過')
    await w.quiet()
    assert.deepEqual(ids(w), [U(1)])
    assert.deepEqual([w.count('link_token'), w.conns.length, w.cursor()], [0, 0, null])
    assert.doesNotMatch(w.log(), /即時連線|link unavailable/)
    assert.deepEqual([...new Set(w.st.reqs.map(r => r.action))].sort(), STARTUP)
    if (edit === SLOW_ROOMS) assert.match(fs.readFileSync(w.file('recv.mjs'), 'utf8'), /setTimeout\(done, 900\)/)
  })
}

run('#6218 旗標開：憑證放子協定標頭、真的 Worker 驗過才連；內容直接寫檔再確認，不再拉信；憑證與金鑰不進紀錄與檔案', { env: ON }, async w => {
  const conn = await settled(w)
  assert.equal(conn.url, '/link')
  assert.deepEqual(conn.got[1], { v: 1, t: 'resume', cursor: 0 })
  const pulls = w.count('inbox')
  conn.push(mailFrame(SEQ + 1, w.st.mail(2, { body: '直接送到的內文' })))
  await w.until(() => w.st.acks.flat().includes(U(2)), '確認收到')
  assert.equal(w.rows().at(-1).body, '直接送到的內文')
  assert.deepEqual(w.ackedBeforeStored, [])
  await w.until(() => w.cursor().cursor === SEQ + 1, '游標跟上')
  assert.deepEqual(w.cursor(), { node: 'cloudx', cursor: SEQ + 1 })
  assert.equal(w.count('inbox'), pulls)
  conn.push(mailFrame(SEQ + 1, w.st.mails[1]))
  await w.quiet()
  assert.deepEqual(ids(w), [U(1), U(2)])
  const written = fs.readdirSync(w.home).filter(f => fs.statSync(w.file(f)).isFile()).map(f => fs.readFileSync(w.file(f), 'utf8')).join('\n')
  assert.ok(!written.includes(conn.token) && !written.includes(FAKE_KEY))
})

run('#6218 斷線重連：補完才處理新送來的，斷線期間的信在前、不丟不重複', { env: ON }, async w => {
  const conn = await settled(w)
  conn.drop()
  w.st.mail(2)
  let release
  w.st.inboxGate = new Promise(r => { release = r })
  const before = w.count('inbox')
  await w.until(() => w.conns.length === 2 && w.count('inbox') > before, '重連後補拉')
  w.conns[1].push(mailFrame(SEQ + 1, w.st.mail(3)))
  await sleep(300)
  assert.deepEqual(ids(w), [U(1)])
  release()
  await w.until(() => ids(w).length === 3, '兩封都收到')
  await w.until(() => w.cursor().cursor === SEQ + 1, '游標跟上')
  await w.quiet()
  assert.deepEqual(ids(w), [U(1), U(2), U(3)])
  assert.deepEqual(w.st.mails.filter(m => !m.acked), [])
  assert.equal(w.cursor().cursor, SEQ + 1)
  const pulls = w.count('inbox')
  w.conns[1].push(mailFrame(SEQ + 2, w.st.mail(4)))
  await w.until(() => ids(w).includes(U(4)), '補完之後直接收')
  assert.equal(w.count('inbox'), pulls)
})

run('#6218 拉信途中斷線重連：舊那一輪拉完不算補完，新一輪補完前不直接收新送來的', { env: ON }, async w => {
  const conn = await settled(w)
  const gate = () => { let release; w.st.inboxGate = new Promise(r => { release = r }); return release }
  const before = w.count('inbox')
  const releaseOld = gate()
  conn.push({ v: 1, t: 'bell', kind: 'mail' })
  await w.until(() => w.count('inbox') === before + 1, '舊一輪開始拉')
  conn.drop()
  await w.until(() => w.conns.length === 2 && w.log().split('先補拉一次').length > 2, '重連')
  w.st.mail(2)
  const releaseNew = gate()
  releaseOld()
  await w.until(() => w.count('inbox') === before + 2, '新一輪開始拉')
  w.conns[1].push(mailFrame(SEQ + 1, w.st.mail(3)))
  await sleep(300)
  assert.deepEqual(ids(w), [U(1)])
  releaseNew()
  await w.until(() => w.cursor().cursor === SEQ + 1, '游標跟上')
  assert.deepEqual(ids(w), [U(1), U(2), U(3)])
})

run('#6218 序號跳號：整批重拉一次補齊，之後照樣直接收', { env: ON }, async w => {
  const conn = await settled(w)
  const pulls = w.count('inbox')
  w.st.mail(2)
  conn.push(mailFrame(SEQ + 2, w.st.mail(3)))
  await w.until(() => ids(w).length === 3 && w.cursor().cursor === SEQ + 2, '跳號補齊')
  await w.quiet()
  assert.equal(w.count('inbox'), pulls + 1)
  assert.equal(w.cursor().cursor, SEQ + 2)
  conn.push(mailFrame(SEQ + 3, w.st.mail(4)))
  await w.until(() => ids(w).includes(U(4)), '之後直接收')
  assert.equal(w.count('inbox'), pulls + 1)
})

run('#6218 積了超過一頁的信：連上後一路補到完，不等下一次輪詢', { env: ON }, async w => {
  const conn = await settled(w)
  conn.drop()
  for (let n = 100; n < 220; n++) w.st.mail(n)
  await w.until(() => ids(w).length === 121, '一路補完', 15_000)
  assert.equal(new Set(ids(w)).size, 121)
})

run('#6218 寫檔失敗：不確認、游標不前進；寫得進去之後補回來', { env: { ...ON, ASN_RECV_POLL_MS: '1500' } }, async w => {
  const conn = await settled(w)
  fs.renameSync(w.file('inbox.jsonl'), w.file('inbox.keep'))
  fs.mkdirSync(w.file('inbox.jsonl'))
  const acks = w.st.acks.length
  conn.push(mailFrame(SEQ + 1, w.st.mail(2)))
  await w.until(() => /即時連線：常駐連線收到的訊息沒處理成功/.test(w.log()) && /inbox write failed/.test(w.log()), '寫失敗的紀錄')
  assert.equal(w.st.acks.length, acks)
  assert.equal(w.cursor().cursor, SEQ)
  fs.rmdirSync(w.file('inbox.jsonl'))
  fs.renameSync(w.file('inbox.keep'), w.file('inbox.jsonl'))
  await w.until(() => w.st.acks.flat().includes(U(2)), '補收後確認')
  assert.deepEqual(ids(w), [U(1), U(2)])
  await w.until(() => w.cursor().cursor === SEQ + 1, '游標跟上')
})

run('#6218 前一封寫檔失敗、後一封寫成：只確認寫成的那一封', { env: { ...ON, ASN_RECV_POLL_MS: '1500' } }, async w => {
  const conn = await settled(w)
  fs.renameSync(w.file('inbox.jsonl'), w.file('inbox.keep'))
  fs.mkdirSync(w.file('inbox.jsonl'))
  conn.push(mailFrame(SEQ + 1, { ...w.st.mail(2), id: U(8) }))
  await w.until(() => /即時連線：常駐連線收到的訊息沒處理成功/.test(w.log()), '寫失敗的紀錄')
  fs.rmdirSync(w.file('inbox.jsonl'))
  fs.renameSync(w.file('inbox.keep'), w.file('inbox.jsonl'))
  await w.until(() => w.cursor().cursor === SEQ + 1, '補拉完成')
  const pulls = w.count('inbox')
  conn.push(mailFrame(SEQ + 2, w.st.mail(3)))
  await w.until(() => w.st.acks.flat().includes(U(3)), '後一封確認')
  assert.equal(w.count('inbox'), pulls)
  assert.deepEqual([w.ackedBeforeStored, w.st.acks.flat().includes(U(8)), ids(w)], [[], false, [U(1), U(2), U(3)]])
})

run('#6218 沒有序號的通知、看不懂的格式、群組都當門鈴去拉；本機指令略過並記一行', { env: ON }, async w => {
  const conn = await settled(w)
  const pulled = async (frame, action) => {
    const before = w.count(action)
    conn.push(frame)
    await w.until(() => w.count(action) > before, `${JSON.stringify(frame).slice(0, 60)} 要去拉`)
    await w.quiet()
  }
  await pulled({ v: 1, t: 'bell', kind: 'mail' }, 'inbox')
  await pulled({ v: 1, t: '新種類' }, 'inbox')
  await pulled({ ...mailFrame(SEQ + 1, w.st.mail(2)), fmt: 2 }, 'inbox')
  assert.deepEqual(ids(w), [U(1), U(2)])
  await pulled({ v: 1, t: 'msg', seq: SEQ + 2, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [{ id: U(9) }] } }, 'inbox')
  const inboxes = w.count('inbox')
  await pulled({ v: 1, t: 'msg', seq: SEQ + 3, kind: 'room', fmt: 1, a: 'room_read', b: { messages: [] } }, 'room_list')
  conn.push({ v: 1, t: 'cmd', seq: SEQ + 4, a: 'acct_switch' })
  await w.until(() => /雲端代理沒有本機指令/.test(w.log()), '指令略過')
  await w.until(() => w.cursor().cursor === SEQ + 4, '游標跟上')
  assert.equal(w.count('inbox'), inboxes)
})

run('#6218 重開後從存下的序號接，已收過的不重存', { env: ON }, async w => {
  await settled(w)
  await w.stop()
  w.start()
  const conn = await w.linked(2)
  assert.deepEqual(conn.got[1], { v: 1, t: 'resume', cursor: SEQ })
  const pulls = w.count('inbox')
  conn.push(mailFrame(SEQ + 1, w.st.mail(2)))
  await w.until(() => ids(w).length === 2, '接著收')
  assert.equal(w.count('inbox'), pulls)
})

run('#6218 換了節點代號：不沿用舊節點存下的游標，從頭補', { env: ON }, async w => {
  await settled(w)
  await w.stop()
  assert.equal(w.cursor().node, 'cloudx')
  fs.writeFileSync(w.file('link.json'), JSON.stringify({ node: '換掉前的節點', cursor: SEQ }))
  w.start()
  const conn = await w.linked(2)
  assert.deepEqual(conn.got[1], { v: 1, t: 'resume', cursor: 0 })
})

run('#6218 這個 Node 沒有內建 WebSocket：講清楚、不換憑證，照舊輪詢收信', { env: { ...ON, ASN_RECV_POLL_MS: '700' }, args: ['--no-experimental-websocket'] }, async w => {
  await w.until(() => /沒有內建 WebSocket，照舊用門鈴與輪詢收信/.test(w.log()), '說明')
  w.st.mail(1)
  await w.until(() => w.st.acks.flat().includes(U(1)), '輪詢收信')
  assert.deepEqual([w.count('link_token'), w.conns.length], [0, 0])
})

run('#6218 後台沒開放（404）：只問一次就先休息，照舊輪詢收信', { env: { ...ON, ASN_RECV_POLL_MS: '700' }, issue: async () => new Response('{"error":"not_found"}', { status: 404 }) }, async w => {
  await w.until(() => /常駐連線被後台拒絕，先只用門鈴/.test(w.log()), '被拒的紀錄')
  w.st.mail(1)
  await w.until(() => w.st.acks.flat().includes(U(1)), '輪詢收信')
  await sleep(1500)
  assert.deepEqual([w.count('link_token'), w.conns.length], [1, 0])
})

run('#6218 旗標開了但連線層的檔沒放：記一行，照舊輪詢收信', { env: { ...ON, ASN_RECV_POLL_MS: '700' }, omit: ['link-core.mjs'] }, async w => {
  await w.until(() => /link unavailable: .*照舊用門鈴與輪詢收信/.test(w.log()), '說明')
  w.st.mail(1)
  await w.until(() => w.st.acks.flat().includes(U(1)), '輪詢收信')
  assert.equal(w.count('link_token'), 0)
})
