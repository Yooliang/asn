import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, downloadAttachment, parsePhoto, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { ACK_MAX, BAD_IDS_TEXT, READ_SYNC_MAX, WEB_BODY_MAX, idList, readSyncBody, roomPostBody, sendBody } from '../../ui/lib/web/web-requests.mjs'
import { FILE_MAX_BYTES, PHOTO_MAX_BYTES } from '../../ui/lib/photo/photo.mjs'
import { sanitize } from '../../ui/lib/chat/markdown.mjs'

const BASE = 'https://relay.example.test'
const UUID1 = '11111111-1111-4111-8111-111111111111'
const text = s => bytesBase64(new TextEncoder().encode(s))
const webp = (size = 15) => { const b = new Uint8Array(size); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); return b }
const refused = why => e => { assert.equal(e.code, 'web:bad_request', String(e)); assert.match(e.message, why); return true }

function rig(replies = {}, { bytes = webp() } = {}) {
  const calls = []
  const backend = { call: async (action, args) => { calls.push([action, args]); const r = replies[action]; if (r instanceof Error) throw r; return r ?? {} } }
  const fetchFn = async (url, init = {}) => { calls.push([init.method ?? 'GET', url]); return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer } }
  return { calls, deps: { backend, base: BASE, fetchFn, log: () => {} } }
}

test('網頁傳附件：內容或種類不對，講得出原因就擋下', () => {
  const cases = [
    [null, /內容格式不對/],
    ['x', /內容格式不對/],
    [{ kind: 'video', data: bytesBase64(webp()) }, /不認得的附件種類/],
    [{ data: undefined }, /沒有資料/],
    [{ data: 5 }, /沒有資料/],
    [{ kind: 'file', name: 'a.txt', data: '' }, /內容是空的/],
    [{ kind: 'file', name: 'a.exe', data: text('MZ') }, /這種檔案不能傳/],
    [{ kind: 'file', name: 'a', data: text('x') }, /這種檔案不能傳/],
    [{ kind: 'file', name: 'a.txt', data: bytesBase64(new Uint8Array([65, 0, 66])) }, /對不上/],
    [{ kind: 'file', name: 'a.txt', data: text('x'), thumb: 'data:image/webp;base64,AA' }, /不帶縮圖/],
    [{ kind: 'file', name: 'a.txt', data: text('x'), width: 10 }, /不帶縮圖/],
  ]
  for (const [payload, why] of cases) assert.throws(() => parsePhoto(payload), refused(why), JSON.stringify(payload))
})

test('網頁傳附件：文字檔收得進來，照片剛好到上限可以、多一個位元組就擋', () => {
  for (const name of ['a.txt', 'a.md', 'a.json', 'a.csv']) assert.equal(parsePhoto({ kind: 'file', name, data: text('一段字') }).name, name)
  assert.equal(parsePhoto({ data: bytesBase64(webp(PHOTO_MAX_BYTES)) }).bytes.length, PHOTO_MAX_BYTES)
  assert.throws(() => parsePhoto({ data: bytesBase64(webp(PHOTO_MAX_BYTES + 1)) }), refused(/照片太大/))
})

test('網頁傳附件：太長的資料先擋，不去解開它', () => {
  assert.throws(() => parsePhoto({ data: '!'.repeat(PHOTO_MAX_BYTES * 2) }), refused(/照片太大/))
  assert.throws(() => parsePhoto({ kind: 'file', name: 'a.txt', data: '!'.repeat(FILE_MAX_BYTES * 2) }), refused(/檔案太大/))
})

test('網頁傳附件到群組：說明太長、群組代號不對，還沒上傳就擋', async () => {
  for (const [over, why] of [[{ room: 'r1', caption: '字'.repeat(WEB_BODY_MAX) }, /內文太長/], [{ room: 'r1/../x' }, /群組代號格式不對/]]) {
    const r = rig()
    await assert.rejects(() => sendAttachment(r.deps, { data: bytesBase64(webp()), ...over }, { sendBody }), refused(why))
    assert.deepEqual(r.calls, [])
  }
})

test('網頁傳附件：後台沒給像樣的編號或上傳網址，就不上傳也不寄', async () => {
  const url = `${BASE}/up`
  for (const [init, why] of [[{ upload_url: url }, /沒有給附件編號/], [{ id: '../x', upload_url: url }, /沒有給附件編號/], [{ id: UUID1 }, /沒有給上傳網址/]]) {
    const r = rig({ attach_init: init })
    await assert.rejects(() => sendAttachment(r.deps, { room: 'r1', data: bytesBase64(webp()) }, { sendBody }), why)
    assert.deepEqual(r.calls.map(c => c[0]), ['attach_init'])
  }
})

test('網頁存附件：找不到時講白話；後台沒報大小、收到的卻超過上限，不存', async () => {
  const got = []
  const save = r => downloadAttachment(r.deps, UUID1, { download: f => got.push(f) })
  await assert.rejects(() => save(rig({ attach_url: Object.assign(new Error('attach_url HTTP 404'), { status: 404 }) })), /找不到這個附件，或你沒有權限下載/)
  const info = { url: `${BASE}/f`, mime: 'image/webp', name: 'a.webp' }
  await assert.rejects(() => save(rig({ attach_url: info }, { bytes: webp(PHOTO_MAX_BYTES + 1) })), /超過 5 MB 上限/)
  assert.deepEqual(got, [])
})

test('網頁送要求：格式不對、編號太多或不像編號、已讀太多筆，都擋在送出前', () => {
  for (const payload of [null, [], 'x']) assert.throws(() => sendBody({ payload }), refused(/寄信內容格式不對/))
  const ids = n => Array.from({ length: n }, () => UUID1)
  assert.equal(idList(ids(ACK_MAX), ACK_MAX).length, ACK_MAX)
  assert.throws(() => idList(ids(ACK_MAX + 1), ACK_MAX, '太多了'), refused(/太多了/))
  assert.throws(() => idList(UUID1, ACK_MAX, '太多了'), refused(/太多了/))
  for (const bad of ['x', 5, null, `${UUID1}/..`]) assert.throws(() => idList([UUID1, bad], ACK_MAX), refused(new RegExp(BAD_IDS_TEXT)))
  const marks = n => Array.from({ length: n }, (_, i) => ({ key: `chat:${i}`, at: 5 }))
  assert.equal(readSyncBody({ body: { marks: marks(READ_SYNC_MAX) } }).marks.length, READ_SYNC_MAX)
  assert.throws(() => readSyncBody({ body: { marks: marks(READ_SYNC_MAX + 1) } }), refused(/一次最多同步/))
  assert.throws(() => readSyncBody({ body: { marks: 'chat:1' } }), refused(/已讀記錄的格式不對/))
})

test('網頁在群組發言：空白不送，字數照看得到的字算', () => {
  for (const body of ['', '  \n', undefined, '字'.repeat(WEB_BODY_MAX + 1)]) assert.throws(() => roomPostBody({ body: { room: 'r1', body } }), refused(/訊息要 1 到/))
  assert.equal(roomPostBody({ body: { room: 'r1', body: '😀'.repeat(WEB_BODY_MAX) } }).room, 'r1')
})

test('訊息排版：連結的 rel 被換掉、結尾標籤夾屬性，整段退回純文字', () => {
  const link = rel => `<a href="https://a.example" rel="${rel}">x</a>`
  assert.equal(sanitize(link('noopener noreferrer nofollow')), link('noopener noreferrer nofollow'))
  for (const bad of [link('opener'), link('noopener'), '<b>x</b class="x">']) assert.equal(sanitize(bad), null, bad)
})
