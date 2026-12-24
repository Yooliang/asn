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

test('#6940 正當寫法不誤擋：固定字串、狀態碼、節點代號、固定用詞的函式、有接住的解析', () => {
  const fine = [
    "console.warn('link', 'too large')", 'console.warn(`link too large`)', "console.warn('link', at ? 'late' : 'early')",
    "const res = await fetch('https://x.test'); console.warn('link', res.status)", "const word = (ok) => (ok ? 'ok' : 'bad'); console.warn('link', word(command.op))",
    "try { JSON.parse('{}') } catch (e) { console.warn('link', e.name) }", "const part = (text) => JSON.parse(text); try { part('{}') } catch { return null }",
  ]
  for (const line of fine) assert.deepEqual(logLeaks(inWorker(line)), [], line)
  assert.deepEqual(logLeaks(inPush('console.warn("link_push", taken.node, kindOf(item));')), [])
  assert.deepEqual(over(tally(entryLeaks(inRing('console.warn("link_push skipped");'))), allowed), [])
})
