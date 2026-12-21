import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { DOWNLOAD_REVOKE_MS, downloadAttachment, fetchAttachment, triggerDownload } from '../../ui/lib/web/web-attach.mjs'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { DEFAULT_IMPLS } from '../../ui/shells/transports.mjs'
import { photoApi } from '../../ui/lib/core/tauri.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const UUID1 = '11111111-1111-4111-8111-111111111111'
const PDF = new TextEncoder().encode('%PDF-1.7 x')
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

function rig(info, { status = 200, bytes = PDF } = {}) {
  const downloads = []
  const fetchFn = async url => {
    const u = new URL(url)
    if (u.searchParams.get('action') === 'attach_url') return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => (status < 400 ? info : { error: 'x' }), text: async () => JSON.stringify(info) }
    downloads.push(url)
    return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.secret-signature')
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {} })
  return { backend, fetchFn, downloads, deps: { backend, base: BASE, fetchFn, log: () => {} } }
}

const fakeDoc = () => {
  const made = []
  const doc = {
    body: { append: el => { el.inBody = true } },
    createElement: tag => { const el = { tag, style: {}, clicks: 0, removed: false, click() { this.clicks++ }, remove() { this.removed = true } }; made.push(el); return el },
  }
  const urls = { created: [], revoked: [], createObjectURL(blob) { this.created.push(blob); return 'blob:asn/1' }, revokeObjectURL(u) { this.revoked.push(u) } }
  const timers = []
  return { doc, urls, made, timers, later: (fn, ms) => timers.push({ fn, ms }) }
}

test('#4401 附件另存在網頁改成瀏覽器下載：不能預覽的檔（PDF）也能存，檔名照後台、內容照原檔，回空字串（畫面不記「存到哪」）', async () => {
  const r = rig({ url: `${BASE}/f`, mime: 'application/pdf', bytes: PDF.length, name: '報告.pdf' })
  const got = []
  assert.equal(await downloadAttachment(r.deps, UUID1, { download: f => got.push(f) }), '')
  assert.equal(got.length, 1)
  assert.equal(got[0].name, '報告.pdf'); assert.equal(got[0].mime, 'application/pdf'); assert.deepEqual([...got[0].bytes], [...PDF])
  await assert.rejects(() => fetchAttachment(r.deps, UUID1), /請另存後開啟/, '看附件照舊只收能預覽的')
})

test('#4401 附件另存沿用看附件的檢查：過期、主機不對、型別不認得、檔頭對不上、大小不符都不下載', async () => {
  const cases = [
    [rig(null, { status: 410 }), /超過保存期限/],
    [rig({ url: 'https://evil.example.test/f', mime: 'application/pdf', name: 'a.pdf' }), /不在 ASN 的主機/],
    [rig({ url: `${BASE}/f`, mime: 'application/x-msdownload', name: 'a.exe' }), /不認得的檔案型別/],
    [rig({ url: `${BASE}/f`, mime: 'application/pdf', name: 'a.pdf' }, { bytes: new Uint8Array([1, 2, 3, 4, 5]) }), /內容跟型別對不上/],
    [rig({ url: `${BASE}/f`, mime: 'application/pdf', bytes: 999, name: 'a.pdf' }), /大小不符/],
  ]
  for (const [r, why] of cases) {
    const got = []
    await assert.rejects(() => downloadAttachment(r.deps, UUID1, { download: f => got.push(f) }), why)
    assert.equal(got.length, 0, String(why))
  }
  await assert.rejects(() => downloadAttachment(rig({}).deps, '不是編號'), /格式不對/)
})

test('#4401 觸發下載：做一個隱藏的下載連結點一下就拿掉，一分鐘後收回暫存網址；瀏覽器不能下載時講白話', () => {
  const f = fakeDoc()
  triggerDownload({ bytes: PDF, mime: 'application/pdf', name: '報告.pdf' }, { doc: f.doc, urls: f.urls, later: f.later })
  assert.equal(f.made.length, 1)
  const a = f.made[0]
  assert.deepEqual([a.tag, a.href, a.download, a.rel, a.style.display, a.clicks, a.removed, a.inBody], ['a', 'blob:asn/1', '報告.pdf', 'noopener', 'none', 1, true, true])
  assert.equal(f.urls.created[0].type, 'application/pdf')
  assert.deepEqual(f.urls.revoked, [])
  assert.equal(f.timers.length, 1); assert.equal(f.timers[0].ms, DOWNLOAD_REVOKE_MS)
  f.timers[0].fn()
  assert.deepEqual(f.urls.revoked, ['blob:asn/1'])
  assert.throws(() => triggerDownload({ bytes: PDF, mime: 'application/pdf', name: 'a.pdf' }, { doc: null, urls: f.urls }), /不能下載檔案/)
})

test('#4401 觸發下載：連結放不進頁面時照樣排收回暫存網址，錯誤往外丟', () => {
  const f = fakeDoc()
  f.doc.body.append = () => { throw new Error('沒有 body') }
  assert.throws(() => triggerDownload({ bytes: PDF, mime: 'application/pdf', name: 'a.pdf' }, { doc: f.doc, urls: f.urls, later: f.later }), /沒有 body/)
  assert.equal(f.made[0].clicks, 0)
  assert.equal(f.timers.length, 1)
  f.timers[0].fn()
  assert.deepEqual(f.urls.revoked, ['blob:asn/1'])
})

test('#4401 接線：網頁主機收 relay_attachment_save 走瀏覽器下載；網頁傳輸的照片另存不再是「網頁版還沒有」', async () => {
  assert.ok(WEB_SUPPORTED_COMMANDS.includes('relay_attachment_save'))
  assert.ok(!WEB_UNSUPPORTED_COMMANDS.includes('relay_attachment_save'))
  assert.ok(WEB_UNSUPPORTED_COMMANDS.includes('relay_attachment_reveal'), '開啟資料夾在網頁照舊沒有')
  const r = rig({ url: `${BASE}/f`, mime: 'application/pdf', bytes: PDF.length, name: '報告.pdf' })
  const got = []
  const host = createWebHost({ storage: memory(), backend: r.backend, base: BASE, fetchFn: r.fetchFn, download: x => got.push(x) })
  assert.equal(await host.invoke('relay_attachment_save', { id: UUID1, name: '報告.pdf' }), '')
  assert.deepEqual(got.map(x => x.name), ['報告.pdf'])
  assert.equal(DEFAULT_IMPLS.web.photo.save, photoApi.save)
  await assert.rejects(() => DEFAULT_IMPLS.web.photo.reveal(UUID1))
})
