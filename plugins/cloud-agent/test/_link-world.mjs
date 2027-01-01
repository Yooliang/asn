import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import worker, { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../../../supabase/functions/_shared/link_internal.ts'
import { handleLinkToken, LINK_ACCOUNT_FN, LINK_SECRET_ENV } from '../../../supabase/functions/_shared/link_token.ts'
import { LINK_UPLINK_SECRET_ENV, serveRelay } from '../../../supabase/functions/_shared/link_uplink.ts'
import { accept as acceptLink, fakeState, inner } from '../../../supabase/test/_link_object.mjs'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, sleep, tmp } from './_helpers.mjs'

const SECRET = 'cloud-link-test-secret-' + 'k'.repeat(32)
const UPLINK = 'cloud-uplink-test-secret-' + 'u'.repeat(32)
const KEY_TAG = 'a'.repeat(32)
const NODE = { id: 'cloudx', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8' }
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const OFFLINE_SITE = `
const realFetch = globalThis.fetch
globalThis.fetch = (url, opts) => String(url).startsWith('https://') ? Promise.reject(new Error('測試不連外')) : realFetch(url, opts)
const RealSocket = globalThis.WebSocket
if (RealSocket) globalThis.WebSocket = class extends RealSocket { constructor(url, protocols) { super(String(url).replace('wss://127.', 'ws://127.'), protocols) } }
`

function encodeFrame(opcode, payload) {
  const body = Buffer.from(payload)
  if (body.length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body])
  const head = Buffer.alloc(4)
  head[0] = 0x80 | opcode
  head[1] = 126
  head.writeUInt16BE(body.length, 2)
  return Buffer.concat([head, body])
}

function decodeFrames(buffer, onFrame) {
  let rest = buffer
  while (rest.length >= 6) {
    const short = rest[1] & 0x7f
    const at = short === 126 ? 4 : 2
    const size = short === 126 ? rest.readUInt16BE(2) : short
    if (rest.length < at + 4 + size) break
    const mask = rest.subarray(at, at + 4)
    const body = Buffer.from(rest.subarray(at + 4, at + 4 + size).map((b, i) => b ^ mask[i % 4]))
    onFrame(rest[0] & 0x0f, body)
    rest = rest.subarray(at + 4 + size)
  }
  return rest
}

