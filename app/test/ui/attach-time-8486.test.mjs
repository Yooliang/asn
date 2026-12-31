import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { waitFor } from '../helpers/wait-for.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'
import { attachWaitMs, transferMs } from '../../ui/lib/photo/attach-time.mjs'
import { FILE_MAX_BYTES } from '../../ui/lib/photo/photo.mjs'
import { bytesBase64, downloadAttachment, sendAttachment } from '../../ui/lib/web/web-attach.mjs'

const at = rel => fileURLToPath(new URL(`../../../${rel}`, import.meta.url))
const BASE = 'https://relay.example.test'
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const SLOW_BPS = 1.5e6

const zip = size => { const b = new Uint8Array(size).fill(1); b.set([0x50, 0x4b, 3, 4]); return b }

function shrinkTime(t, scale) {
  const real = AbortSignal.timeout, asked = []
  AbortSignal.timeout = ms => { asked.push(ms); return real.call(AbortSignal, ms / scale) }
  t.after(() => { AbortSignal.timeout = real })
  return asked
}
const lineAt = (scale, { stuck = false, body = null } = {}) => (url, { signal, body: up }) => new Promise((ok, no) => {
  const bytes = body ?? up
  const timer = stuck ? 0 : setTimeout(() => ok({ ok: true, arrayBuffer: async () => bytes.buffer }), bytes.length * 8 / SLOW_BPS * 1000 / scale)
  signal.addEventListener('abort', () => { clearTimeout(timer); no(signal.reason) })
})
const backendOf = info => ({ call: async a => (a === 'attach_init' ? { id: ID, upload_url: `${BASE}/up` } : a === 'attach_url' ? { url: `${BASE}/f`, mime: 'application/zip', name: '工程圖.zip', ...info } : a === 'room_post' ? { seq: 1 } : {}) })
const send = (fetchFn, bytes) => sendAttachment({ backend: backendOf(), base: BASE, fetchFn, log() {} }, { room: 'g1', kind: 'file', name: '工程圖.zip', data: bytesBase64(bytes), caption: '' }, {})

test('#8486 等多久跟著檔案大小走：畫面與 Rust 讀同一張表', () => {
  const { cases } = JSON.parse(fs.readFileSync(at('shared/test-vectors/attach-time.json'), 'utf8'))
  assert.ok(cases.length >= 5)
  for (const c of cases) assert.equal(transferMs(c.bytes), c.ms, `${c.bytes}`)
  for (const odd of [undefined, null, NaN, -5, '']) assert.equal(transferMs(odd), transferMs(0), String(odd))
})

test('#8486 25 MB 的檔案、上傳只有 1.5 Mbps、連線一直沒斷：一次就傳到', async t => {
  const asked = shrinkTime(t, 200)
  const r = await send(lineAt(200), zip(FILE_MAX_BYTES))
  assert.equal(r.attachment_id, ID)
  assert.deepEqual(asked, [transferMs(FILE_MAX_BYTES)])
})

test('#8486 下載同樣跟著大小走：25 MB 慢慢下載也存得到', async t => {
  const asked = shrinkTime(t, 200), got = []
  const bytes = zip(FILE_MAX_BYTES)
  await downloadAttachment({ backend: backendOf({ bytes: bytes.length }), base: BASE, fetchFn: lineAt(200, { body: bytes }), log() {} }, ID, { download: f => got.push(f.name) })
  assert.deepEqual(got, ['工程圖.zip'])
  assert.deepEqual(asked, [transferMs(FILE_MAX_BYTES)])
})

test('#8486 小檔案卡住：照舊兩分鐘左右就說沒傳上去', async t => {
  const asked = shrinkTime(t, 10_000)
  await assert.rejects(() => send(lineAt(10_000, { stuck: true }), zip(100 * 1024)), /上傳失敗/)
  assert.equal(asked.length, 1)
  assert.ok(asked[0] >= 120_000 && asked[0] <= 125_000, `${asked[0]}`)
})

test('#8486 外面那層等的時間一定比傳檔本身久，而且比後台保留的一小時短', () => {
  for (const size of [1, 100 * 1024, 5 * 1024 * 1024, FILE_MAX_BYTES]) {
    const data = 'A'.repeat(Math.ceil(size / 3) * 4)
    assert.ok(attachWaitMs({ data }) >= transferMs(size) + 240_000, `${size}`)
    assert.ok(attachWaitMs({ data }) < 3600_000, `${size}`)
  }
})

