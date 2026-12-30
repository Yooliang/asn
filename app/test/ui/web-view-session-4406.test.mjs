import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { readFileSync } from 'node:fs'
import { CHANNEL_RETRY_MIN_MS, LOST_AFTER_MS, MAX_OPEN, VIEW_SECS, broadcastOf, createViewChannel, createWebRemoteViews, endText, startErrorText, stepOf } from '../../ui/lib/web/web-view-session.mjs'
import { END_EVENT, FRAME_EVENT } from '../../ui/lib/term/term-remote.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'

const subtle = globalThis.crypto.subtle
const te = new TextEncoder()
const tick = () => new Promise(r => setImmediate(r))

async function until(what, ok) {
  for (let i = 0; i < 2000; i++) {
    if (await ok()) return
    await tick()
  }
  assert.fail(`等不到：${what}`)
}

async function rig({ signed = true, badSig = false, failReports = false, clock, nearEnd = false, hold = false, wait = false } = {}) {
  const advance = failReports || nearEnd || wait
  const t = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])
  const calls = []
  const events = []
  const logs = []
  const state = { status: 'requested', report: null, key: null, onEvent: null, closed: 0, session: null }
  let time = clock ?? Date.UTC(2026, 11, 28, 4, 0, 0)
  const api = async (action, body) => {
    calls.push([action, body])
    if (action === 'term_view_start') {
      state.session = { id: body.id, dNode: 'web-1', tNode: body.to_node, window: body.window_name, scope: body.scope, expiresS: Math.floor(Date.parse(body.expires_at) / 1000) }
      const e = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
      const tEph = c.b64url(new Uint8Array(await subtle.exportKey('raw', e.publicKey)))
      const signer = badSig ? (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])).privateKey : t.privateKey
      const tSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, signer, c.tMessage(state.session, body.d_eph_pub, tEph))))
      const peer = await subtle.importKey('raw', c.unb64url(body.d_eph_pub), { name: 'X25519' }, false, [])
      const shared = new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: peer }, e.privateKey, 256))
      state.key = await c.deriveFromShared(shared, state.session, body.d_eph_pub, tEph)
      state.report = { status: 'accepted', t_eph_pub: tEph, t_sig: tSig }
      return { id: body.id, topic: 'tv_topic', to_pub: await c.publicB64(t.publicKey), to_signed: signed }
    }
    if (action === 'term_view_report') {
      if (failReports) throw new Error('HTTP 502')
      return state.status === 'requested' ? { status: 'requested' } : state.status === 'ended' ? { status: 'ended', end_reason: state.endReason } : state.report
    }
    return {}
  }
  const views = createWebRemoteViews({
    api,
    signKey: async () => (await c.newDeviceKey()).privateKey,
    meNode: () => 'web-1',
    openChannel: ({ topic, onEvent }) => {
      assert.equal(topic, 'tv_topic')
      state.onEvent = onEvent
      return { close: () => { state.closed += 1 } }
    },
    emit: (name, payload) => events.push([name, payload]),
    log: (...a) => logs.push(a.join(' ')),
    now: () => time,
    sleep: async ms => { if (hold) await new Promise(() => {}); if (advance) time += nearEnd ? (VIEW_SECS - 2) * 1000 : ms; await tick() },
  })
  const frame = async (seq, obj) => c.sealWire(state.key, te.encode(`asn-view-frame-v1|${state.session.id}|t2d|${seq}`), seq, te.encode(JSON.stringify(obj)))
  return { views, calls, events, logs, state, frame, advance: ms => { time += ms } }
}

const FRAME = { text: 'hi\x1b]0;x\x07 \x1b[31mred', cursor_x: 1, cursor_y: 2, cols: 80, rows: 24 }
const ended = r => r.events.filter(([n]) => n === END_EVENT)

