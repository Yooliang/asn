import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { logLeaks } from '../helpers/link-log-scan.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ENTRY = 'supabase/functions/relay/index.ts'
const WORKER = 'cloudflare/relay-proxy/worker.js'
const PUSH = 'supabase/functions/_shared/link_push.ts'
const GOLDEN = 'app/test/golden/link-log-baseline.json'
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const entryLeaks = (src) => logLeaks(src, { strict: false, known: 'me.id' })
const tally = (list) => { const n = {}; for (const what of [...list].sort()) n[what] = (n[what] ?? 0) + 1; return n }
const over = (now, cap) => Object.entries(now).filter(([what, n]) => n > (cap[what] ?? 0)).map(([what, n]) => `${what}：放行 ${cap[what] ?? 0} 處，現在 ${n} 處`)
const entryNow = tally(entryLeaks(read(ENTRY)))
if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const old = JSON.parse(read(GOLDEN))
  const kept = Object.entries(old).map(([what, n]) => [what, Math.min(n, entryNow[what] ?? 0)]).filter(([, n]) => n > 0)
  fs.writeFileSync(path.join(ROOT, GOLDEN), JSON.stringify(Object.fromEntries(kept), null, 2) + '\n')
}
const allowed = JSON.parse(read(GOLDEN))

const put = (src, spot, line) => { assert.equal(src.split(spot).length, 2, spot); return src.replace(spot, () => `${spot}${line}\n`) }
const inWorker = (line) => put(read(WORKER), '    const command = parseInternal(await req.text())\n', line)
const inPush = (line) => put(read(PUSH), '  const head = { v: 1 as const, t: "msg", seq: item.seq, kind, fmt: LINK_BODY_FORMAT };\n', line)
const inRing = (line) => put(read(ENTRY), '  signal.background(signal.putBell(topic));\n', line)

