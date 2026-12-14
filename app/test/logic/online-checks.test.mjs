// release/online_checks.mjs：線上核對共用的判斷（本機發版後的 verify_online.mjs 與官網部署後的 site_verify_online.mjs 共用）。
// 這裡直接測零件：串流下載算雜湊、大小與雜湊比對、.sig 比對。技能說明檔與兩支核對腳本整體的行為由各自的測試管。
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { downloadDigest, digestProblems, sigProblems, getOnline, sha256 } from '../../../release/online_checks.mjs'
import { streamOf } from '../helpers/site-online-fake.mjs'

const URL_ = 'https://x.test/update/a.bin'
const bytes = Buffer.from('0123456789abcdefghij')
const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => 'sig-text\n', arrayBuffer: async () => bytes })
const sent = []
const serve = res => async (url, o) => { sent.push({ url, o }); return res }

test('串流下載：邊讀邊算，回雜湊與大小；請求帶 ?t=、不壓縮、不快取、有逾時訊號', async () => {
  const r = await downloadDigest(serve(ok(streamOf(bytes))), URL_, 9)
  assert.deepEqual(r, { sha256: sha256(bytes), size: 20 })
  const call = sent.at(-1)
  assert.equal(call.url, `${URL_}?t=9`)
  assert.equal(call.o.headers['accept-encoding'], 'identity')
  assert.equal(call.o.headers['cache-control'], 'no-cache')
  assert.ok(call.o.signal instanceof AbortSignal)
})

test('串流下載：超過預期大小就停止讀取並收掉串流，不把整個檔讀完', async () => {
  const body = streamOf(bytes)
  const r = await downloadDigest(serve(ok(body)), URL_, 1, { maxBytes: 5 })
  assert.deepEqual(r, { over: true, size: 10 })
  assert.equal(body.destroyed, true)
})

test('串流下載：HTTP 錯誤、沒有內容、連不上、讀到一半斷線，各有清楚訊息', async () => {
  assert.deepEqual(await downloadDigest(serve(ok(null, 404)), URL_, 1), { err: `${URL_} 回 HTTP 404` })
  assert.deepEqual(await downloadDigest(serve(ok(null)), URL_, 1), { err: `${URL_} 沒有回傳內容` })
  assert.deepEqual(await downloadDigest(async () => { throw new Error('refused') }, URL_, 1), { err: `連不上 ${URL_}（refused）` })
  assert.deepEqual(await downloadDigest(serve(ok(streamOf(bytes, true))), URL_, 1), { err: `下載 ${URL_} 中途失敗（connection reset）` })
})

test('串流下載：逾時（連線送出後一直沒回應、或本文讀到一半卡住）都算逾時，不會一直掛著', async () => {
  // AbortSignal.timeout 的計時器不會讓程序留著；真的連線有 socket 撐著，假的沒有，所以測試自己留一個把手，免得程序提早結束
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const hang = (url, o) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(o.signal.reason)))
    const a = await downloadDigest(hang, URL_, 1, { timeoutMs: 20 })
    assert.match(a.err, /^下載 https:\/\/x\.test\/update\/a\.bin 逾時（超過 \d+ 秒）$/)
    const stuck = async (url, o) => {
      const body = new Readable({ read() {} })   // 永遠不結束的本文
      body.push(Buffer.from('abc'))
      o.signal.addEventListener('abort', () => body.destroy(o.signal.reason))
      return ok(body)
    }
    const b = await downloadDigest(stuck, URL_, 1, { timeoutMs: 20 })
    assert.match(b.err, /^下載 .* 逾時（超過 \d+ 秒）$/)
  } finally { clearInterval(keepAlive) }
})

test('大小與雜湊比對：一致回空陣列；各自不同各回一則；超過預期只回一則；訊息開頭照呼叫端給的', () => {
  const want = { sha256: 'a'.repeat(64), size: 20 }
  assert.deepEqual(digestProblems({ subject: '線上安裝檔', actual: { sha256: 'a'.repeat(64), size: 20 }, want }), [])
  assert.deepEqual(digestProblems({ subject: '線上安裝檔', actual: { sha256: 'b'.repeat(64), size: 20 }, want }), ['線上安裝檔的 sha256 與預期不同'])
  assert.deepEqual(digestProblems({ subject: '線上 x.deb ', actual: { sha256: 'a'.repeat(64), size: 19 }, want }), ['線上 x.deb 大小 19，預期 20'])
  assert.equal(digestProblems({ subject: 's', actual: { sha256: 'b'.repeat(64), size: 19 }, want }).length, 2)
  assert.deepEqual(digestProblems({ subject: '線上安裝檔', actual: { over: true, size: 30 }, want }), ['線上安裝檔大小超過預期的 20'])
})

test('.sig 比對：前後空白不算；內容不同、取不到各回一則，訊息寫標籤、不貼內容', async () => {
  const get = text => async () => ({ ok: true, status: 200, text: async () => text })
  const args = { url: `${URL_}.sig`, t: 1, expected: 'sig-text', label: 'a.bin 的 .sig' }
  assert.deepEqual(await sigProblems({ fetchFn: get('  sig-text\n'), ...args }), [])
  assert.deepEqual(await sigProblems({ fetchFn: get('other'), ...args }), ['線上 a.bin 的 .sig 與預期不同'])
  assert.deepEqual(await sigProblems({ fetchFn: serve(ok(null, 404)), ...args }), [`${URL_}.sig 回 HTTP 404`])
})

test('取檔：文字與位元組兩種；網址已有問號就用 & 接 t', async () => {
  assert.deepEqual(await getOnline(serve(ok(null)), URL_, 3, 'text'), { value: 'sig-text\n' })
  assert.deepEqual(await getOnline(serve(ok(null)), URL_, 3, 'buffer'), { value: bytes })
  await getOnline(serve(ok(null)), `${URL_}?v=1`, 3, 'text')
  assert.equal(sent.at(-1).url, `${URL_}?v=1&t=3`)
})
