import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FILE_A, IMG_C, backend, clickCard, file, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'
import { createBackend, REQUEST_TIMEOUT_MS } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { SPEAK_WAIT_MS } from '../../ui/lib/web/web-speak.mjs'
import { TEXT } from '../../ui/lib/photo/photo-inline.mjs'
import { OFFLINE_TEXT } from '../../ui/lib/notice/plain-errors.mjs'

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const logs = []

function web(reply) {
  const session = createWebSession({ storage: memory() })
  session.setToken('a.b.c')
  const fetchFn = async () => {
    if (reply === 'offline') throw new TypeError('Failed to fetch')
    const [status, error] = reply
    return { ok: status < 400, status, headers: { get: () => 'audio/mpeg' }, json: async () => ({ error }), text: async () => '{}', arrayBuffer: async () => new Uint8Array([1]).buffer }
  }
  const log = (...a) => logs.push(a.join(' '))
  return createWebHost({ storage: memory(), backend: createBackend({ base: 'https://relay.example.test', session, fetchFn, log }), base: 'https://relay.example.test', fetchFn })
}
const why = reply => web(reply).invoke('tts_speak', { text: '你好' }).then(() => '', e => e.message)

test('#7736 網頁版念出失敗：說白話，跟電腦版同一套；原文留在記錄檔', async () => {
  assert.equal(await why([502, 'tts_failed']), '語音合成暫時失敗，請稍後再試。')
  assert.equal(await why([503, 'tts_disabled']), '維護者還沒有在後台啟用念出訊息。')
  assert.equal(await why([413, 'text_too_long']), '一次最多念 1000 字。')
  assert.equal(await why([400, 'bad_voice']), '念出訊息失敗。')
  assert.match(await why([429, 'rate_limited']), /太/)
  assert.match(await why([401, 'signed_out']), /登入/)
  assert.ok((await why('offline')).includes(OFFLINE_TEXT))
  assert.ok(logs.some(l => l.includes('tts 回 502 tts_failed')))
  const rust = fs.readFileSync(new URL('../../src-tauri/src/media/tts.rs', import.meta.url), 'utf8')
  for (const s of ['語音合成暫時失敗，請稍後再試。', '維護者還沒有在後台啟用念出訊息。', '念出訊息失敗。']) assert.ok(rust.includes(`"${s}"`), s)
})

test('#7736 網頁版念出等得比後台久，其他動作照舊', async t => {
  const waits = []
  const real = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', ms => { waits.push(ms); return real(ms) })
  const host = web([200, ''])
  await host.invoke('tts_speak', { text: '你好' })
  await host.invoke('tts_voices', {})
  assert.deepEqual(waits, [SPEAK_WAIT_MS, REQUEST_TIMEOUT_MS])
  const server = fs.readFileSync(new URL('../../../supabase/functions/_shared/tts.ts', import.meta.url), 'utf8')
  assert.ok(SPEAK_WAIT_MS > Number(server.match(/TTS_TIMEOUT_MS = ([\d_]+)/)[1].replaceAll('_', '')))
})

test('#7736 打開附件與另存失敗：代碼不給人看，有白話原因的照原樣，原文留在記錄檔', async t => {
  const info = []
  t.mock.method(console, 'info', (...a) => { info.push(a.join(' ')) })
  const doc = file('88888888-8888-4888-8888-888888888888', '說明.md', { mime: 'text/markdown', bytes: 2_000 })
  const CODE = 'attach_url HTTP 500 internal'
  const said = async (att, api, act) => {
    const b = backend()
    Object.assign(b.api, api)
    const m = await mountPane(b, [att])
    try {
      await act(m)
      await settle(m)
      return viewer(m).textContent
    } finally { m.unmount() }
  }
  const fails = (att, error) => {
    let waiting = att.kind === 'image'
    return { fetch: () => { if (waiting) { waiting = false; return new Promise(() => {}) } return Promise.reject(new Error(error)) } }
  }
  const openDoc = m => clickCard(m, doc)
  const openPic = m => m.trigger(m.find(`[data-att="${IMG_C.id}"]`), 'click')
  for (const [att, act] of [[doc, openDoc], [IMG_C, openPic]]) {
    const text = await said(att, fails(att, CODE), act)
    assert.ok(text.includes(TEXT.openFail), text)
    assert.ok(!text.includes('HTTP'), text)
    assert.ok(info.splice(0).some(l => l.includes('附件打不開') && l.includes(CODE)))
    assert.ok((await said(att, fails(att, '這個附件已經過期'), act)).includes('這個附件已經過期'))
  }
  const read = { fetch: async () => ({ name: 'x.md', mime: 'text/markdown', data_url: `data:text/markdown;base64,${Buffer.from('字').toString('base64')}` }), save: async () => { throw new Error(CODE) } }
  const saved = await said(doc, read, async m => { await openDoc(m); await settle(m); await m.trigger(viewer(m).querySelector('.pv-save'), 'click') })
  assert.ok(saved.includes(TEXT.openFail) && !saved.includes('HTTP'), saved)
  const b = backend()
  b.api.save = async () => { throw new Error(CODE) }
  const m = await mountPane(b, [FILE_A])
  try {
    await clickCard(m, FILE_A)
    await settle(m)
    const text = m.document.body.textContent
    assert.ok(text.includes(TEXT.openFail), '按檔案卡另存失敗，底部那一條')
    assert.ok(!text.includes('HTTP'))
  } finally { m.unmount() }
})