const INDIRECT = {
  先放進變數: ['const text = command.frame.body; console.warn("link", text)', 'const text = JSON.stringify(b); console.warn("link", text)', 'const text = JSON.stringify(payload); console.warn("link", text)'],
  樣板字串: ['console.warn(`link ${command.frame.body}`)', 'console.warn(`link ${b}`)', 'console.warn(`link ${payload.kind}`)'],
  字串相加: ['console.warn("link " + command.frame.body)', 'console.warn("link " + JSON.stringify(b))', 'console.warn("link " + JSON.stringify(payload))'],
  物件展開: ['console.warn("link", { ...command.frame })', 'console.warn("link", { ...item.mail })', 'console.warn("link", { ...payload })'],
  陣列展開: ['console.warn(...Object.values(command.frame))', 'console.warn(...Object.values(b))', 'console.warn(...Object.values(payload))'],
  冒用核可的欄位名: ['const res = { status: command.frame.body }; console.warn("link", res.status)', 'const me = { id: JSON.stringify(b) }; console.warn("link", me.id)', 'const me = { id: JSON.stringify(payload) }; console.warn("link", me.id)'],
  改掉核可的欄位: ['const res = { status: 1 }; res.status = command.frame; console.warn("link", res.status)', 'taken.node = JSON.stringify(b); console.warn("link", taken.node)', 'const res = { status: 1 }; Object.assign(res, payload); console.warn("link", res.status)'],
  解構改掉核可的欄位: ['const res = { status: 1 }; [res.status] = [command.frame]; console.warn("link", res.status)', '({ b: taken.node } = { b: JSON.stringify(b) }); console.warn("link", taken.node)', 'const res = { status: 1 }; for (res.status of [payload]) console.warn("link", res.status)'],
  同名遮住: ['for (const res of command.nodes) console.warn("link", res.status)', 'for (const taken of taken.items) console.warn("link", taken.node)', 'for (const me of [payload]) console.warn("link", me.id)'],
  包一層函式: ['const note = (what) => console.warn("link", what); note(command.frame)', 'const note = (what: unknown) => console.warn("link", what); note(b)', 'const note = (what: unknown) => console.warn("link", what); note(payload)'],
  包一層函式傳核可的名字: ['const note = (me) => console.warn("link", me.id); note({ id: command.frame.body })', 'const note = (me: { id: string }) => console.warn("link", me.id); note({ id: JSON.stringify(b) })', 'const note = (it: { id: string }) => console.warn("link", it.id); note({ id: JSON.stringify(payload) })'],
  回傳內容的函式: ['const word = () => command.frame.body; console.warn("link", word())', 'const word = () => JSON.stringify(b); console.warn("link", word())', 'const word = () => JSON.stringify(payload); console.warn("link", word())'],
  '改名 console': ['const out = console; out.warn(command.frame)', 'const out = console; out.warn(b)', 'const out = console; out.warn(payload)'],
  拆出記錄函式: ['const { warn: say } = console; say(command.frame)', 'const { warn: say } = console; say(b)', 'const say = console.warn; say(payload)'],
  換個方法名: ['console.table(command.frame)', 'console.dir(b)', 'console.trace(payload)'],
  間接呼叫: ['console.warn.call(console, command.frame)', 'console["warn"](b)', '[payload].forEach(console.warn)'],
  從全域拿: ['globalThis.console.warn(command.frame)', 'globalThis["con" + "sole"].warn(b)', 'const root = self; root.console.warn(payload)'],
  錯誤物件: ['try { JSON.parse(command.frame) } catch (e) { console.warn("link", e) }', 'try { await mailBody(deps, item) } catch (e) { console.warn("link", (e as Error).message) }', 'try { JSON.parse(topic) } catch (e) { console.warn("link", (e as Error).stack) }'],
  錯誤名稱塞內容: ['try { nowSec() } catch (e) { e.name = command.frame; console.warn("link", e.name) }', 'try { kindOf(item) } catch (e) { (e as Error).name = JSON.stringify(b); console.warn("link", (e as Error).name) }', 'try { linkDeps.now() } catch (e) { (e as Error).name = JSON.stringify(payload); console.warn("link", (e as Error).name) }'],
  丟出帶內容的例外: ['throw Object.assign(new Error("link"), { frame: command.frame })', 'throw new Error(JSON.stringify(b))', 'throw new Error(JSON.stringify(payload))'],
  不走記錄函式: ['reportError(command.frame)', 'Deno.stderr.writeSync(new TextEncoder().encode(JSON.stringify(b)))', 'Deno.writeTextFileSync("/tmp/x", JSON.stringify(payload))'],
  別名改掉核可的欄位: ['const res = { status: 1 }; const a = res; a.status = command.frame.body; console.warn("link", res.status)', 'const me = { id: "x" }; const a = me; a.id = JSON.stringify(b); console.warn("link", me.id)', 'const a = me; a.id = JSON.stringify(payload); console.warn("link", me.id)'],
  參數取別名再改: ['const note = (me) => { const a = me; a.id = command.frame.body; console.warn("link", me.id) }; note({ id: "x" })', 'const note = (me: Item) => { const a = me; a.id = JSON.stringify(b); console.warn("link", me.id) }; note({ id: "x" })', 'const note = (it: { id: string }) => { const a = it; a.id = JSON.stringify(payload); console.warn("link", it.id) }; note({ id: "x" })'],
  '別名交給 Object.assign': ['const res = { status: 1 }; const a = res; Object.assign(a, { status: command.frame.body }); console.warn("link", res.status)', 'const a = taken; Object.assign(a, { node: JSON.stringify(b) }); console.warn("link", taken.node)', 'const a = me; Object.assign(a, { id: JSON.stringify(payload) }); console.warn("link", me.id)'],
  交給別的函式去改: ['const res = { status: 1 }; const fill = (it) => { it.status = command.frame.body }; fill(res); console.warn("link", res.status)', 'const fill = (it: Taken) => { it.node = JSON.stringify(b) }; fill(taken); console.warn("link", taken.node)', 'const fill = (it: { id: string }) => { it.id = JSON.stringify(payload) }; fill(me); console.warn("link", me.id)'],
  裝進物件交給別的函式去改: ['const res = { status: 1 }; const fill = (box) => { box.it.status = command.frame.body }; fill({ it: res }); console.warn("link", res.status)', 'const fill = (box: { it: Taken }) => { const a = box.it; a.node = JSON.stringify(b) }; fill({ it: taken }); console.warn("link", taken.node)', 'const fill = ({ it }: { it: { id: string } }) => { it.id = JSON.stringify(payload) }; fill({ it: me }); console.warn("link", me.id)'],
  塞自己的零件去改: ['const ask = (deps, it) => { deps.rpc({ it }); console.warn("link", it.id) }; ask({ rpc: (box) => { box.it.id = command.frame.body } }, { id: "x" })', 'const ask = (deps: Dep, it: Taken) => { deps.rpc({ it }); console.warn("link", it.node) }; ask({ rpc: (box) => { box.it.node = JSON.stringify(b) } }, taken)', 'const ask = (deps: Dep, it: { id: string }) => { deps.rpc({ it }); console.warn("link", it.id) }; ask({ rpc: (box) => { box.it.id = JSON.stringify(payload) } }, { id: "x" })'],
  裝進別的容器再改: ['const res = { status: 1 }; const box = { res }; box.res.status = command.frame.body; console.warn("link", res.status)', 'const box = [taken]; box[0].node = JSON.stringify(b); console.warn("link", taken.node)', 'const box = { it: me }; box.it.id = JSON.stringify(payload); console.warn("link", me.id)'],
  '自己的 fetch': ['const fetch = () => ({ status: command.frame.body }); console.warn("link", fetch().status)', 'const fetch = () => ({ status: JSON.stringify(b) }); const res = await fetch(); console.warn("link", res.status)', 'const fetch = () => ({ status: JSON.stringify(payload) }); console.warn("link", fetch().status)'],
  '物件裡自己的 fetch': ['const net = { fetch: () => ({ status: command.frame.body }) }; console.warn("link", net.fetch().status)', 'const net = { fetch: () => ({ status: JSON.stringify(b) }) }; console.warn("link", (await net.fetch()).status)', 'const say = (net: { fetch: () => { status: string } }) => console.warn("link", net.fetch().status); say({ fetch: () => ({ status: JSON.stringify(payload) }) })'],
  '自己的 rpc': ['const rpc = () => ({ data: [{ id: command.frame.body }] }); const { data } = rpc(); data.map((row) => console.warn("link", row.id))', 'const rpc = () => ({ data: [{ id: JSON.stringify(b) }] }); const { data } = rpc(); data.map((row) => console.warn("link", row.id))', 'const rpc = () => ({ data: [{ id: JSON.stringify(payload) }] }); const { data } = rpc(); data.map((row) => console.warn("link", row.id))'],
  '物件裡自己的 rpc': ['const db = { rpc: () => ({ data: [{ id: command.frame.body }] }) }; const { data } = db.rpc(); data.map((row) => console.warn("link", row.id))', 'const db = { rpc: () => ({ data: [{ id: JSON.stringify(b) }] }) }; const { data } = db.rpc(); data.map((row) => console.warn("link", row.id))', 'const mine = { rpc: () => ({ data: [{ id: JSON.stringify(payload) }] }) }; const { data } = mine.rpc(); data.map((row) => console.warn("link", row.id))'],
  換掉外面給的零件: ['const ask = (deps) => { const net = deps.net; net.fetch = () => ({ status: command.frame.body }); console.warn("link", deps.net.fetch().status) }', 'const room = deps.room; room.rpc = () => ({ data: [{ id: JSON.stringify(b) }] }); const { data } = deps.room.rpc(); data.map((row) => console.warn("link", row.id))', 'const ask = (deps: Dep) => { deps.net.fetch = () => ({ status: JSON.stringify(payload) }); console.warn("link", deps.net.fetch().status) }'],
  '沒接住的 Promise 拒絕': ['Promise.reject(new Error(command.frame.body))', 'new Promise((ok, no) => no(b))', 'const P = Promise; P.reject(payload)'],
  '拿 Promise 拒絕夾帶錯誤名稱': ['try { await Promise.reject({ name: command.frame.body }) } catch (e) { console.warn("link", e.name) }', 'try { await new Promise((...f) => f[1]({ name: JSON.stringify(b) })) } catch (e) { console.warn("link", (e as Error).name) }', 'const { promise, reject } = Promise.withResolvers(); reject({ name: JSON.stringify(payload) }); try { await promise } catch (e) { console.warn("link", (e as Error).name) }'],
  '夾在 __proto__': ['const res = { __proto__: { status: command.frame.body } }; console.warn("link", res.status)', 'const res = { __proto__: { status: JSON.stringify(b) } }; console.warn("link", res.status)', 'const res = { "__proto__": { status: JSON.stringify(payload) } }; console.warn("link", res.status)'],
  標籤樣板: ['const res = { status: 1 }; const fill = (_, it) => { it.status = command.frame.body }; fill`${res}`; console.warn("link", res.status)', 'const fill = (_: unknown, it: Taken) => { it.node = JSON.stringify(b) }; fill`${taken}`; console.warn("link", taken.node)', 'const it = { id: "x" }; const fill = (_: unknown, x: { id: string }) => { x.id = JSON.stringify(payload) }; fill`${it}`; console.warn("link", it.id)'],
  看不見的語法: ['(() => { console.warn(arguments[0]) })(command.frame)', 'enum Peek { A = console.warn(b) }', 'namespace Peek { console.warn(payload) }'],
  組出程式來跑: ['new Function("x", "console.log(x)")(command.frame)', 'eval("console.log(b)")', '(await import("node:console")).log(payload)'],
}