test('#4406 網頁看畫面：發起時簽好握手；那台接受後開即時頻道，收到的畫面過濾後送給畫面', async () => {
  const r = await rig()
  const got = await r.views.start('t-node', '小乙', '工作機')
  const [action, body] = r.calls[0]
  assert.equal(action, 'term_view_start')
  assert.deepEqual(Object.keys(body).sort(), ['d_eph_pub', 'd_sig', 'expires_at', 'id', 'scope', 'to_node', 'window_name'])
  assert.deepEqual([got.id, got.scope, got.node], [body.id, 'view', 't-node'])
  r.state.status = 'accepted'
  await until('開了頻道', () => r.state.onEvent !== null)
  r.state.onEvent('frame', { w: await r.frame(1, FRAME) })
  await until('畫面送出', () => r.events.some(([n]) => n === FRAME_EVENT))
  assert.deepEqual(r.events[0], [FRAME_EVENT, { id: got.id, text: 'hi \x1b[31mred', meta: { cursor_x: 1, cursor_y: 2, cols: 80, rows: 24 } }])
  r.views.stop(got.id)
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, endText('viewer_ended'))
  assert.equal(r.state.closed, 1, '頻道關掉')
  assert.equal(r.calls.at(-1)[1].state, 'ended', '結束時跟後台說')
})

test('#4406 暫停時不送畫面，恢復後照送；那台送結束訊號就結束並說原因', async () => {
  const r = await rig()
  const { id } = await r.views.start('t-node', '小乙', '工作機')
  r.state.status = 'accepted'
  await until('開了頻道', () => r.state.onEvent !== null)
  r.views.pause(id, true)
  await r.state.onEvent('frame', { w: await r.frame(1, FRAME) })
  assert.equal(r.events.length, 0, '暫停中不送')
  await until('回報暫停', () => r.calls.some(([a, b]) => a === 'term_view_report' && b.state === 'paused'))
  r.views.pause(id, false)
  await r.state.onEvent('frame', { w: await r.frame(2, { ...FRAME, text: '第二幅' }) })
  assert.deepEqual(r.events.map(([, p]) => p.text), ['第二幅'])
  const end = await c.sealWire(r.state.key, te.encode(`asn-view-frame-v1|${id}|t2d|3`), 3, te.encode(JSON.stringify({ end: 'target_ended' })))
  r.state.onEvent('end', { w: end })
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, '那台結束了觀看')
})

test('#4406 那台沒有本人擔保就不看，並跟後台說結束', async () => {
  const r = await rig({ signed: false })
  await assert.rejects(r.views.start('t-node', '小乙', '工作機'), { message: CATALOG['view_start.not_yours']['zh-Hant'] })
  assert.deepEqual(r.calls.map(([a, b]) => a + (b.state ? `:${b.state}` : '')), ['term_view_start', 'term_view_report:ended'])
  assert.equal(r.views.open(), 0)
})

test('#4406 那台的簽章對不上：不開頻道，結束原因是沒有接受', async () => {
  const r = await rig({ badSig: true })
  await r.views.start('t-node', '小乙', '工作機')
  r.state.status = 'accepted'
  await until('結束', () => ended(r).length === 1)
  assert.equal(r.state.onEvent, null)
  assert.equal(ended(r)[0][1].text, endText('rejected'))
  assert.ok(r.logs.some(l => l.includes('why=bad_signature')), r.logs.join('\n'))
})

test('#4406 後台一直連不上，超過時限就結束；那台結束了也照它的原因', async () => {
  const lost = await rig({ failReports: true })
  await lost.views.start('t-node', '小乙', '工作機')
  await until('結束', () => ended(lost).length === 1)
  assert.equal(ended(lost)[0][1].text, CATALOG['view_end.lost']['zh-Hant'])
  const gone = await rig()
  await gone.views.start('t-node', '小乙', '工作機')
  gone.state.status = 'ended'
  gone.state.endReason = 'mobile_off'
  await until('結束', () => ended(gone).length === 1)
  assert.equal(ended(gone)[0][1].text, '帳號設定關掉了「允許移動設備查看終端」，所以看不了。要看請在電腦或手機的「設定 → 安全性」把它打開，再看一次')
  assert.ok(LOST_AFTER_MS > 0)
})

test('#4406 同時最多看 3 個；打字這一片還沒接上就不發起', async () => {
  const r = await rig({ hold: true })
  for (let i = 0; i < MAX_OPEN; i++) await r.views.start('t-node', `夥伴${i}`, '工作機')
  assert.equal(r.views.open(), MAX_OPEN)
  await assert.rejects(r.views.start('t-node', '再一個', '工作機'), { message: '同時最多看 3 個畫面，請先結束一個' })
  await assert.rejects(r.views.start('t-node', '小乙', '工作機', 'input'), { message: '沒有發起成功，請稍後再試' })
})

