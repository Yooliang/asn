import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { cleanEnv, install, repoDir, runNode, tmp } from './_helpers.mjs'

export const KEY = 'k-attach-test'
export const MAIL_ID = '99999999-9999-4999-8999-999999999999'
export const attachId = n => `0000000${n}-0000-4000-8000-000000000000`
export const SIGNED = 'one-time-upload-token'

const chunk = (id, body) => {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(body.length)
  return Buffer.concat([Buffer.from(id, 'latin1'), size, body, Buffer.alloc(body.length % 2)])
}
export const realWebp = () => fs.readFileSync(path.join(repoDir, 'site_official/public/img/shot-group.webp'))
export const webpWith = (...ids) => {
  const src = realWebp()
  const body = Buffer.concat([src.subarray(8), ...ids.map(id => chunk(id, Buffer.from('gps 25.03')))])
  const size = Buffer.alloc(4)
  size.writeUInt32LE(body.length)
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body])
}
export const realPdf = text => Buffer.from(`%PDF-1.4\n1 0 obj\n(${text})\nendobj\n%%EOF\n`)

export async function attachWorld(over = {}) {
  const seen = []
  const count = action => seen.filter(s => s.step === action).length
  const server = http.createServer((req, res) => {
    const parts = []
    req.on('data', d => parts.push(d))
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x'), raw = Buffer.concat(parts)
      const step = req.method === 'PUT' ? 'PUT' : u.searchParams.get('action')
      const hit = { step, query: Object.fromEntries(u.searchParams), key: req.headers['x-relay-key'] ?? null, type: req.headers['content-type'], bytes: raw, body: step === 'PUT' || !raw.length ? null : JSON.parse(raw) }
      seen.push(hit)
      const reply = await over[step]?.(hit, count(step), server.address().port) ?? defaults[step]?.(hit, count(step), server.address().port) ?? [404, { error: 'not_found' }]
      res.writeHead(reply[0], { 'content-type': 'application/json', connection: 'close', ...(reply[2] ?? {}) })
      res.end(Buffer.isBuffer(reply[1]) ? reply[1] : JSON.stringify(reply[1]))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const dir = tmp()
  install(dir)
  const env = cleanEnv({ ASN_CLOUD_HOME: dir, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}/relay`, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: KEY })
  return {
    seen, dir,
    steps: () => seen.map(s => s.step),
    of: action => seen.filter(s => s.step === action),
    file: (name, bytes) => { const f = path.join(dir, name); fs.writeFileSync(f, bytes); return f },
    run: (script, ...args) => runNode([path.join(dir, script), ...args], env),
    close: async () => { server.closeAllConnections?.(); await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }) },
  }
}

export async function inWorld(over, run) {
  const w = await attachWorld(over)
  try { await run(w) } finally { await w.close() }
}

const defaults = {
  attach_init: (_, n, port) => [200, { id: attachId(n), upload_url: `http://127.0.0.1:${port}/upload/${n}?token=${SIGNED}` }],
  PUT: () => [200, {}],
  attach_commit: hit => [200, { ok: true, id: hit.body.id }],
  send: () => [200, { id: MAIL_ID }],
  room_post: () => [200, { seq: 43, mentions: [] }],
}
