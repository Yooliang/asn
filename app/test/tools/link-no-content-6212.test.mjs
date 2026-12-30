import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { logLeaks } from '../helpers/link-log-scan.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SHARED = 'supabase/functions/_shared'
const WORKER = 'cloudflare/relay-proxy/worker.js'
const BACKEND = fs.readdirSync(path.join(ROOT, SHARED)).filter((f) => /^link_\w+\.ts$/.test(f) && !f.endsWith('_test.ts')).map((f) => `${SHARED}/${f}`)
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

export const contentLeaks = (src) => logLeaks(src)

test('#6212 常駐層與後台呼叫端：記錄函式只收固定字串與核可的欄位，物件只存撤銷時間、用過的憑證編號、斷線的節點與時間', () => {
  for (const file of ['link_internal.ts', 'link_push.ts', 'link_uplink.ts']) assert.ok(BACKEND.includes(`${SHARED}/${file}`), file)
  for (const file of [WORKER, ...BACKEND]) assert.deepEqual(contentLeaks(read(file)), [], file)
  assert.ok((read(`${SHARED}/link_internal.ts`).match(/console\.\w+\(/g) ?? []).length >= 2)
  assert.ok(read(WORKER).includes('storage.put('))
})

test('#6212 守門真的擋得住：故意把內文、憑證、查詢字串、整個請求印出來或存起來，都會紅', () => {
  const src = read(WORKER)
  const spot = '    const command = parseInternal(await req.text())\n'
  const bad = [
    'console.log(command.frame)', "console.log('push', command.frame.body)", 'console.warn(`push ${command.frame.body}`)', "console.info('x' + JSON.stringify(command))",
    'console.error(req.headers.get("authorization"))', 'console.log(new URL(req.url).search)', 'console.debug(req)', "console['log'](command)", 'const { log } = console', 'const say = console.log; say(command)',
    '[command].forEach(console.log)', "await this.state.storage.put('last', command.frame)", 'await this.state.storage.sql.exec("x", command.frame)', 'const s = this.state.storage; await s.put(1, command)', 'const { storage } = this.state; await storage.put(1, command)',
    'this.env.STATS.writeDataPoint({ blobs: [command.frame.body] })', 'throw new Error(command.frame.body)',
  ]
  assert.ok(src.includes(spot))
  for (const line of bad) assert.equal(contentLeaks(src.replace(spot, `${spot}    ${line}\n`)).length >= 1, true, line)
  const uplink = '    const { status, b } = await callRelay(this.env, conn, msg.a, bytes)\n'
  assert.ok(src.includes(uplink))
  for (const line of ['console.log(msg.b)', "console.warn('uplink', b)", 'console.info(`uplink ${msg.s}`)', "await this.state.storage.put('last', msg)", 'if (status >= 500) throw new Error(b.error)']) {
    assert.equal(contentLeaks(src.replace(uplink, `${uplink}    ${line}\n`)).length >= 1, true, line)
  }
  for (const line of ["console.warn('link too large')", 'const res = await fetch("https://x.test"); console.warn("link", res.status)']) assert.deepEqual(contentLeaks(src.replace(spot, `${spot}    ${line}\n`)), [], line)
})