test('#8486 Rust 的上傳、下載都問同一支規則，不自己寫秒數', () => {
  const read = rel => fs.readFileSync(at(`app/src-tauri/src/${rel}`), 'utf8')
  for (const [file, uses] of [['media/attach/upload.rs', /put_bytes\([^\n]*transfer_time\(bytes\.len\(\) as u64\)\)/], ['media/attach.rs', /\.timeout\(transfer_time\(size\.unwrap_or\(0\)\)\)/], ['cli/attach_cmd.rs', /\.timeout\([^\n]*size_time\(size\.unwrap_or\(0\)\)\)/]]) assert.match(read(file), uses, file)
  assert.doesNotMatch(read('media/attach/upload.rs') + read('media/attach.rs'), /Duration::from_secs\(/)
})

const ROOM = 'room:g1'
const pages = new Set()
after(() => { for (const p of [...pages]) p.close() })
function openWindow(path, query, opts) {
  const child = fork(at('app/test/helpers/window-page.mjs'), [path, query], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  const page = { ready: false, states: 0, err: '', asks: new Map(), cmds: [] }
  child.stderr.on('data', d => { page.err += d })
  child.on('message', m => {
    if (m.ready) page.ready = true
    if (m.look) page.asks.get(m.ask)(m.look)
    if (!m.event) return
    if (m.event === 'asn:state') page.states++
    if (m.event === 'asn:cmd') page.cmds.push(m.payload)
    for (const p of pages) p.act('event', { event: m.event, payload: m.payload })
  })
  page.act = (act, more = {}) => child.send({ act, ...more })
  page.ask = act => new Promise(resolve => { const ask = page.asks.size; page.asks.set(ask, resolve); page.act(act, { ask }) })
  page.close = () => { pages.delete(page); if (child.connected) child.disconnect() }
  pages.add(page)
  page.act('start', opts)
  return page
}
const ready = (page, ok, what) => waitFor(ok, { timeout: 20_000, what }).catch(e => { throw new Error(`${e.message}\n${page.err}`) })

test('#8486 獨立的對話視窗傳大檔：視窗這邊等的時間跟著檔案大小走，不會先說等太久', { timeout: 60_000 }, async () => {
  const room = { id: 'g1', name: '看板小組', members: [{ key: 'P~小測', name: '小測', member_kind: 'ai', kind: 'window', mine: true }], mine: [{ member: 'P~小測', unread: 0 }], last_seq: 1, created_at: '2026-10-29T00:00:00Z' }
  const table = tableFor({ name: 'attach-time', page: 'pages/list/list.html', state: { signedIn: true } })
  Object.assign(table, { relay_room_read: { messages: [{ seq: 1, from: 'x:r2bbbbbb', at: '2026-11-13T01:00:00Z', body: '早安', relation: 'other', from_kind: 'ai', from_name: '報表' }], last_seq: 1 }, relay_group: { confirms: [] }, open_chat: null, chat_visible: true, open_windows: [[ROOM], []] })
  table.store_load = storeWithMe(table, { winMode: 'split', session: { v: 1, tabs: [], active: null, panel: { guide: '', setting: '' }, windows: [{ id: ROOM }], panelWindows: [] } }, { chats: JSON.stringify({ friends: [], logs: {}, unsent: [] }) })
  const source = injectSource(table)
  const win = openWindow('pages/chat/chat.html', `?id=${ROOM}`, { source })
  const list = openWindow('pages/list/list.html', '', { source, answers: { relay_rooms: { signed: true, rooms: [room] }, relay_send_attachment: 'wait' } })
  await ready(list, () => win.ready && list.ready && list.states > 0, '兩個視窗開好')
  await ready(win, async () => (await win.ask('look')).rows.length === 1, '對話畫出來')
  await win.ask('waits')
  const size = 3 * 1024 * 1024
  win.act('pick', { name: '記錄.txt', size })
  await ready(win, () => win.cmds.some(c => c.op === 'attach'), '交給主視窗去傳')
  const waits = await win.ask('waits')
  assert.equal(waits.length, 2, `兩層都要等：${waits}`)
  for (const ms of waits) assert.ok(ms > transferMs(size), `${ms} 要比傳檔的 ${transferMs(size)} 久`)
})
