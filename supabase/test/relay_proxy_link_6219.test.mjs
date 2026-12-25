import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { createLinkCore, LINK_CLOSE_VERSION, LINK_DEFAULTS, LINK_VERSION_NOTES, makeLink } from '../../app/ui/lib/link/link-core.mjs'
import { accept, fakeState, inner, NODE, now, SECRET, sign } from './_link_object.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/link-core.json', import.meta.url), 'utf8'))
const env = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET }
const MSG = { v: 1, t: 'msg', seq: 1, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [{ id: 'm1', body: '內文' }] } }
const CMD = { v: 1, t: 'cmd', kind: 'perm_req' }
const hello = (kind, v = 1) => JSON.stringify({ v, t: 'hello', kind, ver: '0.4.14' })
const parsed = (ws) => ws.sent.map((t) => JSON.parse(t))

async function joined(text) {
  const link = new AccountLink(fakeState(), env)
  const { server } = await accept(link, inner())
  if (text !== undefined) await link.webSocketMessage(server, text)
  return { link, server }
}

async function pushedTo(text) {
  const { link, server } = await joined(text)
  server.sent.length = 0
  for (const frame of [MSG, CMD]) assert.equal(link.push([NODE], frame), 1)
  return parsed(server)
}

test('#6219 常駐層照報上來的版本與端決定推什麼：電腦與無畫面收內文與指令，網頁與雲端代理的指令改成門鈴', async () => {
  const bell = (kind) => ({ v: 1, t: 'bell', kind })
  assert.deepEqual(await pushedTo(hello('app')), [MSG, CMD])
  assert.deepEqual(await pushedTo(hello('headless')), [MSG, CMD])
  assert.deepEqual(await pushedTo(hello('web')), [MSG, bell('perm_req')])
  assert.deepEqual(await pushedTo(hello('cloud-agent-node')), [MSG, bell('perm_req')])
  for (const odd of ['toaster', 'constructor', undefined, 7]) assert.deepEqual(await pushedTo(hello(odd)), [bell('mail'), bell('perm_req')], String(odd))
})

test('#6219 沒報版本的舊端照舊：兩種都原樣推，也不會多收到一則它看不懂的回話', async () => {
  const { server } = await joined()
  assert.deepEqual(server.sent, [])
  assert.deepEqual(await pushedTo(), [MSG, CMD])
})

test('#6219 報到沒帶版本就當沒報過：不回話、不關線，照舊端原樣推', async () => {
  const { link, server } = await joined(JSON.stringify({ t: 'hello', kind: 'web' }))
  assert.deepEqual([server.sent, server.closes], [[], []])
  for (const frame of [MSG, CMD]) assert.equal(link.push([NODE], frame), 1)
  assert.deepEqual(parsed(server), [MSG, CMD])
})

test('#6219 休眠醒來仍記得端要什麼，續期途中才報到的也不會被蓋掉', async () => {
  const state = fakeState()
  const link = new AccountLink(state, env)
  const { server } = await accept(link, inner())
  const renewing = link.webSocketMessage(server, JSON.stringify({ t: 'renew', token: sign({ exp: now() + 100 }) }))
  await link.webSocketMessage(server, hello('web'))
  await renewing
  assert.equal(server.attachment.tokenExp > now() + 90, true)
  server.sent.length = 0
  new AccountLink(state, env).push([NODE], CMD)
  assert.deepEqual(parsed(server).map((f) => f.t), ['bell'])
})

test('#6219 不認得的版本：先說原因再以專用碼關閉，之後不再推；端的核心照原因退回備援、隔很久才再試', async () => {
  for (const [v, why] of [[2, 'too_new'], [0, 'too_old'], ['1', 'mismatch'], [null, 'mismatch']]) {
    const { link, server } = await joined(hello('web', v))
    assert.deepEqual(server.closes, [[LINK_CLOSE_VERSION, 'version']], String(v))
    assert.equal(link.push([NODE], MSG), 0)
    const core = createLinkCore({ hello: { kind: 'web', ver: '0.4.14' } })
    core.handle({ t: 'start', now: 0 })
    core.handle({ t: 'opened', now: 0 })
    const out = core.handle({ t: 'frame', now: 5, frame: parsed(server)[0] })
    assert.deepEqual(out, [{ t: 'close' }, { t: 'fallback', reason: 'version', why }, { t: 'schedule-reconnect', at: 5 + LINK_DEFAULTS.versionMs }])
    assert.equal(server.sent.length, 1)
  }
})

test('#6219 三邊同一份：回話、端的種類、關閉碼、白話說明都和共用向量一致', async () => {
  for (const kind of V.hello.kinds) assert.equal((await pushedTo(hello(kind)))[0].t, 'msg', kind)
  const { server } = await joined(hello('web'))
  assert.deepEqual(server.sent, [V.hello.accepted])
  assert.equal(LINK_CLOSE_VERSION, V.hello.closeVersion)
  assert.deepEqual(LINK_VERSION_NOTES, V.versionNotes)
})

function wired(layer) {
  const notes = []
  const sunk = []
  const timers = []
  const transport = { open() {}, close() { this.closed = true }, send(frame) { void layer(JSON.stringify(frame)) } }
  const clock = { now: () => 0, after: (ms, fn) => timers.push({ ms, fn }), cancel() {} }
  const link = makeLink({ transport, clock, sink: (f) => sunk.push(f), store: { load: () => 0, save() {} }, hello: { kind: 'web', ver: '0.4.14' }, note: (n) => notes.push(n) })
  link.start()
  transport.onopen()
  return { link, transport, notes, sunk, timers }
}

test('#6219 真的核心接真的常駐層：報到、談好、收到內文', async () => {
  const layer = new AccountLink(fakeState(), env)
  const { server } = await accept(layer, inner())
  const end = wired((text) => layer.webSocketMessage(server, text))
  server.send = (text) => end.transport.onmessage(JSON.parse(text))
  layer.push([NODE], MSG)
  assert.deepEqual(end.sunk, [MSG])
  await layer.webSocketMessage(server, hello('web'))
  assert.deepEqual(end.notes, [{ t: 'agreed', v: 1 }])
  assert.equal(end.link.state(), 'connected')
})

test('#6219 舊常駐層不理會報到：端不等回話、不報錯，內文照收', () => {
  const heard = []
  const end = wired((text) => heard.push(JSON.parse(text).t))
  assert.deepEqual(heard, ['hello', 'resume'])
  end.transport.onmessage(MSG)
  assert.deepEqual([end.sunk, end.notes, end.link.state()], [[MSG], [], 'connected'])
})