test('#6940 後台進入點也在掃描範圍：只放行清單上原有的寫法，每一種都不准變多', () => {
  assert.ok((read(ENTRY).match(/console\.\w+\(/g) ?? []).length > 40, '掃不到記錄函式，掃描可能壞了')
  assert.deepEqual(over(entryNow, allowed), [], '這裡的記錄請改用固定字串，或只帶 me.id；清單只准變短')
})

test('#6940 放行清單只准減少：每一種都不比 PR 的底多', (t) => {
  const base = resolveBaseRef(ROOT)
  if (base.skip) return t.skip(base.skip)
  if (!existsAt(ROOT, base.ref, GOLDEN)) return t.skip('PR 的底還沒有這份清單（第一次加入）')
  assert.deepEqual(over(allowed, JSON.parse(showAt(ROOT, base.ref, GOLDEN))), [])
})

for (const [way, [worker, push, ring]] of Object.entries(INDIRECT)) {
  test(`#6940 間接寫法擋得住（${way}）：常駐層、推下行、後台進入點三處都紅`, () => {
    assert.ok(logLeaks(inWorker(worker)).length > 0, worker)
    assert.ok(logLeaks(inPush(push)).length > 0, push)
    assert.ok(over(tally(entryLeaks(inRing(ring))), allowed).length > 0, ring)
  })
}

test('#6940 常駐層另外擋：解析失敗的訊息會帶出原文、存進別的值、接上沒核可的服務', () => {
  const bad = [
    'JSON.parse(command.frame.body)', 'const again = await req.json()', 'const part = () => JSON.parse(command.frame.body); part()',
    'await this.state.storage.put(LINK_REVOKED_KEY, command.frame)', 'const revoked = command.frame; await this.state.storage.put(LINK_REVOKED_KEY, revoked)',
    "await this.state['storage'].put('x', command.frame)", "await this.state['sto' + 'rage'].put('x', command.frame)",
    'await this.env.LOGS.send(command.frame)', 'const { LOGS } = this.env; await LOGS.send(command.frame)', 'const e = this.env; await e.LOGS.send(command.frame)', 'await this.env["LOGS"].send(command.frame)',
  ]
  for (const line of bad) assert.ok(logLeaks(inWorker(line)).length > 0, line)
  const kept = read(WORKER).replace('storage.put(LINK_REVOKED_KEY, revoked)', 'storage.put(LINK_REVOKED_KEY, this.last)')
  assert.deepEqual(logLeaks(kept), ['儲存：LINK_REVOKED_KEY, this.last'])
  assert.ok(logLeaks(`import { log } from "./log_everything.ts";\n${read(PUSH)}`).length > 0, '帶進沒看過的檔')
})

test('#6940 後台進入點的 me.id：在它真的看得到的地方，改過、換掉來源就不再放行；沒動的照放', () => {
  const start = read(ENTRY).split('\n').find((line) => line.startsWith('  const me = nodes[0] as ')) + '\n'
  const more = (line) => over(tally(entryLeaks(put(read(ENTRY), start, `${line}; console.warn("link", me.id)`))), allowed)
  for (const line of [
    'const a = me; a.id = req.url', 'const a = me; Object.assign(a, { id: req.url })', 'const fill = (it: { id: string }) => { it.id = req.url }; fill(me)', 'const box = { it: me }; box.it.id = req.url', 'const a = nodes; a[0].id = req.url', 'nodes[0].id = req.url',
  ]) assert.ok(more(line).length > 0, line)
  assert.deepEqual(more('const a = me; const who = a.id'), [])
})

test('#6940 解析函式要直接呼叫：先取別名、拆出來、借來用都紅，常駐層與推下行一樣', () => {
  const ways = (text) => [
    `const p = JSON.parse; p(${text})`, `const { parse } = JSON; parse(${text})`, `const j = JSON; j.parse(${text})`, `JSON.parse.call(null, ${text})`, `[${text}].map(JSON.parse)`, `JSON["pa" + "rse"](${text})`,
    `const read = new Response(${text}).json; read()`, `const { json } = new Response(${text}); json()`,
  ]
  for (const line of ways('command.frame.body')) assert.ok(logLeaks(inWorker(line)).length > 0, line)
  for (const line of ways('String(b)')) assert.ok(logLeaks(inPush(line)).length > 0, line)
})

test('#6940 後台進入點只能從共用資料夾與資料庫套件載入：帶進別的模組就紅', () => {
  const more = (line) => over(tally(entryLeaks(`${line}\n${read(ENTRY)}`)), allowed)
  for (const line of ['import { log } from "node:console";', 'import fs from "node:fs";', 'import "node:console";', 'import * as other from "../other/x.ts";', 'import y from "https://x.test/y.ts";', 'import z = require("node:fs");']) assert.ok(more(line).length > 0, line)
  assert.deepEqual(more('import { roomPostAgent as again } from "../_shared/last_active.ts";'), [])
})

test('#6940 資料庫回來的列：改過、拆出來或交給別人之後就不算核可', () => {
  const start = '    if (error) return console.warn("link_push take_failed");\n'
  for (const line of [
    'data[0].node = JSON.stringify(topic)', 'const [first] = data; first.node = topic', 'const first = data[0]; first.node = topic', 'data.map((row) => { row.node = topic })', 'for (const row of data) row.node = topic', 'data.push({ node: topic })',
  ]) assert.ok(logLeaks(put(read(PUSH), start, line)).length > 0, line)
  assert.deepEqual(logLeaks(put(read(PUSH), start, 'if (data.length > 9) console.warn("link_push many")')), [])
})

test('#6940 常駐層掛在連線上的資料：只准原本那份加上節點、帳號、編號與時間，別的都紅；中止物件不准帶內容', () => {
  const bad = [
    'ws.serializeAttachment({ ...att, last: command.frame.body })', 'ws.serializeAttachment(command.frame)', 'const att = command.frame; ws.serializeAttachment({ ...att, connExp: 0 })',
    'const att = ws.deserializeAttachment(); att.last = command.frame; ws.serializeAttachment({ ...att })', 'const node = command.frame.body; ws.serializeAttachment({ node })', 'const keep = { v: command.frame }; ws.serializeAttachment({ ...keep })',
    'const msg = command.frame; ws.serializeAttachment({ ...ws.deserializeAttachment(), takes: msg.kind })', 'const msg = command.frame; ws.serializeAttachment({ ...ws.deserializeAttachment(), takes: [msg.kind] })',
    'ws.serializeAttachment.call(ws, command.frame)', 'const put = ws.serializeAttachment; put(command.frame)', 'this.state.abort(command.frame.body)', 'const c = new AbortController(); c.abort(command.frame)',
  ]
  for (const line of bad) assert.ok(logLeaks(inWorker(line)).length > 0, line)
  for (const line of ['const att = ws.deserializeAttachment(); ws.serializeAttachment({ ...att, connExp: 0 })', 'const c = new AbortController(); c.abort()', 'await new Promise((done) => setTimeout(done, 1))']) assert.deepEqual(logLeaks(inWorker(line)), [], line)
})

test('#6940 正當寫法不誤擋：固定字串、狀態碼、節點代號、固定用詞的函式、有接住的解析', () => {
  const fine = [
    "console.warn('link', 'too large')", 'console.warn(`link too large`)', "console.warn('link', at ? 'late' : 'early')",
    "const res = await fetch('https://x.test'); console.warn('link', res.status)", "const word = (ok) => (ok ? 'ok' : 'bad'); console.warn('link', word(command.op))",
    "try { JSON.parse('{}') } catch (e) { console.warn('link', e.name) }", "const res = { status: 1 }; const a = res; console.warn('link', a.status, res.status)", "const res = { status: 1 }; const show = (it) => console.warn('link', it.status); show(res); console.warn('link', res.status)", "const show = (it) => console.warn('link', it.id); const send = (node) => show({ id: node }); send('n1')", "const ask = async (deps, node) => { await deps.rpc('x', { p_node: node }); console.warn('link', node) }", "const part = (text) => JSON.parse(text); try { part('{}') } catch { return null }",
  ]
  for (const line of fine) assert.deepEqual(logLeaks(inWorker(line)), [], line)
  assert.deepEqual(logLeaks(inPush('console.warn("link_push", taken.node, kindOf(item));')), [])
  assert.deepEqual(over(tally(entryLeaks(inRing('console.warn("link_push skipped");'))), allowed), [])
})