test('#4406 結束的那句話跟電腦端讀同一份字串表', () => {
  assert.equal(endText('ended'), endText('viewer_ended'))
  assert.equal(endText('input_stopped'), endText('input_stalled'))
  assert.equal(endText('沒有這種'), '這次觀看結束了')
  assert.equal(endText('expired'), '時間到了，要再看請再按一次')
})

test('#4406 後台回報轉成步驟，跟電腦端 step_of 一樣', () => {
  assert.deepEqual(stepOf({ status: 'requested' }), { kind: 'waiting' })
  assert.deepEqual(stepOf({ status: 'accepted' }), { kind: 'waiting' })
  assert.deepEqual(stepOf({ status: 'paused', t_eph_pub: 'e', t_sig: 'g' }), { kind: 'accepted', tEph: 'e', tSig: 'g' })
  assert.deepEqual(stepOf({ status: 'ended' }), { kind: 'ended', reason: 'ended' })
  assert.deepEqual(stepOf({ error: 'not_found' }), { kind: 'ended', reason: 'gone' })
})

test('#4406 即時頻道：只收這個主題的廣播，斷了就退避重連，關掉後不再連', () => {
  assert.deepEqual(broadcastOf(JSON.stringify({ topic: 'realtime:tv', event: 'broadcast', payload: { event: 'frame', payload: { w: 'x' } } }), 'tv'), { kind: 'broadcast', event: 'frame', payload: { w: 'x' } })
  assert.equal(broadcastOf(JSON.stringify({ topic: 'realtime:other', event: 'broadcast', payload: { event: 'frame' } }), 'tv').kind, 'other')
  assert.equal(broadcastOf('不是 JSON', 'tv').kind, 'other')
  const sockets = []
  const timers = []
  const got = []
  const ch = createViewChannel({
    base: 'https://x.supabase.co',
    anon: 'anon',
    topic: 'tv',
    onEvent: (e, p) => got.push([e, p]),
    makeSocket: url => { const s = { url, sent: [], send(m) { this.sent.push(JSON.parse(m)) }, close() { this.closed = true } }; sockets.push(s); return s },
    setTimer: (f, ms) => { timers.push([f, ms]); return timers.length },
    clearTimer: () => {},
    setBeat: () => 1,
    clearBeat: () => {},
    log: () => {},
  })
  const s = sockets[0]
  s.onopen()
  assert.equal(s.sent[0].event, 'phx_join')
  assert.equal(s.sent[0].topic, 'realtime:tv')
  s.onmessage({ data: JSON.stringify({ topic: 'realtime:tv', event: 'phx_reply', payload: { status: 'ok' } }) })
  s.onmessage({ data: JSON.stringify({ topic: 'realtime:tv', event: 'broadcast', payload: { event: 'frame', payload: { w: 'abc' } } }) })
  assert.deepEqual(got, [['frame', { w: 'abc' }]])
  s.onclose()
  assert.deepEqual(timers.map(([, ms]) => ms), [CHANNEL_RETRY_MIN_MS])
  timers[0][0]()
  assert.equal(sockets.length, 2)
  sockets[1].onerror()
  assert.deepEqual(timers.map(([, ms]) => ms), [CHANNEL_RETRY_MIN_MS, CHANNEL_RETRY_MIN_MS * 2])
  ch.close()
  timers[1][0]()
  assert.equal(sockets.length, 2, '關掉後不再連')
})

