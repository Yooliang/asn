import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { sleep } from './_helpers.mjs'
import { linkWorld, mailFrame } from './_link-world.mjs'

let pushing = true
const BASE = 300, STEADY = 500, PING = 100
const SLOWED = '保底收信放慢：即時連線和門鈴都正常'
const RESTORED = '保底收信回到原節奏'
const swap = (from, to) => text => {
  assert.equal(text.split(from).length, 2, from)
  return text.replace(from, () => to)
}
const quick = {
  'link-line.mjs': swap('LINK_STEADY_MS = 60_000', `LINK_STEADY_MS = ${STEADY}`),
  'link-core.mjs': swap('pingMs: 30000', `pingMs: ${PING}`),
}
const token = push => async () => new Response(JSON.stringify({ token: await freshToken(), expires_in: 1800, ...(push() ? { push: true } : {}) }))
const { handleLinkToken, LINK_SECRET_ENV } = await import('../../../supabase/functions/_shared/link_token.ts')
const freshToken = async () => (await (await handleLinkToken({ env: k => ({ [LINK_SECRET_ENV]: 'cloud-link-test-secret-' + 'k'.repeat(32) })[k], now: Date.now, limiter: { take: () => true } }, { id: 'cloudx', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8' }, false)).json()).token

const run = (name, options, fn) => test(name, async () => {
  const w = await linkWorld({ bell: true, issue: token(() => true), ...options, env: { ASN_CLOUD_LINK: '1', ASN_RECV_POLL_MS: String(BASE), ...options.env }, edit: { ...quick, ...options.edit } })
  const answered = new Map()
  w.answering = true
  const timer = setInterval(() => {
    for (const conn of w.conns) {
      const pings = conn.got.filter(f => f.t === 'ping').length
      if (!w.answering || !conn.open || pings === (answered.get(conn) ?? 0)) continue
      answered.set(conn, pings)
      conn.push({ v: 1, t: 'pong' })
    }
  }, 10)
  try { await fn(w) } finally { clearInterval(timer); await w.close() }
})
const said = (w, text) => w.log().split(text).length - 1
const pulls = async (w, ms) => { const before = w.count('inbox'); await sleep(ms); return w.count('inbox') - before }
const slowed = async (w, n = 1) => {
  await w.until(() => said(w, SLOWED) >= n, `第 ${n} 次放慢`)
  await sleep(BASE * 2)
}

run('#6187 連線和門鈴都穩定：保底收信停在十分鐘那一檔，新信照樣從連線直接到；連線斷了當下補拉、回原節奏，接回來再放慢', {}, async w => {
  await slowed(w)
  assert.equal(await pulls(w, BASE * 5), 0)
  w.conns[0].push(mailFrame(1_766_542_269, w.st.mail(1, { body: '放慢時的信' })))
  await w.until(() => w.rows().some(r => r.body === '放慢時的信'), '放慢時的新信', 2000)
  const before = w.count('inbox')
  w.conns.at(-1).drop()
  await w.until(() => said(w, RESTORED) === 1 && w.count('inbox') > before, '斷線當下補拉', 1000)
  await slowed(w, 2)
  assert.equal(await pulls(w, BASE * 5), 0)
})

run('#6187 門鈴斷了就回原節奏：群組訊息只靠門鈴，不能放著等十分鐘', {}, async w => {
  await slowed(w)
  const before = w.count('inbox')
  w.dropBells()
  await w.until(() => said(w, RESTORED) >= 1 && w.count('inbox') > before, '門鈴斷線當下補拉', 1000)
})

run('#6187 門鈴還連著但沒有回音：也回原節奏，聽到聲音再放慢', { edit: { 'recv.mjs': swap('}, 25_000)', '}, 400)') } }, async w => {
  await w.until(() => said(w, RESTORED) >= 1 || (said(w, SLOWED) === 0 && w.count('inbox') > 8), '沒有回音時照原節奏')
  assert.ok(await pulls(w, BASE * 4) >= 2)
  w.ring({ kind: 'roster' })
  await w.until(() => said(w, SLOWED) >= 1, '聽到門鈴的聲音後放慢', 400)
})

run('#6187 後台沒說會從連線送信：連線再穩也不放慢', { issue: token(() => false) }, async w => {
  await w.linked(1)
  await sleep(STEADY * 2)
  assert.equal(said(w, SLOWED), 0)
  assert.ok(await pulls(w, BASE * 5) >= 3)
})

run('#6187 心跳漏一次就回原節奏，不等連線被關掉；被另一條連線取代也一樣', {}, async w => {
  await slowed(w)
  w.answering = false
  await w.until(() => said(w, RESTORED) === 1, '沒有回音', 1500)
  assert.equal(w.conns[0].open, true)
  w.answering = true
  await slowed(w, 2)
  w.conns.at(-1).push({ v: 1, t: 'replaced' })
  await w.until(() => said(w, RESTORED) === 2, '被取代', 1000)
  assert.ok(await pulls(w, BASE * 5) >= 3)
})

run('#6187 用到一半後台改說不從連線送信：續期拿到憑證那一刻就回原節奏', { issue: token(() => pushing), edit: { 'link-line.mjs': text => swap('LINK_RENEW_MS = 25 * 60_000', 'LINK_RENEW_MS = 1500')(quick['link-line.mjs'](text)) } }, async w => {
  pushing = true
  await slowed(w)
  pushing = false
  await w.until(() => said(w, RESTORED) === 1, '續期後回原節奏', 3000)
  await sleep(PING * 5)
  assert.equal(said(w, SLOWED), 1)
})

run('#6187 自己把間隔設得比十分鐘還長：穩定後不會反而變快', { edit: { 'link-line.mjs': text => swap('mail_ms: 10 * 60_000', 'mail_ms: 20')(quick['link-line.mjs'](text)) } }, async w => {
  await w.linked(1)
  await sleep(STEADY * 2)
  assert.ok(await pulls(w, BASE * 5) <= 6)
})

const say = (seq, body) => ({ seq, from: 'W~A', from_name: 'A', trust: 'member', body, at: new Date().toISOString(), for_me: true })
for (const [what, before, send] of [
  ['信', () => {}, w => w.conns[0].push(mailFrame(1_766_542_269, w.st.mail(1)))],
  ['群組點名', w => { w.st.room('g1', ['cloudx~Agent']); w.st.roomMsgs.g1.push(say(1, '以前的')) }, w => { w.st.roomMsgs.g1.push(say(2, '在嗎')); w.ring({ kind: 'room' }) }],
]) {
  run(`#6187 放慢時${what}沒存成：照原節奏補到存成為止，不等十分鐘；存成後再放慢`, {}, async w => {
    before(w)
    await slowed(w)
    assert.equal(w.rows().length, 0)
    fs.rmSync(w.file('inbox.jsonl'), { force: true })
    fs.mkdirSync(w.file('inbox.jsonl'))
    send(w)
    await w.until(() => /write failed/.test(w.log()), '寫檔失敗')
    await sleep(BASE)
    fs.rmdirSync(w.file('inbox.jsonl'))
    await w.until(() => w.rows().length === 1, '補存', BASE * 4)
    await sleep(BASE * 2)
    assert.equal(await pulls(w, BASE * 5), 0)
  })
}

run('#6187 開關沒開：不載入連線層，間隔和以前一樣', { env: { ASN_CLOUD_LINK: '0' } }, async w => {
  await w.until(() => w.count('inbox') >= 2, '啟動')
  assert.ok(await pulls(w, BASE * 5) >= 3)
  assert.equal(said(w, SLOWED), 0)
})