const shake = (socket, req, extra = '') => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n${extra}\r\n`)
}

const onText = (socket, take) => {
  let rest = Buffer.alloc(0)
  socket.on('data', chunk => { rest = decodeFrames(Buffer.concat([rest, chunk]), (opcode, body) => { if (opcode === 1) take(JSON.parse(body)) }) })
}

function serveBell(bells, req, socket) {
  shake(socket, req)
  bells.sockets = [...(bells.sockets ?? []), socket]
  socket.on('end', () => socket.destroy())
  const say = frame => socket.write(encodeFrame(1, JSON.stringify(frame)))
  onText(socket, m => {
    if (m.event !== 'phx_join') return
    say({ event: 'phx_reply', topic: m.topic, payload: { status: 'ok' } })
    bells.push(inner => say({ event: 'broadcast', payload: { event: 'bell', payload: inner } }))
  })
}

async function joinLayer(layer, conn, socket) {
  const { server } = await acceptLink(layer, inner({ 'x-asn-link-tenant': NODE.tenant_id, 'x-asn-link-node': NODE.id, 'x-asn-link-key': KEY_TAG }))
  server.send = text => conn.push(JSON.parse(text))
  server.close = (code, reason) => {
    if (conn.closedWith) return
    const body = Buffer.concat([Buffer.alloc(2), Buffer.from(reason)])
    body.writeUInt16BE(code)
    conn.closedWith = code
    if (!socket.destroyed) socket.write(encodeFrame(8, body))
  }
  return server
}

function serveLink(st, { bells, layer, upgrade }) {
  const conns = []
  const workerEnv = {
    ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET,
    ASN_LINK: { idFromName: n => n, get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
  }
  st.server.on('upgrade', async (req, socket) => {
    socket.on('error', () => {})
    const { pathname } = new URL(req.url, 'http://x')
    if (bells && pathname === '/realtime/v1/websocket') { serveBell(bells, req, socket); return }
    if (pathname !== '/link' || !upgrade) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return }
    const protocols = req.headers['sec-websocket-protocol']
    const verdict = await worker.fetch(new Request('https://relay.example.test/link', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': protocols } }), workerEnv)
    if (verdict.status !== 204) { socket.end(`HTTP/1.1 ${verdict.status} Refused\r\n\r\n`); return }
    const conn = {
      url: req.url, token: protocols.split(',').map(p => p.trim()).find(p => p !== 'asn-link.v1'), got: [], open: true,
      push: frame => socket.write(encodeFrame(1, JSON.stringify(frame))),
      drop: () => { conn.open = false; socket.destroy() },
    }
    const server = layer && await joinLayer(layer, conn, socket)
    onText(socket, frame => {
      conn.got.push(frame)
      if (server) void layer.webSocketMessage(server, JSON.stringify(frame))
    })
    shake(socket, req, 'sec-websocket-protocol: asn-link.v1\r\n')
    socket.on('close', () => { conn.open = false })
    conns.push(conn)
  })
  return conns
}

function catchUplink(w) {
  const real = globalThis.fetch
  const rpc = async fn => ({ error: null, data: fn === 'asn_relay_auth_link' ? [{ id: NODE.id, bell_topic: 'bell-test', role: 'node', tenant_id: NODE.tenant_id }] : true })
  globalThis.fetch = async (url, init) => {
    if (!init?.headers?.['x-asn-link-uplink']) return real(url, init)
    return serveRelay({ env: k => ({ [LINK_UPLINK_SECRET_ENV]: UPLINK })[k], now: Date.now, rpc }, new Request(url, init), async req => {
      const { search } = new URL(req.url)
      const action = new URLSearchParams(search).get('action')
      const own = w.uplinkAnswer?.(action)
      if (own) return new Response(JSON.stringify(own[1]), { status: own[0] })
      return real(`${w.st.url}${search}`, { method: req.method, headers: { 'x-relay-key': FAKE_KEY, 'user-agent': 'by-link' }, ...(req.method === 'POST' ? { body: await req.text() } : {}) })
    })
  }
  return () => { globalThis.fetch = real }
}

export const mailFrame = (seq, mail) => ({ v: 1, t: 'msg', seq, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [mail] } })

export const wholeRows = text => text.split('\n').slice(0, -1).filter(Boolean).map(l => JSON.parse(l))

export const issueToken = () => handleLinkToken({ env: k => ({ [LINK_SECRET_ENV]: SECRET, [LINK_INTERNAL_SECRET_ENV]: 'i'.repeat(40), [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal' })[k], now: Date.now, limiter: { take: () => true }, rpc: async fn => ({ data: fn === LINK_ACCOUNT_FN ? true : null, error: null }) }, NODE, false)

export async function linkWorld({ env = {}, args = [], omit = [], edit = {}, bell = false, layer = false, uplink = false, answer = null, upgrade = true, issue = issueToken } = {}) {
  const w = { ackedBeforeStored: [], home: tmp(), child: null, uplinkAnswer: answer }
  const file = name => path.join(w.home, name)
  const text = name => { try { return fs.readFileSync(file(name), 'utf8') } catch { return '' } }
  w.file = file
  w.log = () => text('recv.log')
  w.rows = () => wholeRows(text('inbox.jsonl'))
  w.cursor = () => { const t = text('link.json'); return t ? JSON.parse(t) : null }
  w.st = await startFakeRelay({ node: NODE.id, onAck: ids => { const stored = new Set(w.rows().map(r => r.id)); w.ackedBeforeStored.push(...ids.filter(id => !stored.has(id))) } })
  w.st.linkToken = async () => { const r = await issue(); return { status: r.status, body: await r.json() } }
  w.bells = bell ? [] : null
  w.ring = payload => { for (const say of w.bells) say(payload) }
  w.dropBells = () => { for (const socket of w.bells.sockets) socket.destroy() }
  w.layer = layer ? new AccountLink(fakeState(), { ASN_LINK_ENABLED: '1', ...(uplink ? { ASN_LINK_UPLINK_ENABLED: '1', [LINK_UPLINK_SECRET_ENV]: UPLINK } : {}) }) : null
  const freeFetch = uplink ? catchUplink(w) : () => {}
  w.ways = (from = 0) => { const some = way => w.st.reqs.slice(from).filter(r => (r.ua === 'by-link') === way).map(r => r.action); return { link: some(true), https: some(false) } }
  w.push = frame => w.layer.push([NODE.id], frame)
  w.conns = serveLink(w.st, { bells: w.bells, layer: w.layer, upgrade })
  w.count = action => w.st.reqs.filter(r => r.action === action).length
  w.until = async (cond, what, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (cond()) return
    throw new Error(`等不到：${what}\n${w.log()}`)
  }
  w.quiet = async () => { for (let last = -1; last !== w.st.reqs.length; await sleep(250)) last = w.st.reqs.length }
  install(w.home)
  for (const name of omit) fs.rmSync(file(name))
  for (const [name, change] of Object.entries(edit)) fs.writeFileSync(file(name), change(fs.readFileSync(file(name), 'utf8')))
  fs.writeFileSync(file('offline.mjs'), OFFLINE_SITE)
  w.start = () => {
    const full = cleanEnv({ ASN_CLOUD_HOME: w.home, ASN_RELAY_URL: w.st.url, ASN_RELAY_ID: NODE.id, ASN_RELAY_KEY: FAKE_KEY, ASN_RECV_POLL_MS: '60000', ...(bell ? { ASN_RELAY_ANON_KEY: 'fake-anon' } : {}), ...env })
    w.child = spawn(process.execPath, [...args, '--import', pathToFileURL(file('offline.mjs')).href, file('recv.mjs')], { env: full, stdio: 'ignore', windowsHide: true })
  }
  w.stop = async () => { const c = w.child; w.child = null; if (!c || c.exitCode !== null) return; const gone = new Promise(r => c.on('exit', r)); c.kill(); await gone }
  w.close = async () => { await w.stop(); for (const c of w.conns) c.drop(); await w.st.close(); freeFetch(); fs.rmSync(w.home, { recursive: true, force: true }) }
  w.linked = async n => {
    await w.until(() => w.conns.length >= n, `第 ${n} 條連線`)
    await w.until(() => w.log().split('先補拉一次').length > n, '補拉的紀錄')
    await w.quiet()
    return w.conns[n - 1]
  }
  w.start()
  return w
}
