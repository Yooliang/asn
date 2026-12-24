import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closingParen } from '../helpers/name-key-parens.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SHARED = 'supabase/functions/_shared'
const WORKER = 'cloudflare/relay-proxy/worker.js'
const BACKEND = fs.readdirSync(path.join(ROOT, SHARED)).filter((f) => /^link_\w+\.ts$/.test(f) && !f.endsWith('_test.ts')).map((f) => `${SHARED}/${f}`)
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const LOGGED = new Set(['command.op', 'res.status', 'outcomeOf(e)', 'me.id', 'taken.node', '(e as Error).name'])
const STORED = new Set(['LINK_REVOKED_KEY'])

const mask = (src) => src.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, (s) => s[0] + '_'.repeat(s.length - 2) + s[0])

function argsAt(src, masked, open) {
  const close = closingParen(masked, open)
  assert.ok(close > open, '括號沒收尾')
  const cuts = [open]
  let depth = 0
  for (let i = open; i < close; i += 1) {
    if ('([{'.includes(masked[i])) depth += 1
    else if (')]}'.includes(masked[i])) depth -= 1
    else if (masked[i] === ',' && depth === 1) cuts.push(i)
  }
  return [...cuts, close].slice(0, -1).map((from, i, all) => src.slice(from + 1, all[i + 1] ?? close).trim()).filter(Boolean)
}

const isLiteral = (arg) => /^'[^']*'$|^"[^"]*"$/.test(arg)

export function contentLeaks(src) {
  const masked = mask(src)
  const leaks = []
  for (const m of masked.matchAll(/\bconsole\b/g)) {
    const call = /^console\.\w+(?=\()/.exec(masked.slice(m.index))
    if (!call) leaks.push('console 不是直接呼叫')
    else leaks.push(...argsAt(src, masked, m.index + call[0].length).filter((a) => !isLiteral(a) && !LOGGED.has(a)).map((a) => `記錄：${a}`))
  }
  for (const m of masked.matchAll(/(?:\.|[{,]\s*)storage\b\s*\.?\s*(\w*)\s*(\()?/g)) {
    if (['get', 'delete', 'setAlarm'].includes(m[1])) continue
    const [key] = m[1] === 'put' && m[2] ? argsAt(src, masked, m.index + m[0].length - 1) : []
    if (!STORED.has(key)) leaks.push(`儲存：${m[1] || '整個拿走'} ${key ?? ''}`.trim())
  }
  if (/\bwriteDataPoint\b/.test(masked)) leaks.push('記錄：writeDataPoint')
  if (/\bthrow\b/.test(masked)) leaks.push('丟例外會被平台記下來')
  return leaks
}

test('#6212 常駐層與後台呼叫端：記錄函式只收固定字串與核可的欄位，物件只存撤銷時間', () => {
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
  for (const line of ["console.warn('link too large')", 'console.warn("link", res.status)']) assert.deepEqual(contentLeaks(src.replace(spot, `${spot}    ${line}\n`)), [], line)
})