test('#4406 那台一直送解不開的畫面就結束並說原因；時間到了也結束', async () => {
  const r = await rig()
  await r.views.start('t-node', '小乙', '工作機')
  r.state.status = 'accepted'
  await until('開了頻道', () => r.state.onEvent !== null)
  for (let i = 0; i < 5; i++) await r.state.onEvent('frame', { w: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' })
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, '收到的畫面一直解不開，已經結束')
  assert.equal(r.views.open(), 0, '名額放掉')
  const late = await rig({ nearEnd: true })
  await late.views.start('t-node', '小乙', '工作機')
  late.state.status = 'accepted'
  await until('結束', () => ended(late).length === 1)
  assert.equal(ended(late)[0][1].text, '時間到了，要再看請再按一次')
})

test('#4406 畫面那邊出錯也會結束、放掉名額、跟後台說', async () => {
  const events = []
  const calls = []
  const views = createWebRemoteViews({
    api: async (a, b) => { calls.push([a, b]); return a === 'term_view_start' ? { topic: 'tv_topic', to_pub: 'x', to_signed: true } : { status: 'requested' } },
    signKey: async () => (await c.newDeviceKey()).privateKey,
    meNode: () => 'web-1',
    openChannel: () => { throw new Error('boom') },
    emit: (n, p) => { if (n === FRAME_EVENT) throw new Error('畫面壞了'); events.push([n, p]) },
    log: () => {},
    sleep: () => { throw new Error('計時器壞了') },
  })
  await views.start('t-node', '小乙', '工作機')
  await until('結束', () => events.some(([n]) => n === END_EVENT))
  assert.equal(views.open(), 0)
  assert.equal(calls.at(-1)[1].state, 'ended')
})

test('#4406 共用字串表的結束與發起失敗的話，跟電腦端 Rust 寫的一字不差', () => {
  const rs = readFileSync(new URL('../../src-tauri/src/view/view_remote.rs', import.meta.url), 'utf8')
  const from = rs.indexOf('pub fn end_text')
  const body = rs.slice(from, rs.indexOf('\n}\n', from))
  const arms = [...body.matchAll(/((?:"[a-z_]+"\s*\|\s*)*"[a-z_]+")\s*=>\s*"([^"]+)"/g)]
  assert.ok(arms.length >= 19, `只讀到 ${arms.length} 條`)
  for (const [, codes, text] of arms) for (const code of codes.match(/[a-z_]+/g)) assert.equal(endText(code), text, code)
  assert.equal(endText('沒有這種'), body.match(/_ => "([^"]+)"/)[1])
  assert.ok(body.includes('crate::i18n::text("zh-Hant", "view_end.no_response", &[])'), 'no_response 走共用字串表，不在 Rust 寫死中文（#6546 棘輪）')
  assert.equal(endText('no_response'), CATALOG['view_end.no_response']['zh-Hant'])
  assert.equal(CATALOG['view_start.too_many']['zh-Hant'], rs.match(/pub const TOO_MANY: &str = "([^"]+)"/)[1])
  const vd = readFileSync(new URL('../../src-tauri/src/view/view_d.rs', import.meta.url), 'utf8')
  for (const k of ['clock_off', 'failed']) assert.ok(vd.includes(`"${CATALOG[`view_start.${k}`]['zh-Hant']}"`), k)
})

function refusing(err) {
  return createWebRemoteViews({
    api: async () => { throw err },
    signKey: async () => (await c.newDeviceKey()).privateKey,
    meNode: () => 'web-1',
    openChannel: () => ({ close() {} }),
    emit: () => {},
    log: () => {},
    sleep: async () => {},
  })
}

test('#4406 後台不讓發起：照原因講白話與能做的事，名額放掉', async () => {
  const cases = [
    [Object.assign(new Error('term_view_start HTTP 409 busy'), { status: 409, backendCode: 'busy' }), '你已經有三個畫面在看那台電腦，請先關掉一個，再試一次'],
    [Object.assign(new Error('稍後再試'), { status: 429, backendCode: 'rate_limited' }), '這一小時開太多次了，請晚一點再試'],
    [new Error('term_view_start HTTP 404 not_found'), '找不到那台電腦，可能已經移除或停用了'],
    [new Error('term_view_start HTTP 409 no_key'), '那台電腦還沒準備好讓別台看，請先在那台打開最新版的 ASN，再試一次'],
    [new Error('term_view_start HTTP 403 forbidden'), '這個帳號看不了那台電腦，請確認兩台登入的是同一個帳號'],
    [new Error('term_view_start HTTP 400 clock_off'), CATALOG['view_start.clock_off']['zh-Hant']],
    [new Error('term_view_start HTTP 500'), '沒有發起成功，請稍後再試'],
    [Object.assign(new Error('term_view_start HTTP 409 busy:view'), { status: 409, backendCode: 'busy' }), '你已經有三個畫面在看那台電腦，請先關掉一個，再試一次'],
    [Object.assign(new Error('The operation was aborted'), { code: 20 }), '沒有發起成功，請稍後再試'],
    [Object.assign(new Error('登入已經過期，請重新登入'), { code: 'signed_out' }), '登入已經過期，請重新登入'],
    [new Error('連線失敗：網路好像斷了'), '連線失敗：網路好像斷了'],
  ]
  for (const [err, text] of cases) {
    const views = refusing(err)
    await assert.rejects(views.start('t-node', '小乙', '工作機'), { message: text }, err.message)
    assert.equal(views.open(), 0, err.message)
  }
})

test('#4406 發起失敗的白話，跟電腦端 Rust 看畫面那幾句一字不差', () => {
  const rs = readFileSync(new URL('../../src-tauri/src/view/view_remote.rs', import.meta.url), 'utf8')
  const from = rs.indexOf('pub fn start_error_text')
  const body = rs.slice(from, rs.indexOf('\n}\n', from))
  const arms = [...body.matchAll(/\("([a-z_]+)", (_|Scope::View)\) => "([^"]+)"/g)]
  assert.ok(arms.length >= 6, `只讀到 ${arms.length} 條`)
  for (const [, code, , text] of arms) assert.equal(startErrorText(code), text, code)
  assert.equal(startErrorText('沒有這種'), body.match(/_ => "([^"]+)"/)[1])
})

test('#4406 即時頻道送了心跳沒有回音，下一次就重新連線；有回音就照常', () => {
  const sockets = []
  const timers = []
  let beat = null
  createViewChannel({
    base: 'https://x.supabase.co',
    anon: 'anon',
    topic: 'tv',
    onEvent: () => {},
    makeSocket: url => { const s = { url, sent: [], send(m) { this.sent.push(JSON.parse(m)) }, close() { this.closed = true } }; sockets.push(s); return s },
    setTimer: (f, ms) => { timers.push([f, ms]); return timers.length },
    clearTimer: () => {},
    setBeat: f => { beat = f; return 1 },
    clearBeat: () => {},
    log: () => {},
  })
  const s = sockets[0]
  s.onopen()
  s.onmessage({ data: JSON.stringify({ topic: 'realtime:tv', event: 'phx_reply', payload: { status: 'ok' } }) })
  beat()
  assert.equal(s.sent.at(-1).event, 'heartbeat')
  s.onmessage({ data: JSON.stringify({ topic: 'phoenix', event: 'phx_reply', payload: { status: 'ok' } }) })
  beat()
  assert.equal(s.sent.filter(m => m.event === 'heartbeat').length, 2)
  assert.equal(timers.length, 0, '有回音不重連')
  beat()
  assert.equal(s.sent.filter(m => m.event === 'heartbeat').length, 2, '沒回音不再送')
  assert.equal(s.closed, true)
  assert.deepEqual(timers.map(([, ms]) => ms), [CHANNEL_RETRY_MIN_MS])
})

test('#8725 網頁看畫面：那台約兩分鐘沒接受就結束並講原因，不等滿十分鐘', async () => {
  const r = await rig({ wait: true })
  await r.views.start('t-node', '小乙', '工作機')
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, '那台沒有回應，可能睡著或沒開 ASN，打開後再試一次')
  assert.equal(r.views.open(), 0, '名額放掉')
  assert.equal(r.calls.at(-1)[1].state, 'ended', '結束時跟後台說')
  const reports = r.calls.filter(([a, b]) => a === 'term_view_report' && b.state === 'watching').length
  assert.ok(reports <= 70, `約兩分鐘就結束，不是一直等：回報 ${reports} 次`)
})

test('#8725 網頁看畫面：兩分鐘內接受照常看，不被兩分鐘切掉', async () => {
  const r = await rig({ wait: true })
  await r.views.start('t-node', '小乙', '工作機')
  r.state.status = 'accepted'
  await until('開了頻道', () => r.state.onEvent !== null)
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, '時間到了，要再看請再按一次', '接受後照常看到到期，不是兩分鐘沒回應')
})
